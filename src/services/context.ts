import type { Assistant } from '../ai/types.js';
import type { Db } from '../db.js';
import type { Mailer } from '../email/mailer.js';
import { log } from '../lib/log.js';

/** Everything the services need. Tests build one with fakes; server.ts builds one with Bedrock and SES. */
export type Ctx = {
  db: Db;
  ai: Assistant;
  mailer: Mailer;
  publicBaseUrl: string;
  inboundDomain: string;
  mailFrom: string;
  /** Work started in the background (e.g. answering an inbound email after the webhook has returned). */
  background: Set<Promise<unknown>>;
};

/** Runs a task without making the caller wait, but keeps track of it so tests and shutdown can wait for it. */
export function inBackground(ctx: Ctx, name: string, task: () => Promise<unknown>) {
  const p = task()
    .catch((err) => log.error(`background task failed: ${name}`, { error: String(err?.stack ?? err) }))
    .finally(() => ctx.background.delete(p));
  ctx.background.add(p);
}

export async function drain(ctx: Ctx) {
  while (ctx.background.size) await Promise.all([...ctx.background]);
}
