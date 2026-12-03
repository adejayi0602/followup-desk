// The built React app is served by the API container: real files, SPA fallback, and 404s for missing assets.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { setup } from './helpers.js';

let t: Awaited<ReturnType<typeof setup>>;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  t = await setup();
  const dir = mkdtempSync(path.join(tmpdir(), 'web-'));
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div>');
  writeFileSync(path.join(dir, 'assets', 'app-123.js'), 'console.log(1)');
  // A relative path, as someone might set STATIC_DIR locally.
  app = createApp({ ctx: t.ctx, authSecret: 's', tokenTtlSeconds: 60, version: 'test', staticDir: path.relative(process.cwd(), dir) });
});
afterAll(() => t.db.end());

describe('static frontend', () => {
  it('serves index.html for app routes, without caching', async () => {
    for (const p of ['/', '/support', '/c/sometoken', '/agent/requests/123']) {
      const res = await request(app).get(p);
      expect(res.status).toBe(200);
      expect(res.text).toContain('<div id="root">');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
  });

  it('serves hashed assets with a long cache, and 404s for missing ones', async () => {
    const js = await request(app).get('/assets/app-123.js');
    expect(js.status).toBe(200);
    expect(js.headers['cache-control']).toContain('immutable');
    expect((await request(app).get('/assets/missing.js')).status).toBe(404);
  });

  it('keeps API 404s as JSON', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });
});
