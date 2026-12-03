import { z } from 'zod';
/** What the model must return. The app, not the model, carries out the action. */
export const decisionSchema = z.object({
    action: z.enum(['reply', 'resolve', 'escalate']),
    reply: z.string().trim().min(1).max(2000),
    reason: z.string().trim().max(300).default(''),
});
