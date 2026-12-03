// Claude on Amazon Bedrock through the Converse API. Credentials come from the ECS task role; no API key.
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { log, metric } from '../lib/log.js';
import { answerSystemPrompt, followUpSystemPrompt, RESPOND_TOOL, toTurns } from './prompts.js';
import { decisionSchema } from './types.js';
export class BedrockAssistant {
    modelId;
    name = 'bedrock';
    client;
    constructor(modelId, region) {
        this.modelId = modelId;
        this.client = new BedrockRuntimeClient({ region, maxAttempts: 3 });
    }
    async call(system, turns) {
        const started = Date.now();
        const messages = turns.map((t) => ({ role: t.role, content: [{ text: t.text }] }));
        try {
            const res = await this.client.send(new ConverseCommand({
                modelId: this.modelId,
                system: [{ text: system }],
                messages,
                inferenceConfig: { maxTokens: 700, temperature: 0.3 },
                toolConfig: {
                    tools: [{ toolSpec: { name: RESPOND_TOOL.name, description: RESPOND_TOOL.description, inputSchema: { json: RESPOND_TOOL.inputSchema } } }],
                    toolChoice: { tool: { name: RESPOND_TOOL.name } },
                },
            }), { abortSignal: AbortSignal.timeout(30_000) });
            const toolUse = res.output?.message?.content?.find((c) => c.toolUse)?.toolUse;
            const parsed = decisionSchema.safeParse(toolUse?.input);
            if (!parsed.success)
                throw new Error(`Model returned an invalid response: ${parsed.error.issues[0]?.message ?? 'no tool call'}`);
            metric('AiLatency', Date.now() - started, 'Milliseconds');
            log.info('ai call', { model: this.modelId, ms: Date.now() - started, inputTokens: res.usage?.inputTokens, outputTokens: res.usage?.outputTokens, action: parsed.data.action });
            return parsed.data;
        }
        catch (err) {
            metric('AiError');
            throw err;
        }
    }
    answer(ctx) {
        return this.call(answerSystemPrompt(ctx), toTurns(ctx.messages));
    }
    async followUp(ctx) {
        const decision = await this.call(followUpSystemPrompt(ctx), toTurns(ctx.messages, '[No reply from the customer yet. Write the follow-up now.]'));
        return decision.reply;
    }
}
