import { z } from 'zod';

export type ThreadMessage = { author: 'customer' | 'ai' | 'agent' | 'system'; kind: 'message' | 'followup' | 'note'; body: string };

export type ConversationContext = {
  businessName: string;
  tone: string;
  knowledge: { title: string; content: string }[];
  customerName: string;
  subject: string;
  channel: 'email' | 'chat';
  messages: ThreadMessage[];
};

export type FollowUpContext = ConversationContext & { number: number; max: number; hoursQuiet: number };

/** What the model must return. The app, not the model, carries out the action. */
export const decisionSchema = z.object({
  action: z.enum(['reply', 'resolve', 'escalate']),
  reply: z.string().trim().min(1).max(2000),
  reason: z.string().trim().max(300).default(''),
});
export type AiDecision = z.infer<typeof decisionSchema>;

export interface Assistant {
  readonly name: string;
  /** Answer the customer's latest message. */
  answer(ctx: ConversationContext): Promise<AiDecision>;
  /** Write a short, gentle check-in after the customer has gone quiet. */
  followUp(ctx: FollowUpContext): Promise<string>;
}
