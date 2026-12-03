// Requests (conversations) and their messages: creating them, adding to them, sending replies, and agent actions.
import { withTransaction, type Queryable } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { publicToken } from '../lib/auth.js';
import { metric } from '../lib/log.js';
import { inBackground, type Ctx } from './context.js';

export type Status = 'open' | 'waiting_on_customer' | 'escalated' | 'resolved';
export type Channel = 'email' | 'chat';

export type RequestRow = {
  id: string;
  customer_id: string;
  public_token: string;
  subject: string;
  channel: Channel;
  status: Status;
  ai_enabled: boolean;
  ai_replies: number;
  followup_cycle: number;
  followups_sent: number;
  escalation_reason: string | null;
  email_thread_id: string | null;
  last_customer_at: Date | null;
  last_outbound_at: Date | null;
  created_at: Date;
  updated_at: Date;
  resolved_at: Date | null;
  customer_name: string;
  customer_email: string;
};

export type MessageRow = {
  id: number;
  author: 'customer' | 'ai' | 'agent' | 'system';
  kind: 'message' | 'followup' | 'note';
  body: string;
  channel: 'email' | 'chat' | 'internal';
  email_message_id: string | null;
  meta: Record<string, unknown>;
  created_at: Date;
};

const SELECT_REQUEST = `SELECT r.*, c.name AS customer_name, c.email AS customer_email FROM requests r JOIN customers c ON c.id = r.customer_id`;

export async function findRequest(db: Queryable, where: { id?: string; token?: string }): Promise<RequestRow | null> {
  const { rows } = where.id
    ? await db.query<RequestRow>(`${SELECT_REQUEST} WHERE r.id = $1`, [where.id])
    : await db.query<RequestRow>(`${SELECT_REQUEST} WHERE r.public_token = $1`, [where.token]);
  return rows[0] ?? null;
}

export async function getRequest(db: Queryable, id: string): Promise<RequestRow> {
  const r = /^[0-9a-f-]{36}$/i.test(id) ? await findRequest(db, { id }) : null;
  if (!r) throw notFound('Request not found.');
  return r;
}

export async function getMessages(db: Queryable, requestId: string, opts: { customerVisible?: boolean } = {}): Promise<MessageRow[]> {
  const filter = opts.customerVisible ? `AND author <> 'system' AND kind <> 'note'` : '';
  const { rows } = await db.query<MessageRow>(`SELECT * FROM messages WHERE request_id = $1 ${filter} ORDER BY id`, [requestId]);
  return rows;
}

async function upsertCustomer(db: Queryable, name: string, email: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO customers (name, email) VALUES ($1, lower($2))
     ON CONFLICT ((lower(email))) DO UPDATE SET name = CASE WHEN customers.name = '' THEN EXCLUDED.name ELSE customers.name END
     RETURNING id`,
    [name.trim() || email.split('@')[0], email.trim()],
  );
  return rows[0]!.id;
}

/** A new conversation, starting with the customer's first message. The caller decides when the AI answers. */
export async function createRequest(
  ctx: Ctx,
  input: { name: string; email: string; subject: string; body: string; channel: Channel; emailMessageId?: string | null },
): Promise<RequestRow> {
  const id = await withTransaction(ctx.db, async (tx) => {
    const customerId = await upsertCustomer(tx, input.name, input.email);
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO requests (customer_id, public_token, subject, channel, status, email_thread_id, last_customer_at)
       VALUES ($1, $2, $3, $4, 'open', $5, now()) RETURNING id`,
      [customerId, publicToken(), input.subject.trim().slice(0, 200) || '(no subject)', input.channel, input.emailMessageId ?? null],
    );
    await tx.query(
      `INSERT INTO messages (request_id, author, body, channel, email_message_id) VALUES ($1, 'customer', $2, $3, $4)`,
      [rows[0]!.id, input.body, input.channel, input.emailMessageId ?? null],
    );
    return rows[0]!.id;
  });
  metric('RequestCreated');
  return getRequest(ctx.db, id);
}

/** The customer wrote again. Returns false if this exact email was already stored (SNS can deliver twice). */
export async function addCustomerMessage(
  ctx: Ctx,
  requestId: string,
  body: string,
  channel: Channel,
  emailMessageId?: string | null,
): Promise<boolean> {
  return withTransaction(ctx.db, async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO messages (request_id, author, body, channel, email_message_id) VALUES ($1, 'customer', $2, $3, $4)
       ON CONFLICT (email_message_id) WHERE email_message_id IS NOT NULL DO NOTHING RETURNING id`,
      [requestId, body, channel, emailMessageId ?? null],
    );
    if (!rows.length) return false;
    // A reply starts a new quiet spell for follow-ups. Escalated requests stay with the humans.
    await tx.query(
      `UPDATE requests SET last_customer_at = now(), updated_at = now(), followup_cycle = followup_cycle + 1, followups_sent = 0,
              status = CASE WHEN status = 'escalated' THEN 'escalated' ELSE 'open' END, resolved_at = NULL
        WHERE id = $1`,
      [requestId],
    );
    return true;
  });
}

export const chatLink = (ctx: Ctx, r: RequestRow) => `${ctx.publicBaseUrl}/c/${r.public_token}`;
export const replyAddress = (ctx: Ctx, r: RequestRow) => `reply+${r.public_token}@${ctx.inboundDomain}`;

/**
 * Stores an outgoing message and sends it. Email requests get every message by email. Chat requests see AI replies live
 * in the chat; follow-ups and agent replies are also emailed with a link back to the chat, since the customer has left the page.
 */
export async function deliver(
  ctx: Ctx,
  r: RequestRow,
  msg: { author: 'ai' | 'agent'; kind: 'message' | 'followup'; body: string; meta?: Record<string, unknown>; at?: Date },
): Promise<void> {
  const byEmail = r.channel === 'email' || msg.kind === 'followup' || msg.author === 'agent';
  let emailMessageId: string | null = null;
  if (byEmail) {
    const { rows: refs } = await ctx.db.query<{ email_message_id: string }>(
      `SELECT email_message_id FROM messages WHERE request_id = $1 AND email_message_id IS NOT NULL ORDER BY id`,
      [r.id],
    );
    const ids = refs.map((x) => x.email_message_id);
    const text = r.channel === 'chat' ? `${msg.body}\n\nContinue the conversation here: ${chatLink(ctx, r)}` : msg.body;
    const { businessName } = (await ctx.db.query<{ businessName: string }>('SELECT business_name AS "businessName" FROM settings WHERE id = 1')).rows[0]!;
    const sent = await ctx.mailer.send({
      to: r.customer_email,
      toName: r.customer_name,
      fromName: `${businessName} Support`,
      replyTo: replyAddress(ctx, r),
      subject: r.subject.toLowerCase().startsWith('re:') ? r.subject : `Re: ${r.subject}`,
      text,
      inReplyTo: ids.at(-1) ?? null,
      references: ids.slice(-10),
    });
    emailMessageId = sent.messageId;
  }
  const at = msg.at ?? new Date();
  await ctx.db.query(
    `INSERT INTO messages (request_id, author, kind, body, channel, email_message_id, meta, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [r.id, msg.author, msg.kind, msg.body, r.channel === 'email' ? 'email' : 'chat', emailMessageId, msg.meta ?? {}, at],
  );
  await ctx.db.query('UPDATE requests SET last_outbound_at = $2, updated_at = now() WHERE id = $1', [r.id, at]);
}

export async function addNote(db: Queryable, requestId: string, body: string, author: 'system' | 'agent' = 'system', meta: Record<string, unknown> = {}) {
  await db.query(`INSERT INTO messages (request_id, author, kind, body, channel, meta) VALUES ($1, $2, 'note', $3, 'internal', $4)`, [requestId, author, body, meta]);
}

// ---------- Agent views and actions ----------

export type RequestSummary = {
  id: string;
  subject: string;
  status: Status;
  channel: Channel;
  aiEnabled: boolean;
  customer: { name: string; email: string };
  followupsSent: number;
  escalationReason: string | null;
  lastMessage: string | null;
  updatedAt: string;
  createdAt: string;
};

export async function listRequests(db: Queryable, opts: { status?: Status; q?: string; limit?: number }): Promise<RequestSummary[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (opts.status) where.push(`r.status = $${params.push(opts.status)}`);
  if (opts.q) where.push(`(r.subject ILIKE $${params.push(`%${opts.q}%`)} OR c.name ILIKE $${params.length} OR c.email ILIKE $${params.length})`);
  params.push(Math.min(opts.limit ?? 100, 200));
  const { rows } = await db.query(
    `SELECT r.*, c.name AS customer_name, c.email AS customer_email,
            (SELECT body FROM messages m WHERE m.request_id = r.id AND m.kind <> 'note' ORDER BY m.id DESC LIMIT 1) AS last_message
       FROM requests r JOIN customers c ON c.id = r.customer_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY (r.status = 'escalated') DESC, r.updated_at DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    subject: r.subject,
    status: r.status,
    channel: r.channel,
    aiEnabled: r.ai_enabled,
    customer: { name: r.customer_name, email: r.customer_email },
    followupsSent: r.followups_sent,
    escalationReason: r.escalation_reason,
    lastMessage: r.last_message ? String(r.last_message).slice(0, 160) : null,
    updatedAt: r.updated_at.toISOString(),
    createdAt: r.created_at.toISOString(),
  }));
}

export const messageView = (m: MessageRow) => ({
  id: m.id,
  author: m.author,
  kind: m.kind,
  body: m.body,
  channel: m.channel,
  meta: m.meta,
  createdAt: m.created_at.toISOString(),
});

export async function requestDetail(db: Queryable, id: string) {
  const r = await getRequest(db, id);
  return {
    id: r.id,
    subject: r.subject,
    status: r.status,
    channel: r.channel,
    aiEnabled: r.ai_enabled,
    aiReplies: r.ai_replies,
    followupsSent: r.followups_sent,
    escalationReason: r.escalation_reason,
    customer: { name: r.customer_name, email: r.customer_email },
    chatToken: r.public_token,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    messages: (await getMessages(db, r.id)).map(messageView),
  };
}

/** An agent replies. The agent now owns the conversation, so the AI stops answering this request. */
export async function agentReply(ctx: Ctx, id: string, agentName: string, body: string) {
  const r = await getRequest(ctx.db, id);
  await deliver(ctx, r, { author: 'agent', kind: 'message', body, meta: { agent: agentName } });
  await ctx.db.query(
    `UPDATE requests SET status = 'waiting_on_customer', ai_enabled = false, updated_at = now(), resolved_at = NULL WHERE id = $1`,
    [id],
  );
}

export async function setStatus(ctx: Ctx, id: string, status: Status, agentName: string) {
  const r = await getRequest(ctx.db, id);
  if (r.status === status) return;
  await ctx.db.query(
    `UPDATE requests SET status = $2, updated_at = now(), resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE NULL END,
            escalation_reason = CASE WHEN $2 = 'escalated' THEN coalesce(escalation_reason, 'Escalated by an agent') ELSE escalation_reason END
      WHERE id = $1`,
    [id, status],
  );
  await addNote(ctx.db, id, `${agentName} changed the status to ${status.replaceAll('_', ' ')}.`);
}

/** Take over (AI off) or hand back (AI on). Handing back when the customer spoke last makes the AI answer now. */
export async function setAi(ctx: Ctx, id: string, enabled: boolean, agentName: string, respond: (ctx: Ctx, id: string) => Promise<void>) {
  const r = await getRequest(ctx.db, id);
  if (enabled) {
    const customerSpokeLast = !!r.last_customer_at && (!r.last_outbound_at || r.last_customer_at > r.last_outbound_at);
    const status: Status = r.status === 'resolved' ? 'resolved' : customerSpokeLast ? 'open' : 'waiting_on_customer';
    await ctx.db.query(`UPDATE requests SET ai_enabled = true, status = $2, escalation_reason = NULL, ai_replies = 0, updated_at = now() WHERE id = $1`, [id, status]);
    await addNote(ctx.db, id, `${agentName} handed the conversation back to the AI.`);
    if (status === 'open') inBackground(ctx, 'respond after hand-back', () => respond(ctx, id));
  } else {
    await ctx.db.query(`UPDATE requests SET ai_enabled = false, updated_at = now() WHERE id = $1`, [id]);
    await addNote(ctx.db, id, `${agentName} took over the conversation. The AI won't reply or follow up.`);
  }
}

export function assertStatus(s: string): Status {
  if (!['open', 'waiting_on_customer', 'escalated', 'resolved'].includes(s)) throw badRequest('Unknown status.');
  return s as Status;
}
