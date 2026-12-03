import { BedrockAssistant } from './ai/bedrock.js';
import { FakeAssistant } from './ai/fake.js';
import { createApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db.js';
import { FakeMailer, SesMailer } from './email/mailer.js';
import { log } from './lib/log.js';
import { ensureAdmin } from './services/agents.js';
import { drain } from './services/context.js';
import { startWorker } from './worker.js';
const db = createPool({ connectionString: config.databaseUrl, sslCaFile: config.dbSslCaFile });
const ctx = {
    db,
    ai: config.aiProvider === 'bedrock' ? new BedrockAssistant(config.bedrockModelId, config.awsRegion) : new FakeAssistant(),
    mailer: config.mailProvider === 'ses' ? new SesMailer(config.mailFrom, config.awsRegion, process.env.SES_CONFIGURATION_SET) : new FakeMailer(config.mailFrom),
    publicBaseUrl: config.publicBaseUrl,
    inboundDomain: config.inboundDomain,
    mailFrom: config.mailFrom,
    background: new Set(),
};
if (config.isProduction && (ctx.ai.name === 'fake' || ctx.mailer.name === 'fake')) {
    log.warn('running in production with fake providers', { ai: ctx.ai.name, mail: ctx.mailer.name });
}
await ensureAdmin(db, config.adminEmail, config.adminPassword);
const app = createApp({
    ctx,
    authSecret: config.authSecret,
    tokenTtlSeconds: config.tokenTtlSeconds,
    version: config.version,
    inboundTopicArn: config.inboundTopicArn,
    devRoutes: config.devRoutes,
    staticDir: config.staticDir,
    logRequests: config.logRequests,
});
const server = app.listen(config.port, () => {
    log.info('server started', { port: config.port, version: config.version, ai: ctx.ai.name, mail: ctx.mailer.name, worker: config.workerEnabled });
});
const stopWorker = config.workerEnabled ? startWorker(ctx, config.workerIntervalSeconds) : () => { };
// Graceful shutdown: ECS sends SIGTERM, waits (stopTimeout), then SIGKILL. Finish in-flight work first.
const shutdown = (signal) => {
    log.info('shutting down', { signal });
    stopWorker();
    server.close(async () => {
        await drain(ctx).catch(() => { });
        await db.end().catch(() => { });
        process.exit(0);
    });
    setTimeout(() => process.exit(1), 25_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
