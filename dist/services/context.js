import { log } from '../lib/log.js';
/** Runs a task without making the caller wait, but keeps track of it so tests and shutdown can wait for it. */
export function inBackground(ctx, name, task) {
    const p = task()
        .catch((err) => log.error(`background task failed: ${name}`, { error: String(err?.stack ?? err) }))
        .finally(() => ctx.background.delete(p));
    ctx.background.add(p);
}
export async function drain(ctx) {
    while (ctx.background.size)
        await Promise.all([...ctx.background]);
}
