// Applies the schema on first use when the Supabase <-> Vercel integration
// provides a direct Postgres URL (POSTGRES_URL_NON_POOLING / POSTGRES_URL):
// 001_phase1 first, then 002_cycle. Each step runs only if its tables/columns
// are missing. The SQL is idempotent; a transaction-level advisory lock stops
// two cold starts from running it at once. If no Postgres URL is set, this does
// nothing and the schema can be applied from supabase/makecents/*.sql instead.
import pg from 'pg';
import { SCHEMA_SQL_001, SCHEMA_SQL_002, SCHEMA_VERSION } from './schema-sql.js';

let done = null; // per-instance memo: Promise<{ applied, ready, steps?, reason? }>

function pgUrl() {
  return process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL || '';
}

const READINESS_SQL = `
  select
    to_regclass('public.families') is not null
      and exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = 'bills' and column_name = 'due_day')
      as has_001,
    to_regclass('public.cycle_plans') is not null
      and exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = 'families' and column_name = 'stripe_subscription_id')
      as has_002`;

/** Which steps are still missing: e.g. ['001', '002'], ['002'] or []. */
async function missingSteps(client) {
  const { rows } = await client.query(READINESS_SQL);
  const steps = [];
  if (!rows[0].has_001) steps.push('001');
  if (!rows[0].has_002) steps.push('002');
  return steps;
}

const SQL_BY_STEP = { '001': SCHEMA_SQL_001, '002': SCHEMA_SQL_002 };

async function run() {
  const url = pgUrl();
  if (!url) return { applied: false, ready: null, reason: 'no_postgres_url' };
  const client = new pg.Client({ connectionString: url.replace(/[?&]sslmode=[^&]*/, ''), ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    if ((await missingSteps(client)).length === 0) return { applied: false, ready: true };
    await client.query('begin');
    await client.query("select pg_advisory_xact_lock(hashtext('makecents-schema'))");
    const steps = await missingSteps(client); // re-check: another instance may have finished meanwhile
    for (const step of steps) await client.query(SQL_BY_STEP[step]);
    await client.query('commit');
    if (steps.length) console.log('[migrate] applied', steps.join('+'), SCHEMA_VERSION);
    return { applied: steps.length > 0, ready: true, steps };
  } catch (err) {
    try { await client.query('rollback'); } catch {}
    console.error('[migrate] failed:', err?.code, err?.message);
    return { applied: false, ready: false, reason: 'migration_failed' };
  } finally {
    await client.end().catch(() => {});
  }
}

export function ensureSchema() {
  if (!done) done = run().catch((err) => { done = null; console.error('[migrate]', err?.message); return { applied: false, ready: false, reason: 'connect_failed' }; });
  return done;
}

/** Tests only: forget the per-instance memo so the next call checks again. */
export function __resetSchemaMemo() {
  done = null;
}
