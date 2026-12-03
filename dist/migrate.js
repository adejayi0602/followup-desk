// Applies every migrations/*.sql file that hasn't run yet, in name order, each in its own transaction.
// Run before the server starts: `npm run migrate` locally, `node dist/migrate.js` in the container.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, withTransaction } from './db.js';
import { config } from './config.js';
const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
export async function migrate(db, log = console.log) {
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    // Only one process migrates at a time, even if several containers start together.
    const lock = await db.connect();
    const applied = [];
    try {
        await lock.query('SELECT pg_advisory_lock(918273)');
        const done = new Set((await lock.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
        const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
        for (const file of files) {
            if (done.has(file))
                continue;
            const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
            await withTransaction(db, async (tx) => {
                await tx.query(sql);
                await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
            });
            applied.push(file);
            log(`migrated ${file}`);
        }
    }
    finally {
        await lock.query('SELECT pg_advisory_unlock(918273)').catch(() => { });
        lock.release();
    }
    if (!applied.length)
        log('database is up to date');
    return applied;
}
// Run directly: node dist/migrate.js
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    const db = createPool(config.databaseUrl);
    migrate(db)
        .then(() => db.end())
        .catch(async (err) => {
        console.error('migration failed:', err);
        await db.end();
        process.exit(1);
    });
}
