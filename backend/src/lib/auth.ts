// Password hashing (scrypt) and signed session tokens (HMAC-SHA256) for agents, using only node:crypto.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import { unauthorized } from '../errors.js';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const sign = (data: string, secret: string) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

export function issueToken(agentId: string, secret: string, ttlSeconds: number): string {
  const body = Buffer.from(JSON.stringify({ sub: agentId, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

export function readToken(token: string, secret: string): string | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = sign(body, secret);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as { sub: string; exp: number };
    return payload.exp > Date.now() / 1000 ? payload.sub : null;
  } catch {
    return null;
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      agentId?: string;
    }
  }
}

export const requireAgent = (secret: string) => (req: Request, _res: Response, next: NextFunction) => {
  const header = req.headers.authorization ?? '';
  const agentId = header.startsWith('Bearer ') ? readToken(header.slice(7), secret) : null;
  if (!agentId) return next(unauthorized());
  req.agentId = agentId;
  next();
};

/** A random, URL- and email-safe token, e.g. for chat links and reply+<token>@ addresses. 20 chars of base32. */
export function publicToken(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(20);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}
