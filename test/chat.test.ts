// Customer chat and AI behaviour, end to end through the HTTP API and a real database.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  t = await setup();
});
afterAll(() => t.db.end());

const start = (message: string, email = 'ada@customer.test') =>
  request(t.app).post('/api/public/chat').set('X-Forwarded-For', `10.0.0.${Math.floor(Math.random() * 250)}`).send({ name: 'Ada', email, message });
const say = (token: string, message: string) => request(t.app).post(`/api/public/chat/${token}/messages`).send({ message });

describe('health', () => {
  it('reports liveness with the version, and readiness', async () => {
    expect((await request(t.app).get('/healthz')).body).toEqual({ status: 'ok', version: 'test' });
    expect((await request(t.app).get('/readyz')).status).toBe(200);
  });
});

describe('customer chat', () => {
  it('starts a conversation and the AI answers from the knowledge base straight away', async () => {
    const res = await start('How long does delivery to Lagos take?');
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^[a-z2-9]{20}$/);
    expect(res.body.businessName).toBe('Bright Basket');
    expect(res.body.status).toBe('waiting_on_customer');
    expect(res.body.messages.map((m: { author: string }) => m.author)).toEqual(['customer', 'ai']);
    expect(res.body.messages[1].body).toMatch(/1-2 working days/);
    // AI replies in chat are shown live, not emailed.
    expect(t.mailer.outbox.filter((m) => m.to === 'ada@customer.test')).toHaveLength(0);
  });

  it('lets the customer come back with the link and continue', async () => {
    const { body } = await start('What payment methods do you accept?', 'ben@customer.test');
    const again = await request(t.app).get(`/api/public/chat/${body.token}`);
    expect(again.body.messages).toHaveLength(2);
    const reply = await say(body.token, 'Great, all sorted, thanks!');
    expect(reply.body.status).toBe('resolved');
    expect(reply.body.messages.at(-1).body).toMatch(/Glad that's sorted/);
  });

  it('escalates to a person, tells the customer, and then stays quiet', async () => {
    const { body } = await start('My eggs arrived broken, I want a refund', 'chi@customer.test');
    expect(body.status).toBe('escalated');
    expect(body.messages.at(-1).body).toMatch(/member of our team will reply/);
    const after = await say(body.token, 'Hello? Anyone?');
    expect(after.body.status).toBe('escalated');
    expect(after.body.messages.at(-1).author).toBe('customer'); // the AI did not answer
  });

  it('hides internal notes from the customer', async () => {
    const { body } = await start('I want to speak to a manager', 'dayo@customer.test');
    const detail = await request(t.app).get(`/api/requests/${(await t.db.query('SELECT id FROM requests WHERE public_token = $1', [body.token])).rows[0].id}`).set(t.agent);
    expect(detail.body.messages.some((m: { kind: string }) => m.kind === 'note')).toBe(true);
    const view = await request(t.app).get(`/api/public/chat/${body.token}`);
    expect(view.body.messages.every((m: { author: string }) => m.author !== 'system')).toBe(true);
  });

  it('escalates with a polite hand-over when the AI fails', async () => {
    const { body } = await start('AI_FAIL please', 'eve@customer.test');
    expect(body.status).toBe('escalated');
    expect(body.messages.at(-1).body).toMatch(/A member of our team will get back to you/);
    const { rows } = await t.db.query(`SELECT escalation_reason FROM requests WHERE public_token = $1`, [body.token]);
    expect(rows[0].escalation_reason).toMatch(/could not answer/);
  });

  it('hands over to a person after too many AI replies', async () => {
    await t.db.query('UPDATE settings SET max_ai_replies = 2');
    const { body } = await start('How much is delivery?', 'fola@customer.test');
    await say(body.token, 'And how long does delivery take?');
    const third = await say(body.token, 'And what about delivery on Sunday?');
    expect(third.body.status).toBe('escalated');
    await t.db.query('UPDATE settings SET max_ai_replies = 8');
  });

  it('validates input and rejects unknown links', async () => {
    expect((await request(t.app).post('/api/public/chat').send({ name: '', email: 'x', message: '' })).status).toBe(400);
    expect((await request(t.app).get('/api/public/chat/nope')).status).toBe(404);
    expect((await say('nope', 'hi')).status).toBe(404);
  });

  it('rate-limits new chats from one address', async () => {
    const send = () => request(t.app).post('/api/public/chat').set('X-Forwarded-For', '203.0.113.9').send({ name: 'Spam', email: 'spam@x.test', message: 'hi' });
    const results = [];
    for (let i = 0; i < 6; i++) results.push((await send()).status);
    expect(results.slice(0, 5).every((s) => s === 201)).toBe(true);
    expect(results[5]).toBe(429);
  });

  it('does not answer when the AI is switched off globally', async () => {
    await t.db.query('UPDATE settings SET ai_enabled = false');
    const { body } = await start('How long is delivery?', 'gbenga@customer.test');
    expect(body.status).toBe('open');
    expect(body.messages).toHaveLength(1);
    await t.db.query('UPDATE settings SET ai_enabled = true');
  });
});
