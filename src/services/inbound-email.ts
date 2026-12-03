// An email arrived at the support address. Continue the right conversation, or start a new one.
import { stripQuotedReply, tokenFromRecipients, type InboundEmail } from '../email/inbound.js';
import { log, metric } from '../lib/log.js';
import { inBackground, type Ctx } from './context.js';
import { respond } from './conversation.js';
import { addCustomerMessage, createRequest, findRequest } from './requests.js';

export type InboundResult = { action: 'ignored' | 'duplicate' | 'continued' | 'created'; requestId?: string; reason?: string };

export async function handleInboundEmail(ctx: Ctx, email: InboundEmail): Promise<InboundResult> {
  metric('InboundEmail');
  const from = email.fromEmail;
  const ours = ctx.mailFrom.toLowerCase();
  // Never answer ourselves, bounces or auto-replies: that's how two robots email each other forever.
  if (!from || from === ours || /^(mailer-daemon|postmaster|no-?reply)@/i.test(from) || email.autoSubmitted || from.endsWith(`@${ctx.inboundDomain}`)) {
    log.info('inbound email ignored', { from, autoSubmitted: email.autoSubmitted });
    return { action: 'ignored', reason: 'automatic or own message' };
  }

  const body = stripQuotedReply(email.text) || '(The customer sent an empty message.)';

  // 1. reply+<token>@ address  2. In-Reply-To / References matching one of our messages  3. otherwise a new request.
  const token = tokenFromRecipients(email.recipients, ctx.inboundDomain);
  let request = token ? await findRequest(ctx.db, { token }) : null;
  if (!request) {
    const ids = [email.inReplyTo, ...email.references].filter((x): x is string => !!x);
    if (ids.length) {
      const { rows } = await ctx.db.query<{ request_id: string }>(
        `SELECT request_id FROM messages WHERE email_message_id = ANY($1::text[]) ORDER BY id DESC LIMIT 1`,
        [ids],
      );
      if (rows[0]) request = await findRequest(ctx.db, { id: rows[0].request_id });
    }
  }

  if (request) {
    const added = await addCustomerMessage(ctx, request.id, body, 'email', email.messageId);
    if (!added) return { action: 'duplicate', requestId: request.id };
    inBackground(ctx, 'answer inbound email', () => respond(ctx, request.id));
    return { action: 'continued', requestId: request.id };
  }

  if (email.messageId) {
    const { rows } = await ctx.db.query('SELECT 1 FROM messages WHERE email_message_id = $1', [email.messageId]);
    if (rows.length) return { action: 'duplicate' };
  }
  const created = await createRequest(ctx, {
    name: email.fromName,
    email: from,
    subject: email.subject,
    body,
    channel: 'email',
    emailMessageId: email.messageId,
  });
  inBackground(ctx, 'answer new email', () => respond(ctx, created.id));
  return { action: 'created', requestId: created.id };
}
