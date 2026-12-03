// Soft follow-ups: timing, business hours, limits, closing, and never sending twice.
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runFollowupsOnce } from '../src/services/followups.js';
import { hoursFromNow, setup } from './helpers.js';

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  t = await setup();
});
afterAll(() => t.db.end());
beforeEach(async () => {
  await t.db.query("UPDATE requests SET status = 'resolved' WHERE status = 'waiting_on_customer'"); // isolate each test
  await t.db.query(`UPDATE settings SET max_followups = 2, close_after_followups = true, followup_after_hours = 24, business_hours_start = 0, business_hours_end = 24, business_days = '{1,2,3,4,5,6,7}'`);
});

let n = 0;
async function chatWaitingOnCustomer() {
  const email = `quiet${++n}@customer.test`;
  const { body } = await request(t.app).post('/api/public/chat').set('X-Forwarded-For', `10.1.0.${n}`).send({ name: 'Kemi', email, message: 'How long does delivery to Lagos take?' });
  expect(body.status).toBe('waiting_on_customer');
  return { token: body.token as string, email };
}
const emailsTo = (to: string) => t.mailer.outbox.filter((m) => m.to === to);
const statusOf = async (token: string) => (await t.db.query('SELECT status, followups_sent FROM requests WHERE public_token = $1', [token])).rows[0];

describe('soft follow-ups', () => {
  it('waits for the configured delay, then sends a gentle check-in by email with a link back to the chat', async () => {
    const { token, email } = await chatWaitingOnCustomer();
    expect((await runFollowupsOnce(t.ctx, hoursFromNow(23))).sent).toBe(0);
    const run = await runFollowupsOnce(t.ctx, hoursFromNow(25));
    expect(run.sent).toBe(1);
    const sent = emailsTo(email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toMatch(/just checking in/i);
    expect(sent[0]!.text).toContain(`https://desk.test/c/${token}`);
    expect(sent[0]!.replyTo).toBe(`reply+${token}@inbound.brightbasket.test`);
    expect((await statusOf(token)).followups_sent).toBe(1);
  });

  it('sends at most the configured number, the last one says it will close, then closes after another quiet spell', async () => {
    const { token, email } = await chatWaitingOnCustomer();
    await runFollowupsOnce(t.ctx, hoursFromNow(25));
    await runFollowupsOnce(t.ctx, hoursFromNow(26)); // too soon after #1
    expect(emailsTo(email)).toHaveLength(1);
    await runFollowupsOnce(t.ctx, hoursFromNow(50));
    expect(emailsTo(email)).toHaveLength(2);
    expect(emailsTo(email)[1]!.text).toMatch(/close this for now/);
    const close = await runFollowupsOnce(t.ctx, hoursFromNow(75));
    expect(close.closed).toBe(1);
    expect(emailsTo(email)).toHaveLength(2); // closing itself sends nothing more
    expect((await statusOf(token)).status).toBe('resolved');
  });

  it('starts over when the customer replies, and stops when they say they are sorted', async () => {
    const { token, email } = await chatWaitingOnCustomer();
    await runFollowupsOnce(t.ctx, hoursFromNow(25));
    await request(t.app).post(`/api/public/chat/${token}/messages`).send({ message: 'What about delivery to Abuja?' });
    expect((await statusOf(token)).followups_sent).toBe(0); // a new quiet spell
    await runFollowupsOnce(t.ctx, hoursFromNow(50));
    expect(emailsTo(email)).toHaveLength(2);
    await request(t.app).post(`/api/public/chat/${token}/messages`).send({ message: 'Perfect, thanks!' });
    expect((await statusOf(token)).status).toBe('resolved');
    await runFollowupsOnce(t.ctx, hoursFromNow(100));
    expect(emailsTo(email)).toHaveLength(2);
  });

  it('only sends during business hours, in the business time zone', async () => {
    const { email } = await chatWaitingOnCustomer();
    await t.db.query(`UPDATE settings SET business_hours_start = 9, business_hours_end = 18, business_days = '{1,2,3,4,5}', timezone = 'Africa/Lagos'`);
    await t.db.query(`UPDATE requests SET last_outbound_at = '2026-11-30T09:00:00Z' WHERE customer_id = (SELECT id FROM customers WHERE email = $1)`, [email]);
    expect((await runFollowupsOnce(t.ctx, new Date('2026-12-06T12:00:00Z'))).skipped).toBe('outside business hours'); // Sunday
    expect((await runFollowupsOnce(t.ctx, new Date('2026-12-07T05:00:00Z'))).skipped).toBe('outside business hours'); // Mon 06:00 Lagos
    expect((await runFollowupsOnce(t.ctx, new Date('2026-12-07T08:30:00Z'))).sent).toBe(1); // Mon 09:30 Lagos
    expect(emailsTo(email)).toHaveLength(1);
  });

  it('never sends the same follow-up twice, even when several workers run at once', async () => {
    const { email } = await chatWaitingOnCustomer();
    const now = hoursFromNow(25);
    const runs = await Promise.all(Array.from({ length: 5 }, () => runFollowupsOnce(t.ctx, now)));
    expect(runs.reduce((a, r) => a + r.sent, 0)).toBe(1);
    expect(emailsTo(email)).toHaveLength(1);
  });

  it('retries a follow-up whose email failed, on the next run', async () => {
    const { token, email } = await chatWaitingOnCustomer();
    t.mailer.failNext = true;
    expect((await runFollowupsOnce(t.ctx, hoursFromNow(25))).failed).toBe(1);
    expect((await statusOf(token)).followups_sent).toBe(0);
    expect((await runFollowupsOnce(t.ctx, hoursFromNow(25))).sent).toBe(1);
    expect(emailsTo(email)).toHaveLength(1);
  });

  it('leaves escalated requests and requests an agent has taken over alone', async () => {
    const a = await chatWaitingOnCustomer();
    const b = await chatWaitingOnCustomer();
    await t.db.query(`UPDATE requests SET status = 'escalated' WHERE public_token = $1`, [a.token]);
    await t.db.query(`UPDATE requests SET ai_enabled = false WHERE public_token = $1`, [b.token]);
    await runFollowupsOnce(t.ctx, hoursFromNow(25));
    expect(emailsTo(a.email)).toHaveLength(0);
    expect(emailsTo(b.email)).toHaveLength(0);
  });

  it('can keep waiting instead of closing', async () => {
    await t.db.query('UPDATE settings SET max_followups = 1, close_after_followups = false');
    const { token } = await chatWaitingOnCustomer();
    await runFollowupsOnce(t.ctx, hoursFromNow(25));
    await runFollowupsOnce(t.ctx, hoursFromNow(100));
    expect((await statusOf(token)).status).toBe('waiting_on_customer');
  });
});
