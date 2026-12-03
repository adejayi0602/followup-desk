// The two AWS adapters can't call AWS in CI, so these tests intercept the SDK call and check exactly what would be sent,
// and how the response is handled. (The live check is the smoke test after each deploy.)
import { BedrockRuntimeClient, type ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { SESv2Client, type SendEmailCommand } from '@aws-sdk/client-sesv2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BedrockAssistant } from '../src/ai/bedrock.js';
import type { ConversationContext } from '../src/ai/types.js';
import { parseRawEmail } from '../src/email/inbound.js';
import { SesMailer } from '../src/email/mailer.js';
import { setSilent } from '../src/lib/log.js';

setSilent(true);
afterEach(() => vi.restoreAllMocks());

const ctx: ConversationContext = {
  businessName: 'Bright Basket',
  tone: 'warm',
  knowledge: [{ title: 'Opening hours', content: 'Mon–Sat, 9am–6pm.' }],
  customerName: 'Ada',
  subject: 'Hours',
  channel: 'chat',
  messages: [
    { author: 'customer', kind: 'message', body: 'When are you open?' },
  ],
};

const toolReply = (input: unknown) => ({
  output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 't1', name: 'respond', input } }] } },
  usage: { inputTokens: 100, outputTokens: 20 },
});

describe('BedrockAssistant', () => {
  it('calls Converse with the model, the system prompt and a forced respond tool, and returns the decision', async () => {
    const send = vi.spyOn(BedrockRuntimeClient.prototype, 'send').mockResolvedValue(toolReply({ action: 'reply', reply: 'We open 9am–6pm, Monday to Saturday.', reason: 'From hours.' }) as never);
    const ai = new BedrockAssistant('us.anthropic.claude-haiku-5-5', 'us-east-1');
    const decision = await ai.answer(ctx);
    expect(decision).toEqual({ action: 'reply', reply: 'We open 9am–6pm, Monday to Saturday.', reason: 'From hours.' });

    const input = (send.mock.calls[0]![0] as ConverseCommand).input;
    expect(input.modelId).toBe('us.anthropic.claude-haiku-5-5');
    expect(input.system?.[0]?.text).toContain('Mon–Sat, 9am–6pm.');
    expect(input.messages).toEqual([{ role: 'user', content: [{ text: 'When are you open?' }] }]);
    expect(input.toolConfig?.toolChoice).toEqual({ tool: { name: 'respond' } });
    expect(input.toolConfig?.tools?.[0]?.toolSpec?.name).toBe('respond');
  });

  it('rejects a response that does not follow the tool schema (so the request is escalated, not answered wrongly)', async () => {
    vi.spyOn(BedrockRuntimeClient.prototype, 'send').mockResolvedValue(toolReply({ action: 'approve_refund', reply: 'Done!' }) as never);
    await expect(new BedrockAssistant('m', 'us-east-1').answer(ctx)).rejects.toThrow(/invalid response/);
    vi.spyOn(BedrockRuntimeClient.prototype, 'send').mockResolvedValue({ output: { message: { role: 'assistant', content: [{ text: 'plain text' }] } } } as never);
    await expect(new BedrockAssistant('m', 'us-east-1').answer(ctx)).rejects.toThrow(/invalid response/);
  });

  it('writes follow-ups with a final user turn after our last message', async () => {
    const send = vi.spyOn(BedrockRuntimeClient.prototype, 'send').mockResolvedValue(toolReply({ action: 'reply', reply: 'Just checking in!', reason: '' }) as never);
    const text = await new BedrockAssistant('m', 'us-east-1').followUp({
      ...ctx,
      messages: [...ctx.messages, { author: 'ai', kind: 'message', body: 'We open at 9.' }],
      number: 1,
      max: 2,
      hoursQuiet: 25,
    });
    expect(text).toBe('Just checking in!');
    const msgs = (send.mock.calls[0]![0] as ConverseCommand).input.messages!;
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(msgs.at(-1)!.content![0]!.text).toMatch(/No reply from the customer yet/);
  });
});

describe('SesMailer', () => {
  it('sends a raw MIME email with threading headers and returns our Message-ID', async () => {
    const send = vi.spyOn(SESv2Client.prototype, 'send').mockResolvedValue({ MessageId: 'ses-123' } as never);
    const mailer = new SesMailer('support@help.example.com', 'us-east-1');
    const { messageId } = await mailer.send({
      to: 'ada@example.com', toName: 'Ada', fromName: 'Bright Basket Support', replyTo: 'reply+abc@help.example.com',
      subject: 'Re: Hours', text: 'We open at 9.', inReplyTo: '<c1@mail.test>', references: ['<c1@mail.test>'],
    });
    expect(messageId).toMatch(/^<[0-9a-f-]{36}@help\.example\.com>$/);
    const raw = Buffer.from((send.mock.calls[0]![0] as SendEmailCommand).input.Content!.Raw!.Data!).toString();
    const parsed = await parseRawEmail(raw);
    expect(parsed).toMatchObject({ subject: 'Re: Hours', messageId, inReplyTo: '<c1@mail.test>' });
    expect(parsed.text.trim()).toBe('We open at 9.');
    expect(raw).toContain('Reply-To: reply+abc@help.example.com');
    expect(raw).toContain('From: "Bright Basket Support" <support@help.example.com>');
  });
});
