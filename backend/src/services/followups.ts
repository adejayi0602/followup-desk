// Soft follow-ups: when we spoke last and the customer has gone quiet, check in gently, a limited number of times,
// only during business hours, then close the request politely.
import { log, metric } from '../lib/log.js';
import { isWithinBusinessHours } from '../lib/time.js';
import type { Ctx } from './context.js';
import { buildContext } from './conversation.js';
import { addNote, deliver, type RequestRow } from './requests.js';
import { getSettings } from './settings.js';

export type FollowupRun = { skipped?: string; sent: number; closed: number; failed: number };

export async function runFollowupsOnce(ctx: Ctx, now: Date = new Date()): Promise<FollowupRun> {
  const result: FollowupRun = { sent: 0, closed: 0, failed: 0 };
  const s = await getSettings(ctx.db);
  if (!s.aiEnabled) return { ...result, skipped: 'ai disabled' };
  if (!isWithinBusinessHours(now, { start: s.businessHoursStart, end: s.businessHoursEnd, days: s.businessDays, timezone: s.timezone })) {
    return { ...result, skipped: 'outside business hours' };
  }

  const { rows: due } = await ctx.db.query<RequestRow>(
    `SELECT r.*, c.name AS customer_name, c.email AS customer_email
       FROM requests r JOIN customers c ON c.id = r.customer_id
      WHERE r.status = 'waiting_on_customer' AND r.ai_enabled
        AND r.last_outbound_at <= $1::timestamptz - make_interval(secs => $2::float8 * 3600)
      ORDER BY r.last_outbound_at
      LIMIT 25`,
    [now, s.followupAfterHours],
  );

  for (const r of due) {
    // All follow-ups sent and still no reply: close politely (the last follow-up already said so).
    if (r.followups_sent >= s.maxFollowups) {
      if (!s.closeAfterFollowups) continue;
      const { rowCount } = await ctx.db.query(
        `UPDATE requests SET status = 'resolved', resolved_at = $3, updated_at = now()
          WHERE id = $1 AND status = 'waiting_on_customer' AND followup_cycle = $2`,
        [r.id, r.followup_cycle, now],
      );
      if (rowCount) {
        await addNote(ctx.db, r.id, `Closed automatically after ${r.followups_sent} follow-up(s) with no reply.`, 'system', { action: 'auto_close' });
        metric('AutoClosed');
        result.closed++;
      }
      continue;
    }

    const number = r.followups_sent + 1;
    // Claim follow-up #number for this quiet spell. The primary key means only one process can win; a failed one can be retried.
    const { rows: claimed } = await ctx.db.query(
      `INSERT INTO followups (request_id, cycle, number, status) VALUES ($1, $2, $3, 'sending')
       ON CONFLICT (request_id, cycle, number) DO UPDATE SET status = 'sending', error = NULL WHERE followups.status = 'failed'
       RETURNING number`,
      [r.id, r.followup_cycle, number],
    );
    if (!claimed.length) continue;

    try {
      const conversation = await buildContext(ctx, r, s);
      const hoursQuiet = (now.getTime() - (r.last_outbound_at?.getTime() ?? now.getTime())) / 3_600_000;
      const body = await ctx.ai.followUp({ ...conversation, number, max: s.maxFollowups, hoursQuiet });
      // The customer may have replied while the AI was writing. Only send if nothing changed.
      const { rows: still } = await ctx.db.query(
        `SELECT 1 FROM requests WHERE id = $1 AND status = 'waiting_on_customer' AND followup_cycle = $2 AND ai_enabled`,
        [r.id, r.followup_cycle],
      );
      if (!still.length) {
        await ctx.db.query(`DELETE FROM followups WHERE request_id = $1 AND cycle = $2 AND number = $3`, [r.id, r.followup_cycle, number]);
        continue;
      }
      await deliver(ctx, r, { author: 'ai', kind: 'followup', body, meta: { followup: number, of: s.maxFollowups }, at: now });
      await ctx.db.query(`UPDATE requests SET followups_sent = $2 WHERE id = $1`, [r.id, number]);
      await ctx.db.query(`UPDATE followups SET status = 'sent', sent_at = $4 WHERE request_id = $1 AND cycle = $2 AND number = $3`, [r.id, r.followup_cycle, number, now]);
      metric('FollowUpSent');
      result.sent++;
    } catch (err) {
      const message = (err as Error).message.slice(0, 300);
      await ctx.db.query(`UPDATE followups SET status = 'failed', error = $4 WHERE request_id = $1 AND cycle = $2 AND number = $3`, [r.id, r.followup_cycle, number, message]);
      log.error('follow-up failed', { requestId: r.id, number, error: message });
      metric('FollowUpFailed');
      result.failed++;
    }
  }
  return result;
}
