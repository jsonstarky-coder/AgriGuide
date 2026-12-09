const { DatabaseSync } = require('node:sqlite'); // built into Node, no compiler needed
const db = new DatabaseSync(process.env.DB_FILE || 'data.db');
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, phone TEXT UNIQUE NOT NULL, email TEXT, name TEXT,
  role TEXT NOT NULL, language TEXT DEFAULT 'sw', lat REAL, lng REAL, location_accuracy REAL, location_updated_at TEXT,
  password_hash TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS plans(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL, created_by TEXT DEFAULT 'user', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tasks(
  id INTEGER PRIMARY KEY, plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, series_id TEXT, title TEXT NOT NULL, notes TEXT DEFAULT '',
  due_at TEXT NOT NULL, repeat TEXT DEFAULT 'none', done INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reports(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, type TEXT, summary TEXT,
  lat REAL NOT NULL, lng REAL NOT NULL, acc REAL, photo TEXT, status TEXT DEFAULT 'new',
  note TEXT, reviewer_id INTEGER, source TEXT DEFAULT 'ai', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS assigned_tasks(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, details TEXT,
  report_id INTEGER, status TEXT DEFAULT 'assigned', note TEXT, completed_lat REAL, completed_lng REAL, completion_accuracy REAL, location_match INTEGER, location_distance_m REAL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS staff_alerts(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general', severity TEXT NOT NULL DEFAULT 'info',
  audience TEXT NOT NULL DEFAULT 'all', author_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS staff_alert_reads(
  alert_id INTEGER NOT NULL REFERENCES staff_alerts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(alert_id,user_id));
`);
try { db.exec('ALTER TABLE users ADD COLUMN profile TEXT'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN location_accuracy REAL'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN location_updated_at TEXT'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE tasks ADD COLUMN subs TEXT'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE assigned_tasks ADD COLUMN completed_lat REAL'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE assigned_tasks ADD COLUMN completed_lng REAL'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE assigned_tasks ADD COLUMN completion_accuracy REAL'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE assigned_tasks ADD COLUMN location_match INTEGER'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE assigned_tasks ADD COLUMN location_distance_m REAL'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE assigned_tasks ADD COLUMN withdrawal_reason TEXT'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE assigned_tasks ADD COLUMN user_hidden INTEGER DEFAULT 0'); } catch (e) { /* column already exists */ }
// Keep the latest explicitly shared user location; clear legacy task-completion GPS fields.
db.exec('UPDATE assigned_tasks SET completed_lat=NULL,completed_lng=NULL,completion_accuracy=NULL,location_match=NULL,location_distance_m=NULL WHERE completed_lat IS NOT NULL OR completed_lng IS NOT NULL OR completion_accuracy IS NOT NULL OR location_match IS NOT NULL OR location_distance_m IS NOT NULL');
// lets the rest of the code use db.transaction(fn)
db.transaction = fn => (...a) => { db.exec('BEGIN'); try { const r = fn(...a); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
db.setting = k => { const r = db.prepare('SELECT v FROM settings WHERE k=?').get(k); return r ? r.v : ''; };
db.setSetting = (k, v) => db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, v);
module.exports = db;
