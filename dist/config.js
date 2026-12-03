// All settings come from environment variables (12-factor). In production, secrets have no defaults.
const env = process.env;
const isProduction = env.NODE_ENV === 'production';
function required(name, devDefault) {
    const value = env[name];
    if (value)
        return value;
    if (isProduction)
        throw new Error(`${name} must be set in production`);
    return devDefault;
}
/** DATABASE_URL, or the separate DB_* values that ECS injects from Secrets Manager. */
function databaseUrl() {
    if (env.DATABASE_URL)
        return env.DATABASE_URL;
    if (env.DB_HOST) {
        const user = encodeURIComponent(env.DB_USER ?? 'postgres');
        const pass = encodeURIComponent(env.DB_PASSWORD ?? '');
        return `postgres://${user}:${pass}@${env.DB_HOST}:${env.DB_PORT ?? 5432}/${env.DB_NAME ?? 'followup'}`;
    }
    return required('DATABASE_URL', 'postgres://followup:followup@localhost:5432/followup');
}
export const config = {
    isProduction,
    port: Number(env.PORT ?? 3000),
    version: env.APP_VERSION ?? 'dev',
    databaseUrl: databaseUrl(),
    dbSslCaFile: env.DB_SSL_CA || undefined,
    authSecret: required('AUTH_SECRET', 'dev-only-auth-secret'),
    tokenTtlSeconds: Number(env.TOKEN_TTL_SECONDS ?? 12 * 60 * 60),
    adminEmail: env.ADMIN_EMAIL,
    adminPassword: env.ADMIN_PASSWORD,
    publicBaseUrl: (env.PUBLIC_BASE_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
    staticDir: env.STATIC_DIR,
    aiProvider: (env.AI_PROVIDER ?? 'fake'),
    awsRegion: env.AWS_REGION ?? 'us-east-1',
    bedrockModelId: env.BEDROCK_MODEL_ID ?? 'us.anthropic.claude-haiku-5-5',
    mailProvider: (env.MAIL_PROVIDER ?? 'fake'),
    mailFrom: env.MAIL_FROM ?? 'support@example.com',
    inboundDomain: env.INBOUND_DOMAIN ?? 'example.com',
    inboundTopicArn: env.INBOUND_TOPIC_ARN,
    workerEnabled: env.WORKER_ENABLED !== 'false',
    workerIntervalSeconds: Number(env.WORKER_INTERVAL_SECONDS ?? 60),
    logRequests: env.LOG_REQUESTS !== 'false',
    devRoutes: !isProduction && env.DEV_ROUTES !== 'false',
};
