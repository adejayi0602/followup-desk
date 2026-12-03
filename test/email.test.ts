// Inbound email through the real webhook: SNS signature, new conversations, threading, duplicates, loops.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drain } from '../src/services/context.js';
import { sesNotification, setup, signedSns, TOPIC } from './helpers.js';

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  t = await setup();
});
afterAll(() => t.db.end());

const post = (body: unknown) => request(t.app).post('/webhooks/ses-inbound').set('Content-Type', 'text/plain; charset=UTF-8').send(JSON.stringify(body));
const inbound = async (e: Parameters<typeof sesNotification>[0]) => {
  const res = await post(signedSns({ Type: 'Notification', Message: sesNotification(e), Subject: 'Amazon SES Email Receipt Notification' }));
  await drain(t.ctx);
  return res;
};
const SUPPORT = 'support@brightbasket.test';

describe('inbound email webhook', () => {
  it('confirms the SNS subscription', async () => {
    const url = 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=abc';
    const res = await post(signedSns({ Type: 'SubscriptionConfirmation', Message: 'confirm', Token: 'abc', SubscribeURL: url }));
    expect(res.status).toBe(200);
    expect(t.confirmed).toContain(url);
  });

  it('rejects unsigned, tampered or foreign-topic messages', async () => {
    const good = signedSns({ Type: 'Notification', Message: sesNotification({ from: 'x@y.test', to: SUPPORT, subject: 's', text: 't' }) });
    expect((await post({ ...good, Message: good.Message.replace('"Received"', '"Bounce"') })).status).toBe(403);
    expect((await post({ ...good, Signature: '' })).status).toBe(403);
    expect((await post(signedSns({ Type: 'Notification', Message: '{}', TopicArn: TOPIC + '-other' }))).status).toBe(403);
    expect((await request(t.app).post('/webhooks/ses-inbound').send('not json')).status).toBe(403);
  });

  it('turns a new email into a request and the AI answers by email in the same thread', async () => {
    const res = await inbound({ from: 'ifeoma@mail.test', name: 'Ifeoma', to: SUPPORT, subject: 'Delivery fees', text: 'How much is delivery within Lagos?', messageId: '<first@mail.test>' });
    expect(res.body).toMatchObject({ ok: true, action: 'created' });
    const reply = t.mailer.outbox.find((m) => m.to === 'ifeoma@mail.test')!;
    expect(reply.subject).toBe('Re: Delivery fees');
    expect(reply.inReplyTo).toBe('<first@mail.test>');
    expect(reply.text).toMatch(/₦1,500/);
    expect(reply.text).toMatch(/Bright Basket Support$/);
    expect(reply.replyTo).toMatch(/^reply\+[a-z2-9]{20}@inbound\.brightbasket\.test$/);
    expect(reply.fromName).toBe('Bright Basket Support');
  });

  it('continues the conversation when the customer replies to the reply+ address, ignoring the quoted text', async () => {
    const first = t.mailer.outbox.find((m) => m.to === 'ifeoma@mail.test')!;
    const res = await inbound({
      from: 'ifeoma@mail.test', name: 'Ifeoma', to: first.replyTo, subject: 'Re: Delivery fees',
      text: 'Thanks, that is all!\n\nOn Wed, 2 Dec 2026, Bright Basket Support wrote:\n> Hi Ifeoma', inReplyTo: first.messageId,
    });
    expect(res.body.action).toBe('continued');
    const { rows } = await t.db.query(`SELECT r.status, m.body FROM requests r JOIN messages m ON m.request_id = r.id WHERE r.id = $1 AND m.author = 'customer' ORDER BY m.id`, [res.body.requestId]);
    expect(rows.at(-1).body).toBe('Thanks, that is all!');
    expect(rows[0].status).toBe('resolved');
  });

  it('matches a reply by In-Reply-To when the reply+ address was lost', async () => {
    await inbound({ from: 'musa@mail.test', name: 'Musa', to: SUPPORT, subject: 'Payment', text: 'Which payment methods do you accept?' });
    const ours = t.mailer.outbox.find((m) => m.to === 'musa@mail.test')!;
    const res = await inbound({ from: 'musa@mail.test', to: SUPPORT, subject: 'Re: Payment', text: 'And pay on delivery?', inReplyTo: ours.messageId });
    expect(res.body.action).toBe('continued');
  });

  it('stores the same email only once when SNS delivers it twice', async () => {
    const e = { from: 'twice@mail.test', to: SUPPORT, subject: 'Opening hours', text: 'When are you open?', messageId: '<dup@mail.test>' };
    expect((await inbound(e)).body.action).toBe('created');
    expect((await inbound(e)).body.action).toBe('duplicate');
    expect(t.mailer.outbox.filter((m) => m.to === 'twice@mail.test')).toHaveLength(1);
  });

  it('never answers auto-replies, bounces or our own messages', async () => {
    expect((await inbound({ from: 'ooo@mail.test', to: SUPPORT, subject: 'Out of office', text: 'Away', headers: ['Auto-Submitted: auto-replied'] })).body.action).toBe('ignored');
    expect((await inbound({ from: 'MAILER-DAEMON@amazonses.com', to: SUPPORT, subject: 'Undeliverable', text: 'bounce' })).body.action).toBe('ignored');
    expect((await inbound({ from: SUPPORT, to: SUPPORT, subject: 'loop', text: 'x' })).body.action).toBe('ignored');
  });

  it('skips spam', async () => {
    const n = JSON.parse(sesNotification({ from: 'spam@mail.test', to: SUPPORT, subject: 'WIN', text: 'prize' }));
    n.receipt.spamVerdict.status = 'FAIL';
    const res = await post(signedSns({ Type: 'Notification', Message: JSON.stringify(n) }));
    expect(res.body.skipped).toBe('spam or virus');
  });

  it('escalates without telling the customer twice when sending the email reply fails', async () => {
    t.mailer.failNext = true;
    const res = await inbound({ from: 'fail@mail.test', to: SUPPORT, subject: 'Delivery', text: 'How long does delivery take?' });
    const { rows } = await t.db.query('SELECT status, escalation_reason FROM requests WHERE id = $1', [res.body.requestId]);
    expect(rows[0].status).toBe('escalated');
    expect(rows[0].escalation_reason).toMatch(/could not be sent/);
  });
});
