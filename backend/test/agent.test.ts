// The agent dashboard API: sign-in, the queue, taking over and handing back, settings, knowledge base, stats.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drain } from '../src/services/context.js';
import { setup } from './helpers.js';

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  t = await setup();
});
afterAll(() => t.db.end());

let n = 0;
const chat = async (message: string) =>
  (await request(t.app).post('/api/public/chat').set('X-Forwarded-For', `10.2.0.${++n}`).send({ name: 'Sade', email: `sade${n}@customer.test`, message })).body;
const idOf = async (token: string) => (await t.db.query('SELECT id FROM requests WHERE public_token = $1', [token])).rows[0].id as string;

describe('sign-in', () => {
  it('signs in, and protects every agent endpoint', async () => {
    expect((await request(t.app).get('/api/me').set(t.agent)).body.name).toBe('Tolu');
    for (const path of ['/api/requests', '/api/settings', '/api/knowledge', '/api/stats', '/api/me']) {
      expect((await request(t.app).get(path)).status).toBe(401);
    }
    const bad = await request(t.app).post('/api/auth/login').send({ email: 'tolu@brightbasket.test', password: 'nope' });
    expect(bad.status).toBe(401);
  });
});

describe('queue and conversations', () => {
  it('lists requests with escalated ones first, and filters by status', async () => {
    await chat('How long does delivery take?');
    await chat('I need to speak to a human');
    const all = await request(t.app).get('/api/requests').set(t.agent);
    expect(all.body.items[0].status).toBe('escalated');
    const waiting = await request(t.app).get('/api/requests?status=waiting_on_customer').set(t.agent);
    expect(waiting.body.items.every((r: { status: string }) => r.status === 'waiting_on_customer')).toBe(true);
    expect((await request(t.app).get('/api/requests?status=bogus').set(t.agent)).status).toBe(400);
    expect((await request(t.app).get('/api/requests?q=sade').set(t.agent)).body.items.length).toBeGreaterThan(0);
  });

  it('agent reply takes over: the customer is emailed with a chat link, and the AI stops', async () => {
    const c = await chat('I need to speak to a human about my order');
    const id = await idOf(c.token);
    const res = await request(t.app).post(`/api/requests/${id}/reply`).set(t.agent).send({ message: 'Hi Sade, Tolu here. Looking into it now.' });
    expect(res.body.status).toBe('waiting_on_customer');
    expect(res.body.aiEnabled).toBe(false);
    const mail = t.mailer.outbox.at(-1)!;
    expect(mail.text).toContain('Tolu here');
    expect(mail.text).toContain(`/c/${c.token}`);
    // The customer answers in the chat; the AI stays out of it.
    const after = await request(t.app).post(`/api/public/chat/${c.token}/messages`).send({ message: 'Thank you!' });
    expect(after.body.messages.at(-1).author).toBe('customer');
    expect(after.body.messages.some((m: { author: string; body: string }) => m.author === 'agent' && m.body.includes('Tolu here'))).toBe(true);
  });

  it('hand back to the AI answers the customer if they spoke last', async () => {
    const c = await chat('Can I talk to a person?');
    const id = await idOf(c.token);
    await request(t.app).post(`/api/public/chat/${c.token}/messages`).send({ message: 'Actually, how long does delivery to Lagos take?' });
    const res = await request(t.app).post(`/api/requests/${id}/ai`).set(t.agent).send({ enabled: true });
    expect(res.body.aiEnabled).toBe(true);
    await drain(t.ctx);
    const detail = await request(t.app).get(`/api/requests/${id}`).set(t.agent);
    expect(detail.body.status).toBe('waiting_on_customer');
    expect(detail.body.messages.filter((m: { author: string }) => m.author === 'ai').at(-1).body).toMatch(/1-2 working days/);
  });

  it('resolves, adds internal notes, and logs phone requests that the AI then answers by email', async () => {
    const c = await chat('How much is delivery?');
    const id = await idOf(c.token);
    await request(t.app).post(`/api/requests/${id}/notes`).set(t.agent).send({ note: 'VIP customer' });
    const resolved = await request(t.app).post(`/api/requests/${id}/status`).set(t.agent).send({ status: 'resolved' });
    expect(resolved.body.status).toBe('resolved');
    expect(resolved.body.messages.some((m: { body: string }) => m.body === 'VIP customer')).toBe(true);

    const phone = await request(t.app).post('/api/requests').set(t.agent).send({
      customerName: 'Uche', customerEmail: 'uche@customer.test', subject: 'Phone call: payment options', message: 'Asked which payment methods we accept.',
    });
    expect(phone.status).toBe(201);
    expect(phone.body.status).toBe('waiting_on_customer');
    expect(t.mailer.outbox.at(-1)!.to).toBe('uche@customer.test');
  });

  it('returns 404 for unknown requests', async () => {
    expect((await request(t.app).get('/api/requests/00000000-0000-0000-0000-000000000000').set(t.agent)).status).toBe(404);
    expect((await request(t.app).get('/api/requests/not-a-uuid').set(t.agent)).status).toBe(404);
  });
});

describe('settings and knowledge base', () => {
  it('updates settings with validation', async () => {
    const ok = await request(t.app).put('/api/settings').set(t.agent).send({ businessName: 'Bright Basket NG', followupAfterHours: 12, timezone: 'Europe/London' });
    expect(ok.body).toMatchObject({ businessName: 'Bright Basket NG', followupAfterHours: 12, timezone: 'Europe/London' });
    expect((await request(t.app).put('/api/settings').set(t.agent).send({ timezone: 'Mars/Base' })).status).toBe(400);
    expect((await request(t.app).put('/api/settings').set(t.agent).send({ businessHoursStart: 18, businessHoursEnd: 9 })).status).toBe(400);
    expect((await request(t.app).get('/api/public/info')).body.businessName).toBe('Bright Basket NG');
  });

  it('adds, edits and deletes knowledge, and the AI uses new entries', async () => {
    const created = await request(t.app).post('/api/knowledge').set(t.agent).send({ title: 'Gift cards', content: 'Gift cards are available from ₦5,000 and never expire.' });
    expect(created.status).toBe(201);
    const c = await chat('Do you sell gift cards?');
    expect(c.messages.at(-1).body).toMatch(/₦5,000/);
    await request(t.app).put(`/api/knowledge/${created.body.id}`).set(t.agent).send({ title: 'Gift cards', content: 'Gift cards start at ₦2,000.' });
    expect((await request(t.app).get('/api/knowledge').set(t.agent)).body.items.find((k: { id: string }) => k.id === created.body.id).content).toMatch(/₦2,000/);
    expect((await request(t.app).delete(`/api/knowledge/${created.body.id}`).set(t.agent)).status).toBe(204);
    expect((await request(t.app).delete(`/api/knowledge/${created.body.id}`).set(t.agent)).status).toBe(404);
  });

  it('reports stats', async () => {
    const s = (await request(t.app).get('/api/stats').set(t.agent)).body;
    expect(s.escalated).toBeGreaterThan(0);
    expect(s.last7Days.aiReplies).toBeGreaterThan(0);
    expect(s.last7Days.escalations).toBeGreaterThan(0);
  });
});

describe('dev routes', () => {
  it('simulate an inbound email and show the fake outbox', async () => {
    const res = await request(t.app).post('/api/dev/inbound-email').send({ from: 'dev@customer.test', name: 'Dev', subject: 'Opening hours', text: 'What are your opening hours?' });
    expect(res.body.action).toBe('created');
    await drain(t.ctx);
    const outbox = await request(t.app).get('/api/dev/outbox');
    expect(outbox.body.items[0].to).toBe('dev@customer.test');
  });
});
