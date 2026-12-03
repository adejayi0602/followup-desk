import { readFileSync } from 'node:fs';
import pg from 'pg';
/** On AWS, RDS requires TLS; DB_SSL_CA points at Amazon's CA bundle so the server certificate is verified. */
export function createPool(opts) {
    const o = typeof opts === 'string' ? { connectionString: opts } : opts;
    return new pg.Pool({
        connectionString: o.connectionString,
        max: 10,
        ssl: o.sslCaFile ? { ca: readFileSync(o.sslCaFile, 'utf8'), rejectUnauthorized: true } : undefined,
    });
}
/** Runs `work` inside one database transaction: everything commits together or nothing does. */
export async function withTransaction(db, work) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    }
    catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        throw err;
    }
    finally {
        client.release();
    }
}
export const isUniqueViolation = (err, constraint) => typeof err === 'object' && err !== null && err.code === '23505' &&
    (!constraint || err.constraint === constraint);
