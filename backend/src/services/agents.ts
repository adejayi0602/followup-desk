import { hashPassword, verifyPassword } from '../lib/auth.js';
import { log } from '../lib/log.js';
import type { Db } from '../db.js';
import { conflict, unauthorized } from '../errors.js';
import { isUniqueViolation } from '../db.js';

export type Agent = { id: string; name: string; email: string };

export async function createAgent(db: Db, input: { name: string; email: string; password: string }): Promise<Agent> {
  try {
    const { rows } = await db.query<Agent>(
      'INSERT INTO agents (name, email, password_hash) VALUES ($1, lower($2), $3) RETURNING id, name, email',
      [input.name.trim(), input.email.trim(), await hashPassword(input.password)],
    );
    return rows[0]!;
  } catch (err) {
    if (isUniqueViolation(err, 'agents_email_key')) throw conflict('An agent with this email already exists.', 'email_taken');
    throw err;
  }
}

/** First start: if there are no agents yet, create one from ADMIN_EMAIL / ADMIN_PASSWORD (stored in Secrets Manager on AWS). */
export async function ensureAdmin(db: Db, email?: string, password?: string): Promise<void> {
  const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM agents');
  if (rows[0]!.n > 0) return;
  if (!email || !password) {
    log.warn('no agents exist and ADMIN_EMAIL / ADMIN_PASSWORD are not set; nobody can sign in to the dashboard');
    return;
  }
  await createAgent(db, { name: 'Admin', email, password });
  log.info('created the first admin agent', { email });
}

export async function login(db: Db, email: string, password: string): Promise<Agent> {
  const { rows } = await db.query<Agent & { password_hash: string }>('SELECT id, name, email, password_hash FROM agents WHERE email = lower($1)', [email.trim()]);
  const agent = rows[0];
  if (!agent || !(await verifyPassword(password, agent.password_hash))) throw unauthorized('Email or password is incorrect.');
  return { id: agent.id, name: agent.name, email: agent.email };
}

export async function getAgent(db: Db, id: string): Promise<Agent | null> {
  const { rows } = await db.query<Agent>('SELECT id, name, email FROM agents WHERE id = $1', [id]);
  return rows[0] ?? null;
}
