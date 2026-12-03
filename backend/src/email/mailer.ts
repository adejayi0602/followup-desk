// Sending email. SesMailer sends through Amazon SES; FakeMailer keeps an outbox in memory for tests and local dev.
import crypto from 'node:crypto';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { log, metric } from '../lib/log.js';

export type OutgoingEmail = {
  to: string;
  toName: string;
  fromName: string;
  replyTo: string;
  subject: string;
  text: string;
  inReplyTo?: string | null;
  references?: string[];
};

export interface Mailer {
  readonly name: string;
  send(email: OutgoingEmail): Promise<{ messageId: string }>;
}

/** "Name" <addr>, with the name encoded if it isn't plain ASCII. */
function address(name: string, email: string): string {
  const safe = /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, '')}"` : `=?UTF-8?B?${Buffer.from(name).toString('base64')}?=`;
  return `${safe} <${email}>`;
}
const encodeHeader = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v).toString('base64')}?=`);
const oneLine = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();

/** Builds a plain-text MIME message with threading headers, so replies land in the same thread in the customer's inbox. */
export function buildRawEmail(e: OutgoingEmail & { from: string; messageId: string }): string {
  const headers = [
    `From: ${address(oneLine(e.fromName), e.from)}`,
    `To: ${address(oneLine(e.toName), e.to)}`,
    `Reply-To: ${e.replyTo}`,
    `Subject: ${encodeHeader(oneLine(e.subject))}`,
    `Message-ID: ${e.messageId}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-replied',
  ];
  if (e.inReplyTo) headers.push(`In-Reply-To: ${e.inReplyTo}`);
  if (e.references?.length) headers.push(`References: ${e.references.join(' ')}`);
  const body = Buffer.from(e.text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${body}\r\n`;
}

const newMessageId = (domain: string) => `<${crypto.randomUUID()}@${domain}>`;

export class SesMailer implements Mailer {
  readonly name = 'ses';
  private readonly client: SESv2Client;
  constructor(private readonly from: string, region: string, private readonly configurationSet?: string) {
    this.client = new SESv2Client({ region, maxAttempts: 3 });
  }

  async send(email: OutgoingEmail): Promise<{ messageId: string }> {
    const messageId = newMessageId(this.from.split('@')[1] ?? 'localhost');
    const raw = buildRawEmail({ ...email, from: this.from, messageId });
    try {
      const res = await this.client.send(
        new SendEmailCommand({ Content: { Raw: { Data: Buffer.from(raw) } }, ConfigurationSetName: this.configurationSet }),
        { abortSignal: AbortSignal.timeout(15_000) },
      );
      log.info('email sent', { to: email.to, sesMessageId: res.MessageId });
      metric('EmailSent');
      return { messageId };
    } catch (err) {
      metric('EmailSendError');
      throw err;
    }
  }
}

export type SentEmail = OutgoingEmail & { messageId: string; raw: string; at: string };

export class FakeMailer implements Mailer {
  readonly name = 'fake';
  outbox: SentEmail[] = [];
  failNext = false;
  constructor(private readonly from = 'support@example.com') {}

  async send(email: OutgoingEmail): Promise<{ messageId: string }> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Simulated email failure');
    }
    const messageId = newMessageId(this.from.split('@')[1] ?? 'localhost');
    this.outbox.push({ ...email, messageId, raw: buildRawEmail({ ...email, from: this.from, messageId }), at: new Date().toISOString() });
    if (this.outbox.length > 200) this.outbox.shift();
    log.info('email (fake) sent', { to: email.to, subject: email.subject });
    return { messageId };
  }
}
