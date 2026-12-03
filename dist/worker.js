// Background loop inside the app: send due follow-ups and retry stuck answers, every minute.
// With several containers running, a Postgres advisory lock lets only one of them work at a time,
// and the unique (request, cycle, number) row in `followups` is a second guard against double-sending.
import { log, metric } from './lib/log.js';
import { retryStuck } from './services/conversation.js';
import { runFollowupsOnce } from './services/followups.js';
const LOCK_ID = 4_242_001;
export async function workOnce(ctx) {
    const client = await ctx.db.connect();
    try {
        const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_ID]);
        if (!rows[0]?.ok)
            return { ran: false };
        try {
            const followups = await runFollowupsOnce(ctx);
            const retried = await retryStuck(ctx);
            metric('WorkerRun');
            if (followups.sent || followups.closed || followups.failed || retried)
                log.info('worker run', { ...followups, retried });
            return { ran: true };
        }
        finally {
            await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]);
        }
    }
    finally {
        client.release();
    }
}
export function startWorker(ctx, intervalSeconds) {
    let running = false;
    const tick = async () => {
        if (running)
            return;
        running = true;
        try {
            await workOnce(ctx);
        }
        catch (err) {
            log.error('worker run failed', { error: String(err?.stack ?? err) });
            metric('WorkerError');
        }
        finally {
            running = false;
        }
    };
    const timer = setInterval(() => void tick(), intervalSeconds * 1000);
    setTimeout(() => void tick(), 5_000).unref();
    log.info('worker started', { intervalSeconds });
    return () => clearInterval(timer);
}
