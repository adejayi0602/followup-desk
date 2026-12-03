const ESCALATE = /\b(human|person|agent|manager|refund|money back|compensation|complain|complaint|angry|terrible|unacceptable|damaged|broken|lawyer|fraud)\b/i;
const RESOLVED = /\b(thanks|thank you|sorted|solved|resolved|all good|that's all|that is all)\b/i;
export class FakeAssistant {
    name = 'fake';
    calls = { answer: 0, followUp: 0 };
    async answer(ctx) {
        this.calls.answer++;
        const last = [...ctx.messages].reverse().find((m) => m.author === 'customer')?.body ?? '';
        if (last.includes('AI_FAIL'))
            throw new Error('Simulated model failure');
        const sign = ctx.channel === 'email' ? `\n\n${ctx.businessName} Support` : '';
        if (ESCALATE.test(last)) {
            return { action: 'escalate', reply: `Thanks ${ctx.customerName}. A member of our team will reply to you soon.${sign}`, reason: 'Customer needs a person (keyword match).' };
        }
        if (RESOLVED.test(last)) {
            return { action: 'resolve', reply: `Glad that's sorted, ${ctx.customerName}! Reply any time if you need anything else.${sign}`, reason: 'Customer says the issue is sorted.' };
        }
        // Score each entry: words in the title count double, and a few question types point at a title.
        const text = last.toLowerCase();
        const words = text.split(/\W+/).filter((w) => w.length > 3);
        const intents = [
            [/how long|how many days|when will|arrive/, /time/],
            [/how much|cost|price|fee/, /fee|price/],
            [/pay|card|transfer/, /payment/],
            [/open|hours/, /hours/],
        ];
        const score = (k) => {
            const title = k.title.toLowerCase();
            const content = k.content.toLowerCase();
            let n = words.reduce((a, w) => a + (title.includes(w) ? 2 : 0) + (content.includes(w) ? 1 : 0), 0);
            for (const [q, t] of intents)
                if (q.test(text) && t.test(title))
                    n += 3;
            return n;
        };
        const best = ctx.knowledge.map((k) => ({ k, n: score(k) })).sort((a, b) => b.n - a.n)[0];
        const match = best && best.n >= 2 ? best.k : undefined;
        if (match) {
            return { action: 'reply', reply: `Hi ${ctx.customerName}, about ${match.title.toLowerCase()}: ${match.content}${sign}`, reason: `Answered from "${match.title}".` };
        }
        return { action: 'escalate', reply: `Thanks ${ctx.customerName}, let me check that with the team. Someone will reply soon.${sign}`, reason: 'Not covered by the knowledge base.' };
    }
    async followUp(ctx) {
        this.calls.followUp++;
        const final = ctx.number >= ctx.max ? ' I will close this for now, but just reply any time and we will pick it up again.' : '';
        const sign = ctx.channel === 'email' ? `\n\n${ctx.businessName} Support` : '';
        return `Hi ${ctx.customerName}, just checking in on "${ctx.subject}". Did our last message help, or is there anything else you need?${final}${sign}`;
    }
}
