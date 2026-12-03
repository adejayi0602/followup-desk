import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { parseRawEmail, parseSesNotification } from './email/inbound.js';
import { confirmSubscription, verifySnsMessage } from './email/sns.js';
import { AppError, notFound } from './errors.js';
import { issueToken, requireAgent } from './lib/auth.js';
import { log } from './lib/log.js';
import { rateLimit } from './lib/rate-limit.js';
import { isValidTimezone } from './lib/time.js';
import * as agents from './services/agents.js';
import { respond } from './services/conversation.js';
import { handleInboundEmail } from './services/inbound-email.js';
import * as knowledge from './services/knowledge.js';
import * as requests from './services/requests.js';
import { getSettings, updateSettings } from './services/settings.js';
import { getStats } from './services/stats.js';
const email = z.email('Enter a valid email address.').max(200);
const text = (max, msg = 'This field is required.') => z.string().trim().min(1, msg).max(max);
const schemas = {
    login: z.object({ email: z.string().min(1), password: z.string().min(1) }),
    startChat: z.object({ name: text(80, 'Enter your name.'), email, message: text(4000, 'Type your question.') }),
    chatMessage: z.object({ message: text(4000, 'Type a message.') }),
    createRequest: z.object({
        customerName: text(80, 'Enter the customer name.'),
        customerEmail: email,
        subject: text(200, 'Enter a subject.'),
        message: text(4000, 'Enter the customer message.'),
    }),
    reply: z.object({ message: text(4000, 'Type a reply.') }),
    note: z.object({ note: text(4000, 'Type a note.') }),
    status: z.object({ status: z.enum(['open', 'waiting_on_customer', 'escalated', 'resolved']) }),
    ai: z.object({ enabled: z.boolean() }),
    knowledge: z.object({ title: text(120, 'Enter a title.'), content: text(5000, 'Enter the content.') }),
    agent: z.object({ name: text(80), email, password: z.string().min(10, 'Use at least 10 characters.').max(200) }),
    settings: z
        .object({
        businessName: text(80),
        tone: text(200),
        aiEnabled: z.boolean(),
        followupAfterHours: z.number().min(0.25).max(24 * 14),
        maxFollowups: z.number().int().min(0).max(5),
        closeAfterFollowups: z.boolean(),
        maxAiReplies: z.number().int().min(1).max(50),
        businessHoursStart: z.number().int().min(0).max(23),
        businessHoursEnd: z.number().int().min(1).max(24),
        businessDays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
        timezone: z.string().refine(isValidTimezone, 'Unknown time zone.'),
    })
        .partial()
        .refine((s) => s.businessHoursStart === undefined || s.businessHoursEnd === undefined || s.businessHoursStart < s.businessHoursEnd, 'Opening time must be before closing time.'),
    devInbound: z.object({ from: email, name: z.string().default('Customer'), subject: z.string().default('Question'), text: text(4000), to: z.string().optional(), inReplyTo: z.string().optional() }),
};
function parse(schema, body) {
    const r = schema.safeParse(body);
    if (!r.success)
        throw new AppError(400, 'validation_error', r.error.issues[0]?.message ?? 'Invalid request.');
    return r.data;
}
/** What a customer may see of their own conversation. */
async function chatView(ctx, token) {
    const r = await requests.findRequest(ctx.db, { token });
    if (!r)
        throw notFound('This conversation link is not valid.');
    const s = await getSettings(ctx.db);
    const messages = await requests.getMessages(ctx.db, r.id, { customerVisible: true });
    return {
        token: r.public_token,
        businessName: s.businessName,
        subject: r.subject,
        status: r.status,
        customerName: r.customer_name,
        messages: messages.map((m) => ({ id: m.id, author: m.author, body: m.body, createdAt: m.created_at.toISOString() })),
    };
}
export function createApp(opts) {
    const { ctx } = opts;
    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', 1); // behind the AWS load balancer: req.ip is the client, not the ALB
    app.use((req, res, next) => {
        const id = req.headers['x-amzn-trace-id'] || req.headers['x-request-id'] || crypto.randomUUID();
        res.setHeader('x-request-id', id);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        const start = process.hrtime.bigint();
        res.on('finish', () => {
            const p = req.originalUrl.split('?')[0];
            if (!opts.logRequests || p === '/healthz' || !(p.startsWith('/api') || p.startsWith('/webhooks')))
                return;
            log.info('request', { id, method: req.method, path: p, status: res.statusCode, ms: Math.round(Number(process.hrtime.bigint() - start) / 1e6) });
        });
        next();
    });
    app.get('/healthz', (_req, res) => res.json({ status: 'ok', version: opts.version }));
    app.get('/readyz', async (_req, res) => {
        try {
            await ctx.db.query('SELECT 1');
            res.json({ status: 'ready' });
        }
        catch {
            res.status(503).json({ status: 'database unavailable' });
        }
    });
    // ----- Inbound email: SES → SNS → here. SNS posts JSON with Content-Type text/plain. -----
    app.post('/webhooks/ses-inbound', express.text({ type: '*/*', limit: '12mb' }), async (req, res) => {
        let msg;
        try {
            msg = JSON.parse(req.body);
            await verifySnsMessage(msg, { topicArn: opts.inboundTopicArn, getCert: opts.getCert });
        }
        catch (err) {
            log.warn('rejected sns message', { error: err.message });
            return res.status(403).json({ error: { code: 'forbidden', message: 'Invalid SNS message.' } });
        }
        if (msg.Type === 'SubscriptionConfirmation') {
            await confirmSubscription(msg, opts.snsFetch);
            log.info('sns subscription confirmed', { topic: msg.TopicArn });
            return res.json({ ok: true });
        }
        if (msg.Type !== 'Notification')
            return res.json({ ok: true });
        const email = await parseSesNotification(msg.Message);
        if ('skip' in email) {
            log.info('inbound email skipped', { reason: email.skip });
            return res.json({ ok: true, skipped: email.skip });
        }
        const result = await handleInboundEmail(ctx, email);
        res.json({ ok: true, ...result });
    });
    app.use(express.json({ limit: '50kb' }));
    const api = express.Router();
    const agentOnly = requireAgent(opts.authSecret);
    // ----- Public: customer chat -----
    api.get('/public/info', async (_req, res) => res.json({ businessName: (await getSettings(ctx.db)).businessName }));
    api.post('/public/chat', rateLimit({ limit: 5, windowSeconds: 600 }), async (req, res) => {
        const input = parse(schemas.startChat, req.body);
        const subject = input.message.split('\n')[0].slice(0, 80);
        const r = await requests.createRequest(ctx, { name: input.name, email: input.email, subject, body: input.message, channel: 'chat' });
        await respond(ctx, r.id);
        res.status(201).json(await chatView(ctx, r.public_token));
    });
    api.get('/public/chat/:token', async (req, res) => res.json(await chatView(ctx, String(req.params.token))));
    api.post('/public/chat/:token/messages', rateLimit({ limit: 20, windowSeconds: 600, key: (req) => `${req.ip}:${req.params.token}` }), async (req, res) => {
        const { message } = parse(schemas.chatMessage, req.body);
        const r = await requests.findRequest(ctx.db, { token: String(req.params.token) });
        if (!r)
            throw notFound('This conversation link is not valid.');
        await requests.addCustomerMessage(ctx, r.id, message, 'chat');
        await respond(ctx, r.id);
        res.json(await chatView(ctx, r.public_token));
    });
    // ----- Agents -----
    api.post('/auth/login', rateLimit({ limit: 10, windowSeconds: 300 }), async (req, res) => {
        const { email, password } = parse(schemas.login, req.body);
        const agent = await agents.login(ctx.db, email, password);
        res.json({ token: issueToken(agent.id, opts.authSecret, opts.tokenTtlSeconds), agent });
    });
    api.get('/me', agentOnly, async (req, res) => {
        const agent = await agents.getAgent(ctx.db, req.agentId);
        if (!agent)
            throw new AppError(401, 'unauthorized', 'Please sign in.');
        res.json(agent);
    });
    api.post('/agents', agentOnly, async (req, res) => res.status(201).json(await agents.createAgent(ctx.db, parse(schemas.agent, req.body))));
    const agentName = async (req) => (await agents.getAgent(ctx.db, req.agentId))?.name ?? 'An agent';
    api.get('/requests', agentOnly, async (req, res) => {
        const status = req.query.status ? requests.assertStatus(String(req.query.status)) : undefined;
        res.json({ items: await requests.listRequests(ctx.db, { status, q: req.query.q ? String(req.query.q) : undefined }) });
    });
    api.post('/requests', agentOnly, async (req, res) => {
        // e.g. a request that came in by phone: the AI answers it by email and follows up.
        const input = parse(schemas.createRequest, req.body);
        const r = await requests.createRequest(ctx, { name: input.customerName, email: input.customerEmail, subject: input.subject, body: input.message, channel: 'email' });
        await requests.addNote(ctx.db, r.id, `${await agentName(req)} logged this request.`);
        await respond(ctx, r.id);
        res.status(201).json(await requests.requestDetail(ctx.db, r.id));
    });
    api.get('/requests/:id', agentOnly, async (req, res) => res.json(await requests.requestDetail(ctx.db, String(req.params.id))));
    api.post('/requests/:id/reply', agentOnly, async (req, res) => {
        await requests.agentReply(ctx, String(req.params.id), await agentName(req), parse(schemas.reply, req.body).message);
        res.json(await requests.requestDetail(ctx.db, String(req.params.id)));
    });
    api.post('/requests/:id/notes', agentOnly, async (req, res) => {
        await requests.getRequest(ctx.db, String(req.params.id));
        await requests.addNote(ctx.db, String(req.params.id), parse(schemas.note, req.body).note, 'agent', { agent: await agentName(req) });
        res.json(await requests.requestDetail(ctx.db, String(req.params.id)));
    });
    api.post('/requests/:id/status', agentOnly, async (req, res) => {
        await requests.setStatus(ctx, String(req.params.id), parse(schemas.status, req.body).status, await agentName(req));
        res.json(await requests.requestDetail(ctx.db, String(req.params.id)));
    });
    api.post('/requests/:id/ai', agentOnly, async (req, res) => {
        await requests.setAi(ctx, String(req.params.id), parse(schemas.ai, req.body).enabled, await agentName(req), respond);
        res.json(await requests.requestDetail(ctx.db, String(req.params.id)));
    });
    api.get('/settings', agentOnly, async (_req, res) => res.json(await getSettings(ctx.db)));
    api.put('/settings', agentOnly, async (req, res) => res.json(await updateSettings(ctx.db, parse(schemas.settings, req.body))));
    api.get('/knowledge', agentOnly, async (_req, res) => res.json({ items: await knowledge.listKnowledge(ctx.db) }));
    api.post('/knowledge', agentOnly, async (req, res) => res.status(201).json(await knowledge.createKnowledge(ctx.db, parse(schemas.knowledge, req.body))));
    api.put('/knowledge/:id', agentOnly, async (req, res) => res.json(await knowledge.updateKnowledge(ctx.db, String(req.params.id), parse(schemas.knowledge, req.body))));
    api.delete('/knowledge/:id', agentOnly, async (req, res) => {
        await knowledge.deleteKnowledge(ctx.db, String(req.params.id));
        res.status(204).end();
    });
    api.get('/stats', agentOnly, async (_req, res) => res.json(await getStats(ctx.db)));
    // ----- Development only: simulate inbound email and read the fake outbox -----
    if (opts.devRoutes) {
        api.post('/dev/inbound-email', async (req, res) => {
            const e = parse(schemas.devInbound, req.body);
            const raw = [
                `From: "${e.name}" <${e.from}>`,
                `To: ${e.to ?? ctx.mailFrom}`,
                `Subject: ${e.subject}`,
                `Message-ID: <${crypto.randomUUID()}@dev.local>`,
                ...(e.inReplyTo ? [`In-Reply-To: ${e.inReplyTo}`] : []),
                'Content-Type: text/plain; charset=UTF-8',
                '',
                e.text,
            ].join('\r\n');
            res.json(await handleInboundEmail(ctx, await parseRawEmail(raw)));
        });
        api.get('/dev/outbox', (_req, res) => res.json({ items: [...(ctx.mailer.outbox ?? [])].reverse().map(({ raw: _raw, ...m }) => m) }));
    }
    app.use('/api', api);
    app.use('/api', (_req, _res, next) => next(notFound('Not found.')));
    // ----- The React app, built into the same image -----
    if (opts.staticDir && existsSync(opts.staticDir)) {
        const dir = path.resolve(opts.staticDir);
        app.use('/assets', express.static(path.join(dir, 'assets'), { immutable: true, maxAge: '1y' }));
        app.use(express.static(dir, { index: false, maxAge: 0 }));
        app.get(/^\/(?!api\/|webhooks\/|assets\/).*/, (_req, res) => {
            res.setHeader('Cache-Control', 'no-cache');
            res.sendFile(path.join(dir, 'index.html'));
        });
    }
    app.use((err, req, res, _next) => {
        if (err instanceof AppError)
            return res.status(err.status).json({ error: { code: err.code, message: err.message } });
        if (err.type === 'entity.parse.failed')
            return res.status(400).json({ error: { code: 'bad_json', message: 'The request body is not valid JSON.' } });
        if (err.type === 'entity.too.large')
            return res.status(413).json({ error: { code: 'too_large', message: 'The request is too large.' } });
        log.error('unhandled error', { path: req.path, error: String(err?.stack ?? err) });
        res.status(500).json({ error: { code: 'internal', message: 'Something went wrong. Please try again.' } });
    });
    return app;
}
