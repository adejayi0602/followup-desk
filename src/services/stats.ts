import type { Queryable } from '../db.js';

export async function getStats(db: Queryable) {
  const byStatus = Object.fromEntries(
    (await db.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM requests GROUP BY status')).rows.map((r) => [r.status, r.n]),
  );
  const week = (
    await db.query<{ followups: number; ai_replies: number; escalations: number; auto_closed: number; new_requests: number }>(
      `SELECT
         count(*) FILTER (WHERE kind = 'followup')::int AS followups,
         count(*) FILTER (WHERE author = 'ai' AND kind = 'message')::int AS ai_replies,
         count(*) FILTER (WHERE kind = 'note' AND meta->>'action' = 'escalate')::int AS escalations,
         count(*) FILTER (WHERE kind = 'note' AND meta->>'action' = 'auto_close')::int AS auto_closed,
         (SELECT count(*)::int FROM requests WHERE created_at > now() - interval '7 days') AS new_requests
       FROM messages WHERE created_at > now() - interval '7 days'`,
    )
  ).rows[0]!;
  return {
    open: byStatus.open ?? 0,
    waitingOnCustomer: byStatus.waiting_on_customer ?? 0,
    escalated: byStatus.escalated ?? 0,
    resolved: byStatus.resolved ?? 0,
    last7Days: {
      newRequests: week.new_requests,
      aiReplies: week.ai_replies,
      followupsSent: week.followups,
      escalations: week.escalations,
      autoClosed: week.auto_closed,
    },
  };
}
