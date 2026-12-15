// PostgreSQL (Supabase) database layer. Replaces the old SQLite file.
// Every function is async: use  await db.get(...)  /  await db.all(...)  /  await db.run(...)
const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Add your Supabase connection string to the environment variables.');
  process.exit(1);
}
const url = process.env.DATABASE_URL.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '');
const local = /localhost|127\.0\.0\.1/.test(url);
const pool = new Pool({
  connectionString: url,
  ssl: local ? false : { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 20000,
});
pool.on('error', e => console.error('database pool error:', e.message));

// lets us keep writing ? placeholders; they become $1, $2, ...
const conv = sql => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
const runner = c => ({
  all: async (sql, ...p) => (await c.query(conv(sql), p)).rows,
  get: async (sql, ...p) => (await c.query(conv(sql), p)).rows[0],
  // for INSERT ... RETURNING id the new id comes back as .id
  run: async (sql, ...p) => { const r = await c.query(conv(sql), p); return { id: r.rows[0] && r.rows[0].id, changes: r.rowCount }; },
});

const db = runner(pool);
// same timestamp text format the SQLite version used: 2026-12-09 10:30:00
db.NOW = "to_char(now() at time zone 'utc','YYYY-MM-DD HH24:MI:SS')";

db.tx = async fn => {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(runner(c));
    await c.query('COMMIT');
    return r;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally { c.release(); }
};

db.setting = async k => { const r = await db.get('SELECT v FROM settings WHERE k=?', k); return r ? r.v : ''; };
db.setSetting = (k, v) => db.run('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v);

db.init = async () => {
  await pool.query(`
CREATE TABLE IF NOT EXISTS users(
  id SERIAL PRIMARY KEY, phone TEXT UNIQUE NOT NULL, email TEXT, name TEXT,
  role TEXT NOT NULL, language TEXT DEFAULT 'sw', lat DOUBLE PRECISION, lng DOUBLE PRECISION,
  password_hash TEXT NOT NULL, profile TEXT, created_at TEXT DEFAULT ${db.NOW});
CREATE TABLE IF NOT EXISTS plans(
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL, created_by TEXT DEFAULT 'user', created_at TEXT DEFAULT ${db.NOW});
CREATE TABLE IF NOT EXISTS tasks(
  id SERIAL PRIMARY KEY, plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, series_id TEXT, title TEXT NOT NULL, notes TEXT DEFAULT '',
  due_at TEXT NOT NULL, repeat TEXT DEFAULT 'none', done INTEGER DEFAULT 0, subs TEXT);
CREATE TABLE IF NOT EXISTS reports(
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, type TEXT, summary TEXT,
  lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, acc DOUBLE PRECISION, photo TEXT, status TEXT DEFAULT 'new',
  note TEXT, reviewer_id INTEGER, source TEXT DEFAULT 'ai', created_at TEXT DEFAULT ${db.NOW});
CREATE TABLE IF NOT EXISTS assigned_tasks(
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, details TEXT,
  report_id INTEGER, status TEXT DEFAULT 'assigned', note TEXT,
  created_at TEXT DEFAULT ${db.NOW}, updated_at TEXT DEFAULT ${db.NOW});
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS alerts(
  id SERIAL PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, severity TEXT DEFAULT 'info',
  category TEXT DEFAULT 'general', audience TEXT DEFAULT 'all', author_id INTEGER, created_at TEXT DEFAULT ${db.NOW});
CREATE TABLE IF NOT EXISTS alert_reads(alert_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(alert_id, user_id));
ALTER TABLE users ADD COLUMN IF NOT EXISTS loc_acc DOUBLE PRECISION;
ALTER TABLE users ADD COLUMN IF NOT EXISTS loc_updated TEXT;
ALTER TABLE assigned_tasks ADD COLUMN IF NOT EXISTS withdrawal_reason TEXT;
ALTER TABLE assigned_tasks ADD COLUMN IF NOT EXISTS user_hidden INTEGER DEFAULT 0;
CREATE INDEX IF NOT EXISTS tasks_user_due ON tasks(user_id, due_at);
CREATE INDEX IF NOT EXISTS tasks_series ON tasks(series_id);
CREATE INDEX IF NOT EXISTS reports_status ON reports(status);
-- Supabase exposes tables through a public web API. Row Level Security with no policies
-- blocks that API completely. This server connects with the database owner login, which is not affected.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE assigned_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_reads ENABLE ROW LEVEL SECURITY;
`);
};

module.exports = db;
