// Fixed-window rate limiter for public endpoints, so nobody can run up the AI bill by spamming the chat.
// Per container; with several containers the effective limit is multiplied (good enough here; a WAF rule is the next step).
import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors.js';

export function rateLimit(opts: { limit: number; windowSeconds: number; key?: (req: Request) => string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = opts.key?.(req) ?? req.ip ?? 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + opts.windowSeconds * 1000 };
      hits.set(key, entry);
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    }
    entry.count++;
    if (entry.count > opts.limit) {
      res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
      return next(new AppError(429, 'rate_limited', 'Too many messages. Please wait a moment and try again.'));
    }
    next();
  };
}
