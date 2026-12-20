import pg from 'pg';
import { readFileSync } from 'node:fs';

const { Pool, types } = pg;
types.setTypeParser(20, (v) => parseInt(v, 10));   // bigint (count, sum)
types.setTypeParser(1700, (v) => parseFloat(v));   // numeric

const url = process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/centennial';
// Render's external hostnames need TLS; its internal ones and localhost do not.
const ssl = process.env.PGSSL === '1' || /\.render\.com/.test(url) ? { rejectUnauthorized: false } : false;

export const pool = new Pool({ connectionString: url, ssl, max: 10, idleTimeoutMillis: 30_000 });
pool.on('error', (err) => console.error('[db] idle client error', err.message));

export const q = (text, params) => pool.query(text, params);

/** Run fn inside a transaction. Rolls back if fn throws. */
export async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

/** Everything that changes an event's score takes this lock, so two phones can never race. */
export const lockEvent = (c, eventId) => c.query('SELECT pg_advisory_xact_lock(7, $1)', [eventId]);

export async function migrate() {
  const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
}
