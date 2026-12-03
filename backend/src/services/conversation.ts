// The AI answering a customer. One function, `respond`, used by chat, inbound email, hand-back and the retry sweep.
import { PROMPT_VERSION } from '../ai/prompts.js';
import type { AiDecision, ConversationContext } from '../ai/types.js';
import { log, metric } from '../lib/log.js';
import type { Ctx } from './context.js';
import { listKnowledge } from './knowledge.js';
import { addNote, deliver, getMessages, type RequestRow, type Status } from './requests.js';
import { getSettings, type Settings } from './settings.js';

const HANDOVER = (r: RequestRow, s: Settings) =>
  `Thanks for your patience, ${r.customer_name}. A member of our team will get back to you shortly.` +
  (r.channel === 'email' ? `\n\n${s.businessName} Support` : '');

export async function buildContext(ctx: Ctx, r: RequestRow, s: Settings): Promise<ConversationContext> {
  const messages = (await getMessages(ctx.db, r.id)).slice(-30);
  return {
    businessName: s.businessName,
    tone: s.tone,
    knowledge: (await listKnowledge(ctx.db)).map((k) => ({ title: k.title, content: k.content })),
    customerName: r.customer_name,
    subject: r.subject,
    channel: r.channel,
    messages: messages.map((m) => ({ author: m.author, kind: m.kind, body: m.body })),
  };
}

/** Claims the request so only one process answers it at a time. Stale claims (a crashed process) expire after 5 minutes. */
async function claim(ctx: Ctx, id: string): Promise<RequestRow | null> {
  const { rows } = await ctx.db.query<{ id: string }>(
    `UPDATE requests SET ai_claimed_at = now()
      WHERE id = $1 AND status = 'open' AND ai_enabled AND (ai_claimed_at IS NULL OR ai_claimed_at < now() - interval '5 minutes')
      RETURNING id`,
    [id],
  );
  if (!rows.length) return null;
  const { rows: full } = await ctx.db.query<RequestRow>(
    `SELECT r.*, c.name AS customer_name, c.email AS customer_email FROM requests r JOIN customers c ON c.id = r.customer_id WHERE r.id = $1`,
    [id],
  );
  return full[0] ?? null;
}

const release = (ctx: Ctx, id: string) => ctx.db.query('UPDATE requests SET ai_claimed_at = NULL WHERE id = $1', [id]);

async function escalate(ctx: Ctx, r: RequestRow, s: Settings, reason: string, tellCustomer: boolean) {
  if (tellCustomer) {
    try {
      await deliver(ctx, r, { author: 'ai', kind: 'message', body: HANDOVER(r, s), meta: { action: 'escalate', reason, automatic: true } });
    } catch (err) {
      await addNote(ctx.db, r.id, `Could not send the hand-over message: ${(err as Error).message}`);
    }
  }
  await ctx.db.query(`UPDATE requests SET status = 'escalated', escalation_reason = $2, updated_at = now() WHERE id = $1`, [r.id, reason]);
  await addNote(ctx.db, r.id, `Escalated to the team: ${reason}`, 'system', { action: 'escalate' });
  metric('Escalation');
}

/** Answers the customer's latest message(s) if the request is open and the AI is allowed to. Safe to call more than once. */
export async function respond(ctx: Ctx, requestId: string): Promise<void> {
  for (let round = 0; round < 3; round++) {
    const startedAt = new Date();
    const r = await claim(ctx, requestId);
    if (!r) return;
    try {
      const s = await getSettings(ctx.db);
      if (!s.aiEnabled) return;
      if (r.ai_replies >= s.maxAiReplies) {
        await escalate(ctx, r, s, `The AI has replied ${r.ai_replies} times without resolving this.`, true);
        return;
      }

      let decision: AiDecision;
      try {
        decision = await ctx.ai.answer(await buildContext(ctx, r, s));
      } catch (err) {
        log.error('ai answer failed', { requestId, error: String((err as Error).message) });
        metric('AiError');
        await escalate(ctx, r, s, `The AI could not answer (${(err as Error).message.slice(0, 120)}).`, true);
        return;
      }

      try {
        await deliver(ctx, r, {
          author: 'ai',
          kind: 'message',
          body: decision.reply,
          meta: { action: decision.action, reason: decision.reason, model: ctx.ai.name, promptVersion: PROMPT_VERSION },
        });
      } catch (err) {
        log.error('sending ai reply failed', { requestId, error: String((err as Error).message) });
        await escalate(ctx, r, s, `The AI's reply could not be sent (${(err as Error).message.slice(0, 120)}).`, false);
        return;
      }
      metric('AiReply');

      const next: Status = decision.action === 'resolve' ? 'resolved' : decision.action === 'escalate' ? 'escalated' : 'waiting_on_customer';
      // If the customer wrote again while the AI was thinking, keep the request open and answer again (unless escalated).
      const { rows } = await ctx.db.query<{ status: Status }>(
        `UPDATE requests
            SET ai_replies = ai_replies + 1, updated_at = now(),
                status = CASE WHEN $2 = 'escalated' THEN 'escalated' WHEN last_customer_at > $3 THEN 'open' ELSE $2 END,
                resolved_at = CASE WHEN $2 = 'resolved' AND NOT (last_customer_at > $3) THEN now() ELSE NULL END,
                escalation_reason = CASE WHEN $2 = 'escalated' THEN $4 ELSE escalation_reason END
          WHERE id = $1 RETURNING status`,
        [r.id, next, startedAt, decision.reason || 'The AI decided a person should handle this.'],
      );
      if (next === 'escalated') {
        await addNote(ctx.db, r.id, `Escalated to the team: ${decision.reason}`, 'system', { action: 'escalate' });
        metric('Escalation');
      }
      if (rows[0]?.status !== 'open') return;
    } finally {
      await release(ctx, requestId);
    }
  }
}

/** Requests the AI should have answered but didn't (e.g. the container restarted mid-answer). Run by the worker. */
export async function retryStuck(ctx: Ctx): Promise<number> {
  const { rows } = await ctx.db.query<{ id: string }>(
    `SELECT id FROM requests
      WHERE status = 'open' AND ai_enabled AND last_customer_at < now() - interval '2 minutes'
        AND (ai_claimed_at IS NULL OR ai_claimed_at < now() - interval '5 minutes')
      ORDER BY last_customer_at LIMIT 10`,
  );
  for (const { id } of rows) await respond(ctx, id);
  return rows.length;
}
