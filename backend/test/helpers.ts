import crypto from 'node:crypto';
import request from 'supertest';
import { FakeAssistant } from '../src/ai/fake.js';
import { createApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { FakeMailer } from '../src/email/mailer.js';
import type { SnsMessage } from '../src/email/sns.js';
import { stringToSign } from '../src/email/sns.js';
import { setSilent } from '../src/lib/log.js';
import { migrate } from '../src/migrate.js';
import { createAgent } from '../src/services/agents.js';
import type { Ctx } from '../src/services/context.js';

setSilent(true);

export const TOPIC = 'arn:aws:sns:us-east-1:123456789012:followup-inbound';
export const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-test.pem';
export const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

export async function setup() {
  const db = createPool(process.env.TEST_DATABASE_URL ?? 'postgres://followup:followup@localhost:5432/followup_test');
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db, () => {});
  // Open all day, every day, so tests don't depend on when they run. One test checks business hours explicitly.
  await db.query(`UPDATE settings SET business_hours_start = 0, business_hours_end = 24, business_days = '{1,2,3,4,5,6,7}', followup_after_hours = 24`);

  const ai = new FakeAssistant();
  const mailer = new FakeMailer('support@brightbasket.test');
  const ctx: Ctx = {
    db,
    ai,
    mailer,
    publicBaseUrl: 'https://desk.test',
    inboundDomain: 'inbound.brightbasket.test',
    mailFrom: 'support@brightbasket.test',
    background: new Set(),
  };
  const confirmed: string[] = [];
  const app = createApp({
    ctx,
    authSecret: 'test-secret',
    tokenTtlSeconds: 3600,
    version: 'test',
    inboundTopicArn: TOPIC,
    getCert: async () => publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    snsFetch: (async (url: string) => {
      confirmed.push(url);
      return new Response('ok');
    }) as unknown as typeof fetch,
    devRoutes: true,
  });

  await createAgent(db, { name: 'Tolu', email: 'tolu@brightbasket.test', password: 'agent-password-1' });
  const login = await request(app).post('/api/auth/login').send({ email: 'tolu@brightbasket.test', password: 'agent-password-1' });
  const agent = { Authorization: `Bearer ${login.body.token}` };

  return { db, ctx, ai, mailer, app, agent, confirmed };
}

export function signedSns(partial: Omit<SnsMessage, 'Signature' | 'SignatureVersion' | 'SigningCertURL' | 'Timestamp' | 'MessageId' | 'TopicArn'> & Partial<SnsMessage>): SnsMessage {
  const m = {
    MessageId: crypto.randomUUID(),
    TopicArn: TOPIC,
    Timestamp: new Date().toISOString(),
    SignatureVersion: '2',
    SigningCertURL: CERT_URL,
    Signature: '',
    ...partial,
  } as SnsMessage;
  m.Signature = crypto.sign('sha256', Buffer.from(stringToSign(m)), privateKey).toString('base64');
  return m;
}

/** An SES "Received" notification wrapping a raw email, as SES → SNS would send it. */
export function sesNotification(e: { from: string; name?: string; to: string; subject: string; text: string; messageId?: string; inReplyTo?: string; headers?: string[] }) {
  const raw = [
    `From: "${e.name ?? 'Customer'}" <${e.from}>`,
    `To: ${e.to}`,
    `Subject: ${e.subject}`,
    `Message-ID: ${e.messageId ?? `<${crypto.randomUUID()}@mail.customer.test>`}`,
    ...(e.inReplyTo ? [`In-Reply-To: ${e.inReplyTo}`, `References: ${e.inReplyTo}`] : []),
    ...(e.headers ?? []),
    'Content-Type: text/plain; charset=UTF-8',
    '',
    e.text,
  ].join('\r\n');
  return JSON.stringify({
    notificationType: 'Received',
    mail: { messageId: crypto.randomUUID(), destination: [e.to] },
    receipt: { recipients: [e.to], spamVerdict: { status: 'PASS' }, virusVerdict: { status: 'PASS' } },
    content: Buffer.from(raw).toString('base64'),
  });
}

export const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000);
