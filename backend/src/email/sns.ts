// Amazon SNS delivers inbound emails to our HTTPS webhook. Anyone can POST to a public URL, so every message's
// signature is checked against Amazon's certificate before we trust it.
// https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
import crypto from 'node:crypto';

export type SnsMessage = {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: '1' | '2';
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
};

const AMAZON_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** Only certificates and confirmation links hosted by SNS itself are trusted. */
export function isAmazonSnsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && AMAZON_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

export function stringToSign(m: SnsMessage): string {
  const keys =
    m.Type === 'Notification'
      ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return keys
    .filter((k) => m[k as keyof SnsMessage] !== undefined)
    .map((k) => `${k}\n${m[k as keyof SnsMessage]}\n`)
    .join('');
}

export type CertFetcher = (url: string) => Promise<string>;

const certCache = new Map<string, string>();
export const fetchCert: CertFetcher = async (url) => {
  const cached = certCache.get(url);
  if (cached) return cached;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Could not fetch SNS certificate (${res.status})`);
  const pem = await res.text();
  certCache.set(url, pem);
  return pem;
};

export async function verifySnsMessage(m: SnsMessage, opts: { topicArn?: string; getCert?: CertFetcher; maxAgeMinutes?: number }): Promise<void> {
  if (!m || typeof m !== 'object' || !m.Signature || !m.SigningCertURL) throw new Error('Not an SNS message');
  if (opts.topicArn && m.TopicArn !== opts.topicArn) throw new Error('Unexpected SNS topic');
  if (!isAmazonSnsUrl(m.SigningCertURL)) throw new Error('Untrusted SNS certificate URL');
  const age = Date.now() - Date.parse(m.Timestamp);
  if (!(age < (opts.maxAgeMinutes ?? 60) * 60_000)) throw new Error('SNS message is too old');
  const cert = await (opts.getCert ?? fetchCert)(m.SigningCertURL);
  const algorithm = m.SignatureVersion === '2' ? 'sha256' : 'sha1';
  const ok = crypto.verify(algorithm, Buffer.from(stringToSign(m), 'utf8'), cert, Buffer.from(m.Signature, 'base64'));
  if (!ok) throw new Error('Invalid SNS signature');
}

/** Visiting SubscribeURL is how an HTTPS endpoint accepts an SNS subscription. */
export async function confirmSubscription(m: SnsMessage, fetcher: typeof fetch = fetch): Promise<void> {
  if (!m.SubscribeURL || !isAmazonSnsUrl(m.SubscribeURL)) throw new Error('Untrusted SubscribeURL');
  const res = await fetcher(m.SubscribeURL, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Subscription confirmation failed (${res.status})`);
}
