// Turning an SES "Received" notification into a clean customer message.
import { simpleParser } from 'mailparser';

export type InboundEmail = {
  fromEmail: string;
  fromName: string;
  subject: string;
  text: string;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  recipients: string[];
  autoSubmitted: boolean;
};

type SesReceived = {
  notificationType?: string;
  content?: string;
  mail?: { messageId?: string; destination?: string[] };
  receipt?: {
    recipients?: string[];
    spamVerdict?: { status?: string };
    virusVerdict?: { status?: string };
  };
};

/** SES receipt rule → SNS action with Base64 encoding: the raw email is in `content`. */
export async function parseSesNotification(messageJson: string): Promise<InboundEmail | { skip: string }> {
  let n: SesReceived;
  try {
    n = JSON.parse(messageJson) as SesReceived;
  } catch {
    return { skip: 'not json' };
  }
  if (n.notificationType !== 'Received' || !n.content) return { skip: `notification type ${n.notificationType ?? 'unknown'}` };
  if (n.receipt?.spamVerdict?.status === 'FAIL' || n.receipt?.virusVerdict?.status === 'FAIL') return { skip: 'spam or virus' };
  const raw = Buffer.from(n.content, 'base64');
  const parsed = await parseRawEmail(raw);
  return { ...parsed, recipients: n.receipt?.recipients ?? n.mail?.destination ?? parsed.recipients };
}

export async function parseRawEmail(raw: Buffer | string): Promise<InboundEmail> {
  const mail = await simpleParser(raw);
  const from = mail.from?.value[0];
  const refs = mail.references ? (Array.isArray(mail.references) ? mail.references : [mail.references]) : [];
  const to = (Array.isArray(mail.to) ? mail.to : mail.to ? [mail.to] : []).flatMap((a) => a.value.map((v) => v.address ?? ''));
  const autoSubmitted = String(mail.headers.get('auto-submitted') ?? 'no').toLowerCase() !== 'no' || mail.headers.has('x-autoreply');
  const text = mail.text ?? (typeof mail.html === 'string' ? mail.html.replace(/<[^>]+>/g, ' ') : '');
  return {
    fromEmail: (from?.address ?? '').toLowerCase(),
    fromName: from?.name || from?.address?.split('@')[0] || 'Customer',
    subject: mail.subject?.trim() || '(no subject)',
    text,
    messageId: mail.messageId ?? null,
    inReplyTo: mail.inReplyTo ?? null,
    references: refs,
    recipients: to.filter(Boolean),
    autoSubmitted,
  };
}

/** Keeps only what the customer just wrote: drops the quoted earlier messages and the signature. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const next = (lines[i + 1] ?? '').trim();
    const isQuoteHeader =
      /^On\b.+\bwrote:$/.test(line) ||
      (/^On\b/.test(line) && /wrote:$/.test(next)) ||
      /^-{2,}\s*Original Message\s*-{2,}$/i.test(line) ||
      (/^From:\s/.test(line) && /^(Sent|Date):\s/.test(next)) ||
      line.startsWith('>') ||
      line === '--' ||
      line === '-- ' ||
      /^Sent from my (iPhone|Android|phone)/i.test(line);
    if (isQuoteHeader) {
      end = i;
      break;
    }
  }
  return lines.slice(0, end).join('\n').trim();
}

/** reply+<token>@inbound-domain → token */
export function tokenFromRecipients(recipients: string[], inboundDomain: string): string | null {
  const domain = inboundDomain.toLowerCase().replace(/\./g, '\\.');
  const re = new RegExp(`^reply\\+([a-z0-9]{8,40})@${domain}$`, 'i');
  for (const r of recipients) {
    const m = re.exec(r.trim());
    if (m) return m[1]!.toLowerCase();
  }
  return null;
}
