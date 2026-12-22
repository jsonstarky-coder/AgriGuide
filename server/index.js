require('dotenv').config();
const express = require('express'), helmet = require('helmet'), cors = require('cors'), rateLimit = require('express-rate-limit');
require('express-async-errors'); // lets async route handlers report errors properly
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), path = require('path');
const db = require('./db'), ai = require('./ai');
const SECRET = process.env.JWT_SECRET || 'dev-secret';
const app = express();
app.set('trust proxy', 1); // Render sits behind a proxy; needed so rate limits count each user separately
app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null, defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'", 'https://api.open-meteo.com'] } } }), cors(), express.json({ limit: '8mb' }));
// Farmers and pastoralists use the mobile app. Only staff use the website (/admin and /officer).
app.get('/', (req, res) => res.type('html').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AgriGuide</title><body style="font-family:system-ui,sans-serif;max-width:520px;margin:48px auto;padding:0 20px;line-height:1.6"><h2>AgriGuide</h2><p>Farmers and pastoralists use the AgriGuide mobile app.</p><p>Staff: <a href="/admin">Admin</a> &middot; <a href="/officer">Officer</a></p></body>'));
app.use(express.static(path.join(__dirname, '..', 'public')));
const sign = u => jwt.sign({ id: u.id, role: u.role }, SECRET, { expiresIn: '30d' });
const auth = (req, res, next) => { try { req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET); next(); } catch { res.status(401).json({ error: 'login required' }); } };
const need = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'not allowed for your role' }));
const staff = need('admin', 'officer'), adminOnly = need('admin');
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 40, message: { error: 'Too many sign-in attempts. Please wait a few minutes and try again.' } });
const aiLimit = rateLimit({ windowMs: 60 * 1000, max: 20 });
const future = s => Date.parse(s) > Date.now();
// the key and model set in Render (environment variables) win over anything saved in the admin page
const gcfg = async () => ({ key: process.env.GEMINI_API_KEY || (await db.setting('gemini_key')) || '', model: process.env.GEMINI_MODEL || (await db.setting('gemini_model')) || 'gemini-3.8-flash' });
const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
const itemsOf = profile => { try { return (JSON.parse(profile || '{}').items || []).filter(i => i && i.name).slice(0, 30).map(i => ({ name: String(i.name).slice(0, 40), qty: +i.qty || 0, unit: i.unit })); } catch { return []; } };

// health check (also touches the database, so an uptime monitor keeps Supabase awake too)
app.get('/health', async (req, res) => { try { await db.get('SELECT 1 AS ok'); res.json({ ok: true }); } catch (e) { res.status(503).json({ ok: false }); } });

// ---- auth: phone + password, role chosen at sign-up, location optional ----
app.post('/api/auth/register', authLimit, async (req, res) => {
  const { phone, email, password, name, role, language } = req.body || {};
  const loc = (req.body || {}).location || {}, lat = num(loc.lat ?? (req.body || {}).lat), lng = num(loc.lng ?? (req.body || {}).lng), acc = num(loc.accuracy);
  if (!/^\+?\d{9,15}$/.test(phone || '')) return res.status(400).json({ error: 'valid phone number required' });
  if (!password || password.length < 6) return res.status(400).json({ error: 'password needs 6+ characters' });
  if (!['farmer', 'pastoralist'].includes(role)) return res.status(400).json({ error: 'role must be farmer or pastoralist' });
  if (await db.get('SELECT 1 FROM users WHERE phone=?', phone)) return res.status(409).json({ error: 'phone already registered' });
  const okLoc = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const r = await db.run('INSERT INTO users(phone,email,name,role,language,lat,lng,loc_acc,loc_updated,password_hash) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING id',
    phone, email || null, name || '', role, language === 'en' ? 'en' : 'sw', okLoc ? lat : null, okLoc ? lng : null, okLoc ? acc : null, okLoc ? stamp() : null, bcrypt.hashSync(password, 10));
  res.status(201).json({ token: sign({ id: r.id, role }), role });
});
app.post('/api/auth/login', authLimit, async (req, res) => {
  const ph = String((req.body || {}).phone || '').replace(/[\s-]/g, ''), bare = ph.replace(/^\+/, '');
  const u = await db.get('SELECT * FROM users WHERE phone IN (?,?,?) ORDER BY id LIMIT 1', ph, bare, '+' + bare);
  if (!u || !bcrypt.compareSync((req.body || {}).password || '', u.password_hash)) return res.status(401).json({ error: 'wrong phone or password' });
  res.json({ token: sign(u), role: u.role });
});
app.get('/api/me', auth, async (req, res) => {
  const u = await db.get('SELECT id,phone,email,name,role,language,lat,lng,profile,created_at FROM users WHERE id=?', req.user.id);
  if (!u) return res.status(401).json({ error: 'login required' });
  res.json(u);
});
app.patch('/api/me', auth, async (req, res) => {
  const { language, lat, lng, name, email, profile } = req.body || {};
  await db.run('UPDATE users SET language=COALESCE(?,language),lat=COALESCE(?,lat),lng=COALESCE(?,lng),name=COALESCE(?,name),email=COALESCE(?,email),profile=COALESCE(?,profile) WHERE id=?', language ?? null, lat ?? null, lng ?? null, name ?? null, email ?? null, profile ? JSON.stringify(profile) : null, req.user.id);
  res.json({ ok: true });
});
app.delete('/api/me', auth, async (req, res) => {
  await db.tx(async c => {
    await c.run('DELETE FROM plans WHERE user_id=?', req.user.id); await c.run('DELETE FROM tasks WHERE user_id=?', req.user.id);
    await c.run('DELETE FROM assigned_tasks WHERE user_id=?', req.user.id); await c.run('DELETE FROM alert_reads WHERE user_id=?', req.user.id); await c.run('DELETE FROM users WHERE id=?', req.user.id);
  });
  res.json({ ok: true });
});

// ---- saved location (used for Home weather and local AI advice) ----
const locOf = u => ({ lat: u && u.lat !== undefined ? u.lat : null, lng: u && u.lng !== undefined ? u.lng : null, accuracy: u ? u.loc_acc : null, updated_at: u ? u.loc_updated : null });
app.get('/api/me/location', auth, async (req, res) => res.json(locOf(await db.get('SELECT lat,lng,loc_acc,loc_updated FROM users WHERE id=?', req.user.id))));
app.put('/api/me/location', auth, async (req, res) => {
  const b = req.body || {}, lat = num(b.lat), lng = num(b.lng);
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return res.status(400).json({ error: 'a valid location is required' });
  await db.run('UPDATE users SET lat=?,lng=?,loc_acc=?,loc_updated=? WHERE id=?', lat, lng, num(b.accuracy), stamp(), req.user.id);
  res.json(locOf(await db.get('SELECT lat,lng,loc_acc,loc_updated FROM users WHERE id=?', req.user.id)));
});
app.delete('/api/me/location', auth, async (req, res) => { await db.run('UPDATE users SET lat=NULL,lng=NULL,loc_acc=NULL,loc_updated=NULL WHERE id=?', req.user.id); res.json({ ok: true }); });

// ---- change phone number or password (needs the current password) ----
app.put('/api/me/account', auth, authLimit, async (req, res) => {
  const { phone, currentPassword, password } = req.body || {};
  const u = await db.get('SELECT * FROM users WHERE id=?', req.user.id); if (!u) return res.status(401).json({ error: 'login required' });
  if (!bcrypt.compareSync(currentPassword || '', u.password_hash)) return res.status(403).json({ error: 'current password is wrong' });
  const np = String(phone || '').replace(/\s/g, '') || u.phone;
  if (!/^\+?\d{9,15}$/.test(np)) return res.status(400).json({ error: 'valid phone number required' });
  if (password && password.length < 6) return res.status(400).json({ error: 'password needs 6+ characters' });
  if (np !== u.phone && await db.get('SELECT 1 FROM users WHERE phone=? AND id<>?', np, u.id)) return res.status(409).json({ error: 'phone already registered' });
  await db.run('UPDATE users SET phone=?,password_hash=? WHERE id=?', np, password ? bcrypt.hashSync(password, 10) : u.password_hash, u.id);
  res.json({ ok: true });
});

// ---- alerts sent by admins ----
app.get('/api/alerts', auth, async (req, res) => res.json(await db.all("SELECT a.id,a.title,a.body,a.severity,a.category,a.created_at,COALESCE(u.name,'') AS author,(r.user_id IS NOT NULL)::int AS is_read FROM alerts a LEFT JOIN users u ON u.id=a.author_id LEFT JOIN alert_reads r ON r.alert_id=a.id AND r.user_id=? WHERE a.audience IN ('all',?) ORDER BY a.id DESC LIMIT 100", req.user.id, req.user.role)));
app.post('/api/alerts/:id/read', auth, async (req, res) => { await db.run('INSERT INTO alert_reads(alert_id,user_id) VALUES(?,?) ON CONFLICT DO NOTHING', req.params.id, req.user.id); res.json({ ok: true }); });

// ---- planner: no past times, done tasks locked, daily tasks edited for one day or all upcoming ----
async function addTasks(c, planId, uid, t) {
  const subs = JSON.stringify(Array.isArray(t.subs) ? t.subs.filter(s => s && s.t).map(s => ({ t: String(s.t).slice(0, 120), done: false })) : []);
  const sid = Math.random().toString(36).slice(2), n = t.repeat === 'daily' ? Math.min(+t.days || 30, 90) : 1, base = Date.parse(t.due_at);
  const ph = [], vals = [];
  for (let i = 0; i < n; i++) { ph.push('(?,?,?,?,?,?,?,?)'); vals.push(planId, uid, sid, t.title, t.notes || '', new Date(base + i * 864e5).toISOString(), n > 1 || t.repeat === 'daily' ? 'daily' : 'none', subs); }
  await c.run('INSERT INTO tasks(plan_id,user_id,series_id,title,notes,due_at,repeat,subs) VALUES ' + ph.join(','), ...vals);
}
app.post('/api/plans', auth, async (req, res) => {
  const { title, created_by, tasks } = req.body || {};
  if (!title || !Array.isArray(tasks) || !tasks.length) return res.status(400).json({ error: 'title and tasks required' });
  if (tasks.some(t => !t.title || !t.due_at || !future(t.due_at))) return res.status(400).json({ error: 'every task needs a title and a future date and time' });
  const id = await db.tx(async c => {
    const p = await c.run('INSERT INTO plans(user_id,title,created_by) VALUES(?,?,?) RETURNING id', req.user.id, title, created_by === 'ai' ? 'ai' : 'user');
    for (const t of tasks) await addTasks(c, p.id, req.user.id, t);
    return p.id;
  });
  res.status(201).json({ id });
});
app.get('/api/plans', auth, async (req, res) => {
  const rows = await db.all('SELECT p.id,p.title,p.created_by,MIN(t.due_at) AS first_due,COUNT(t.id)::int AS n,COALESCE(SUM(t.done),0)::int AS d FROM plans p LEFT JOIN tasks t ON t.plan_id=p.id WHERE p.user_id=? GROUP BY p.id ORDER BY first_due NULLS FIRST', req.user.id);
  const g = {};
  rows.forEach(r => { const m = (r.first_due || '').slice(0, 7) || 'none'; (g[m] = g[m] || []).push({ id: r.id, title: r.title, created_by: r.created_by, date: (r.first_due || '').slice(0, 10), n: r.n, d: r.d }); });
  res.json({ assigned: await db.all("SELECT id,title,status FROM assigned_tasks WHERE user_id=? AND status NOT IN ('approved','withdrawn') AND COALESCE(user_hidden,0)=0 ORDER BY id DESC", req.user.id), months: Object.entries(g).map(([month, plans]) => ({ month, plans })) });
});
app.get('/api/plans/:id', auth, async (req, res) => {
  const p = await db.get('SELECT * FROM plans WHERE id=? AND user_id=?', req.params.id, req.user.id);
  if (!p) return res.sendStatus(404);
  res.json({ ...p, tasks: await db.all('SELECT * FROM tasks WHERE plan_id=? ORDER BY due_at', p.id) });
});
app.delete('/api/plans/:id', auth, async (req, res) => { await db.run('DELETE FROM plans WHERE id=? AND user_id=?', req.params.id, req.user.id); res.json({ ok: true }); });
app.post('/api/plans/:id/tasks', auth, async (req, res) => {
  const p = await db.get('SELECT id FROM plans WHERE id=? AND user_id=?', req.params.id, req.user.id); if (!p) return res.sendStatus(404);
  const t = req.body || {};
  if (!t.title || !t.due_at || !future(t.due_at)) return res.status(400).json({ error: 'a title and a future date and time are required' });
  await addTasks(db, p.id, req.user.id, t); res.status(201).json({ ok: true });
});
const own = (id, uid) => db.get('SELECT * FROM tasks WHERE id=? AND user_id=?', id, uid);
app.patch('/api/tasks/:id', auth, async (req, res) => {
  const t = await own(req.params.id, req.user.id); if (!t) return res.sendStatus(404);
  if (t.done) return res.status(403).json({ error: 'completed tasks cannot be edited' });
  const { title, notes, due_at, scope, subs } = req.body || {};
  if (due_at && !future(due_at)) return res.status(400).json({ error: 'date and time must be in the future' });
  const nt = title ?? t.title, nn = notes ?? t.notes, nd = due_at ?? t.due_at,
    up = (c, a, b, d, e, id) => c.run('UPDATE tasks SET title=?,notes=?,due_at=?,subs=COALESCE(?,subs) WHERE id=?', a, b, d, e, id),
    sj = Array.isArray(subs) ? JSON.stringify(subs.filter(s => s && s.t).map(s => ({ t: String(s.t).slice(0, 120), done: !!s.done }))) : null;
  if (scope === 'all' && t.repeat === 'daily') {
    const tod = nd.slice(11, 19), rows = await db.all('SELECT * FROM tasks WHERE series_id=? AND done=0 AND due_at>=?', t.series_id, t.due_at);
    await db.tx(async c => {
      for (const r of rows) {
        const v = r.id === t.id ? nd : r.due_at.slice(0, 10) + 'T' + tod + '.000Z';
        if (future(v)) await up(c, nt, nn, v, sj, r.id);
      }
    });
  } else await up(db, nt, nn, nd, sj, t.id);
  res.json({ ok: true });
});
app.post('/api/tasks/:id/done', auth, async (req, res) => {
  const t = await own(req.params.id, req.user.id); if (!t) return res.sendStatus(404);
  await db.run('UPDATE tasks SET done=? WHERE id=?', req.body && req.body.done === false ? 0 : 1, t.id); res.json({ ok: true });
});
app.delete('/api/tasks/:id', auth, async (req, res) => {
  const t = await own(req.params.id, req.user.id); if (!t) return res.sendStatus(404);
  if (req.query.scope === 'all' && t.series_id) await db.run('DELETE FROM tasks WHERE series_id=? AND done=0 AND due_at>=?', t.series_id, t.due_at);
  else await db.run('DELETE FROM tasks WHERE id=?', t.id);
  res.json({ ok: true });
});
app.get('/api/tasks', auth, async (req, res) => {
  const { from = '0000', to = '9999' } = req.query;
  res.json(await db.all('SELECT t.*,p.title AS plan FROM tasks t JOIN plans p ON p.id=t.plan_id WHERE t.user_id=? AND t.due_at>=? AND t.due_at<=? ORDER BY t.due_at', req.user.id, String(from), String(to)));
});

// ---- tasks assigned by an admin ----
app.get('/api/my/tasks', auth, async (req, res) => res.json(await db.all('SELECT a.id,a.title,a.details,a.status,a.note,a.created_at,a.withdrawal_reason,r.lat AS issue_lat,r.lng AS issue_lng FROM assigned_tasks a LEFT JOIN reports r ON r.id=a.report_id WHERE a.user_id=? AND COALESCE(a.user_hidden,0)=0 ORDER BY a.id DESC LIMIT 100', req.user.id)));
app.post('/api/my/tasks/:id/status', auth, async (req, res) => {
  const t = await db.get('SELECT * FROM assigned_tasks WHERE id=? AND user_id=?', req.params.id, req.user.id); if (!t) return res.sendStatus(404);
  const b = req.body || {};
  if (b.status === 'withdrawn') {
    const reason = String(b.reason || '').trim().slice(0, 300);
    if (!['assigned', 'accepted', 'rejected'].includes(t.status)) return res.status(400).json({ error: 'that step is not allowed now' });
    if (!reason) return res.status(400).json({ error: 'please give a reason' });
    await db.run(`UPDATE assigned_tasks SET status='withdrawn',withdrawal_reason=?,updated_at=${db.NOW} WHERE id=?`, reason, t.id); return res.json({ ok: true });
  }
  const next = { assigned: 'accepted', accepted: 'submitted', rejected: 'accepted' }[t.status];
  if (!next || b.status !== next) return res.status(400).json({ error: 'that step is not allowed now' });
  await db.run(`UPDATE assigned_tasks SET status=?,updated_at=${db.NOW} WHERE id=?`, next, t.id); res.json({ ok: true });
});
app.delete('/api/my/tasks/:id', auth, async (req, res) => { await db.run('UPDATE assigned_tasks SET user_hidden=1 WHERE id=? AND user_id=?', req.params.id, req.user.id); res.json({ ok: true }); });

// ---- climate problem reports: the location sent is where the problem was found (a fresh GPS reading), not the saved home location ----
const RTYPES = ['forest_clearing', 'fire', 'charcoal', 'erosion', 'water_source', 'wetland', 'overgrazing', 'pollution', 'other'];
app.post('/api/reports', auth, need('farmer', 'pastoralist'), rateLimit({ windowMs: 60 * 1000, max: 10 }), async (req, res) => {
  const b = req.body || {}, lat = +b.lat, lng = +b.lng;
  if (!RTYPES.includes(b.type)) return res.status(400).json({ error: 'unknown problem type' });
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || b.lat == null || b.lng == null) return res.status(400).json({ error: 'a location is required' });
  const photo = typeof b.photo === 'string' && b.photo.startsWith('data:image/jpeg') && b.photo.length < 500000 ? b.photo : null;
  const r = await db.run('INSERT INTO reports(user_id,type,summary,lat,lng,acc,photo,source) VALUES(?,?,?,?,?,?,?,?) RETURNING id', req.user.id, b.type, String(b.summary || '').slice(0, 300), lat, lng, +b.acc || null, photo, b.camera_capture === true ? 'camera' : 'ai');
  res.status(201).json({ id: r.id });
});

// ---- Agri AI ----
const cleanWeather = w => (w && typeof w === 'object' ? { temperature: num(w.temperature), feels: num(w.feels), humidity: num(w.humidity), wind: num(w.wind), rain: num(w.rain), clouds: num(w.clouds), code: num(w.code), rainChance: num(w.rainChance), soilMoisture: num(w.soilMoisture), updatedAt: String(w.updatedAt || '').slice(0, 30) } : null);
// the real planner, assigned tasks and alerts, so the AI can review and advise from facts
async function plannerContext(uid, off, role, ref) {
  const loc = iso => new Date(Date.parse(iso) - off * 60000).toISOString().slice(0, 16).replace('T', ' ');
  const since = new Date(Date.now() - 2 * 864e5).toISOString();
  const tasks = await db.all('SELECT t.id,t.plan_id,p.title AS plan,t.title,t.due_at,t.done FROM tasks t JOIN plans p ON p.id=t.plan_id WHERE t.user_id=? AND (t.done=0 OR t.due_at>=?) ORDER BY t.due_at LIMIT 90', uid, since);
  const plans = await db.all('SELECT id,title FROM plans WHERE user_id=? ORDER BY id DESC LIMIT 30', uid);
  const asg = await db.all("SELECT title,status FROM assigned_tasks WHERE user_id=? AND status NOT IN ('approved','withdrawn') AND COALESCE(user_hidden,0)=0 ORDER BY id DESC LIMIT 8", uid);
  const al = await db.all("SELECT title,body,severity FROM alerts WHERE audience IN ('all',?) ORDER BY id DESC LIMIT 5", role);
  const now = Date.now(), lines = ['Now (user local time): ' + loc(new Date(now).toISOString())];
  lines.push('Plans: ' + (plans.length ? plans.map(p => '#' + p.id + ' ' + p.title).join('; ') : 'none'));
  lines.push('Tasks (id, plan, title, due in local time, state):');
  tasks.forEach(t => lines.push('- #' + t.id + ' [plan #' + t.plan_id + ' ' + t.plan + '] ' + t.title + ' | ' + loc(t.due_at) + ' | ' + (t.done ? 'done' : Date.parse(t.due_at) < now ? 'OVERDUE' : 'upcoming')));
  if (!tasks.length) lines.push('- none');
  if (asg.length) { lines.push('Tasks assigned by the agriculture office:'); asg.forEach(a => lines.push('- ' + a.title + ' (' + a.status + ')')); }
  if (al.length) { lines.push('Recent alerts from the agriculture office:'); al.forEach(a => lines.push('- [' + a.severity + '] ' + a.title + ': ' + String(a.body).slice(0, 160))); }
  // the plan or task the user opened with the Agri AI button: the app only sent its title, the details come from here
  if (ref && Number.isInteger(ref.id)) {
    let plan = null, focus = [];
    if (ref.t === 'task') { const t = await db.get('SELECT t.id,t.plan_id,t.title,t.due_at,t.done,p.title AS plan FROM tasks t JOIN plans p ON p.id=t.plan_id WHERE t.id=? AND t.user_id=?', ref.id, uid); if (t) { plan = { id: t.plan_id, title: t.plan }; focus = [t]; } }
    else { plan = await db.get('SELECT id,title FROM plans WHERE id=? AND user_id=?', ref.id, uid); if (plan) focus = await db.all('SELECT t.id,t.plan_id,p.title AS plan,t.title,t.due_at,t.done FROM tasks t JOIN plans p ON p.id=t.plan_id WHERE t.plan_id=? AND t.user_id=? ORDER BY t.due_at LIMIT 60', plan.id, uid); }
    if (plan) {
      const known = new Set(tasks.map(t => t.id)); focus.forEach(t => { if (!known.has(t.id)) { tasks.push(t); known.add(t.id); } });
      if (!plans.some(p => p.id === plan.id)) plans.push({ id: plan.id, title: plan.title });
      lines.unshift('FOCUS: the user opened ' + (ref.t === 'task' ? 'task #' + ref.id : 'plan #' + plan.id + ' "' + plan.title + '"') + ' in the Planner and tapped Agri AI. Task ids in this focus: ' + focus.map(t => '#' + t.id).join(', ') + '. Review this item first.');
    }
  }
  return { text: lines.join('\n'), tasks: tasks.map(t => ({ id: t.id, plan_id: t.plan_id, plan: t.plan, title: t.title, due_at: t.due_at, done: !!t.done })), plans };
}
app.post('/api/ai/ask', auth, aiLimit, async (req, res) => {
  const b = req.body || {}, u = await db.get('SELECT language,role,profile FROM users WHERE id=?', req.user.id); if (!u) return res.sendStatus(404);
  const hist = Array.isArray(b.history) ? b.history.slice(-8).filter(h => h && h.x) : [];
  const docs = Array.isArray(b.docs) ? b.docs.slice(0, 2).filter(d => d && d.mime === 'application/pdf' && typeof d.data === 'string' && d.data.length < 7e6) : [];
  const l = b.location || {}, lat = num(l.lat), lng = num(l.lng), off = num(b.tzOffsetMin) || 0;
  const location = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng, accuracyM: num(l.accuracyM) ?? undefined, weather: cleanWeather(l.weather) } : null;
  const rf = b.ref && typeof b.ref === 'object' ? { t: b.ref.t === 'task' ? 'task' : 'plan', id: Number.parseInt(b.ref.id, 10) } : null;
  const ctx = await plannerContext(req.user.id, off, u.role, rf);
  res.json(await ai.ask(String(b.prompt || '').slice(0, 8000), b.language || u.language, off, u.role, itemsOf(u.profile), await gcfg(), hist, docs, location, String(b.memory || '').slice(0, 6000), ctx, rf));
});
// memory: the AI picks lasting facts from a message and files them into groups (the phone stores them)
app.post('/api/ai/memory', auth, aiLimit, async (req, res) => {
  const b = req.body || {};
  const titles = Array.isArray(b.titles) ? b.titles.slice(0, 60).map(t => ({ id: String((t && t.id) || '').slice(0, 20), title: String((t && t.title) || '').slice(0, 60) })) : [];
  res.json({ facts: await ai.extractFacts(String(b.prompt || ''), b.language, titles, await gcfg()) });
});
// memory: tidy one big group (merge duplicates, split into clear groups)
app.post('/api/ai/memory/organize', auth, aiLimit, async (req, res) => {
  const b = req.body || {};
  const items = Array.isArray(b.items) ? b.items.slice(0, 120).map(x => ({ text: String((x && x.text) || '').slice(0, 400) })) : [];
  res.json({ groups: await ai.organizeMemory(String(b.title || ''), items, b.language, await gcfg()) });
});
// Swahili voice from the server is not set up yet; the app falls back to the phone's own voice
// ---- voice: Microsoft Azure neural voices (Swahili and English) ----
const xmlEsc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const voiceReady = () => !!(process.env.AZURE_SPEECH_KEY && process.env.AZURE_SPEECH_REGION);
async function synthesize(text, lang) {
  const sw = lang === 'sw';
  const voice = sw ? (process.env.AZURE_VOICE_SW || 'sw-TZ-RehemaNeural') : (process.env.AZURE_VOICE_EN || 'en-TZ-ImaniNeural');
  const xmlLang = voice.split('-').slice(0, 2).join('-');
  const ssml = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="' + xmlLang + '"><voice name="' + voice + '">' + xmlEsc(text) + '</voice></speak>';
  const r = await fetch('https://' + process.env.AZURE_SPEECH_REGION + '.tts.speech.microsoft.com/cognitiveservices/v1', {
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': process.env.AZURE_SPEECH_KEY, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'AgriGuide' },
    body: ssml
  });
  if (!r.ok) { const body = (await r.text().catch(() => '')).slice(0, 200); console.error('Azure speech error ' + r.status + ' (' + voice + '): ' + body); throw new Error('voice service answered ' + r.status); }
  return Buffer.from(await r.arrayBuffer());
}
app.post('/api/ai/voice', auth, aiLimit, async (req, res) => {
  if (!voiceReady()) return res.status(501).json({ error: 'not available' });
  const text = String((req.body || {}).text || '').replace(/[*#_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 2500);
  if (!text) return res.status(400).json({ error: 'nothing to say' });
  try { res.set('Content-Type', 'audio/mpeg').set('Cache-Control', 'no-store').send(await synthesize(text, (req.body || {}).lang === 'sw' ? 'sw' : 'en')); }
  catch (e) { res.status(502).json({ error: 'voice failed' }); }
});
app.post('/api/ai/photo-scan', auth, aiLimit, async (req, res) => {
  const u = await db.get('SELECT language,role FROM users WHERE id=?', req.user.id); if (!u) return res.sendStatus(404);
  try { res.json(await ai.analysePhoto((req.body || {}).image_base64, u.language, u.role, await gcfg())); } catch (e) { res.status(502).json({ error: e.message }); }
});

// ---- admin and officer pages (open http://localhost:PORT/admin or /officer) ----
app.get(['/admin', '/officer'], (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'staff.html')));
app.get('/api/staff/reports', auth, staff, async (req, res) => {
  const st = ['new', 'verified', 'rejected'].includes(req.query.status) ? req.query.status : '';
  const rows = await db.all("SELECT r.id,r.type,r.summary,r.lat,r.lng,r.acc,r.status,r.note,r.source,r.created_at,r.user_id,u.phone,u.name,u.role AS urole,u.profile, (r.photo IS NOT NULL) AS has_photo FROM reports r LEFT JOIN users u ON u.id=r.user_id WHERE (?::text='' OR r.status=?) ORDER BY r.id DESC LIMIT 200", st, st);
  res.json(rows.map(r => {
    const o = { id: r.id, type: r.type, summary: r.summary, lat: r.lat, lng: r.lng, acc: r.acc, status: r.status, note: r.note, source: r.source, created_at: r.created_at, has_photo: !!r.has_photo, role: r.urole, records: itemsOf(r.profile) };
    if (req.user.role === 'admin') { o.reporter = r.name || ''; o.phone = r.phone || ''; o.user_id = r.user_id; } // officers never see who reported
    return o;
  }));
});
app.get('/api/staff/reports/:id', auth, staff, async (req, res) => { const r = await db.get('SELECT photo FROM reports WHERE id=?', req.params.id); if (!r) return res.sendStatus(404); res.json({ photo: r.photo }); });
app.post('/api/staff/reports/:id/review', auth, staff, async (req, res) => {
  const b = req.body || {}; if (!['verified', 'rejected'].includes(b.status)) return res.status(400).json({ error: 'status must be verified or rejected' });
  await db.run('UPDATE reports SET status=?,note=?,reviewer_id=? WHERE id=?', b.status, String(b.note || '').slice(0, 300), req.user.id, req.params.id); res.json({ ok: true });
});
app.get('/api/staff/users', auth, adminOnly, async (req, res) => res.json(await db.all('SELECT id,phone,name,role,created_at FROM users ORDER BY id DESC LIMIT 500')));
app.post('/api/staff/officers', auth, adminOnly, async (req, res) => {
  const { phone, password, name } = req.body || {};
  if (!/^\+?\d{9,15}$/.test(phone || '')) return res.status(400).json({ error: 'valid phone number required' });
  if (!password || password.length < 6) return res.status(400).json({ error: 'password needs 6+ characters' });
  if (await db.get('SELECT 1 FROM users WHERE phone=?', phone)) return res.status(409).json({ error: 'phone already registered' });
  await db.run('INSERT INTO users(phone,name,role,password_hash) VALUES(?,?,?,?)', phone, String(name || '').slice(0, 80), 'officer', bcrypt.hashSync(password, 10)); res.status(201).json({ ok: true });
});
app.post('/api/staff/assign', auth, adminOnly, async (req, res) => {
  const b = req.body || {}; if (!b.title) return res.status(400).json({ error: 'a title is required' });
  let uid; if (b.report_id) { const r = await db.get('SELECT user_id FROM reports WHERE id=?', b.report_id); uid = r && r.user_id; }
  else { const u = await db.get("SELECT id FROM users WHERE phone=? AND role IN ('farmer','pastoralist')", b.phone || ''); uid = u && u.id; }
  if (!uid) return res.status(404).json({ error: 'user not found' });
  await db.run('INSERT INTO assigned_tasks(user_id,title,details,report_id) VALUES(?,?,?,?)', uid, String(b.title).slice(0, 120), String(b.details || '').slice(0, 1000), b.report_id || null); res.status(201).json({ ok: true });
});
app.get('/api/staff/tasks', auth, adminOnly, async (req, res) => res.json(await db.all('SELECT a.id,a.title,a.details,a.status,a.note,a.withdrawal_reason,a.updated_at,u.phone,u.name FROM assigned_tasks a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 300')));
app.post('/api/staff/tasks/:id/review', auth, adminOnly, async (req, res) => {
  const t = await db.get('SELECT * FROM assigned_tasks WHERE id=?', req.params.id); if (!t || t.status !== 'submitted') return res.status(400).json({ error: 'only submitted tasks can be reviewed' });
  await db.run(`UPDATE assigned_tasks SET status=?,note=?,updated_at=${db.NOW} WHERE id=?`, (req.body || {}).approve ? 'approved' : 'rejected', String((req.body || {}).note || '').slice(0, 300), t.id); res.json({ ok: true });
});
// Gemini key and model are kept on the server and never sent to users
app.get('/api/staff/ai', auth, adminOnly, async (req, res) => { const c = await gcfg(); res.json({ has_key: !!c.key, hint: c.key ? '••••' + c.key.slice(-4) : '', model: c.model, from: process.env.GEMINI_API_KEY ? 'server settings (Render)' : ((await db.setting('gemini_key')) ? 'saved here' : '') }); });
app.put('/api/staff/ai', auth, adminOnly, async (req, res) => {
  const b = req.body || {};
  if (b.clear) await db.setSetting('gemini_key', ''); else if (typeof b.key === 'string' && b.key.trim()) await db.setSetting('gemini_key', b.key.trim());
  if (typeof b.model === 'string' && b.model.trim()) await db.setSetting('gemini_model', b.model.trim().slice(0, 60));
  res.json({ ok: true });
});
app.post('/api/staff/ai/test', auth, adminOnly, async (req, res) => { try { res.json({ ok: true, reply: await ai.test(await gcfg()) }); } catch (e) { res.status(502).json({ error: e.message }); } });

// ---- admin: send alerts to farmers and pastoralists ----
app.get('/api/staff/alerts', auth, adminOnly, async (req, res) => res.json(await db.all('SELECT a.id,a.title,a.body,a.severity,a.category,a.audience,a.created_at,(SELECT COUNT(*)::int FROM alert_reads r WHERE r.alert_id=a.id) AS reads FROM alerts a ORDER BY a.id DESC LIMIT 200')));
app.post('/api/staff/alerts', auth, adminOnly, async (req, res) => {
  const b = req.body || {}, title = String(b.title || '').trim().slice(0, 120), body = String(b.body || '').trim().slice(0, 1500);
  if (!title || !body) return res.status(400).json({ error: 'a title and a message are required' });
  const sev = ['info', 'warning', 'urgent'].includes(b.severity) ? b.severity : 'info';
  const cat = ['general', 'weather', 'crop', 'livestock', 'water', 'pests'].includes(b.category) ? b.category : 'general';
  const aud = ['all', 'farmer', 'pastoralist'].includes(b.audience) ? b.audience : 'all';
  const r = await db.run('INSERT INTO alerts(title,body,severity,category,audience,author_id) VALUES(?,?,?,?,?,?) RETURNING id', title, body, sev, cat, aud, req.user.id);
  res.status(201).json({ id: r.id });
});
app.delete('/api/staff/alerts/:id', auth, adminOnly, async (req, res) => { await db.run('DELETE FROM alert_reads WHERE alert_id=?', req.params.id); await db.run('DELETE FROM alerts WHERE id=?', req.params.id); res.json({ ok: true }); });

// ---- admin: numbers for the overview page ----
app.get('/api/staff/analytics', auth, adminOnly, async (req, res) => {
  const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10) + ' 00:00:00';
  const by = rows => Object.fromEntries(rows.map(r => [r.k, r.n]));
  const [roles, repStatus, repType, taskStatus, plans, tasks, newUsers, usersDay, repDay] = await Promise.all([
    db.all('SELECT role AS k, COUNT(*)::int AS n FROM users GROUP BY role'),
    db.all('SELECT status AS k, COUNT(*)::int AS n FROM reports GROUP BY status'),
    db.all('SELECT type AS k, COUNT(*)::int AS n FROM reports GROUP BY type ORDER BY n DESC'),
    db.all('SELECT status AS k, COUNT(*)::int AS n FROM assigned_tasks GROUP BY status'),
    db.get('SELECT COUNT(*)::int AS n FROM plans'),
    db.get('SELECT COUNT(*)::int AS total, COALESCE(SUM(done),0)::int AS done FROM tasks'),
    db.get('SELECT COUNT(*)::int AS n FROM users WHERE created_at>=?', day(7)),
    db.all('SELECT substr(created_at,1,10) AS k, COUNT(*)::int AS n FROM users WHERE created_at>=? GROUP BY 1 ORDER BY 1', day(13)),
    db.all('SELECT substr(created_at,1,10) AS k, COUNT(*)::int AS n FROM reports WHERE created_at>=? GROUP BY 1 ORDER BY 1', day(13)),
  ]);
  res.json({ users: by(roles), newUsers7: newUsers.n, reports: by(repStatus), reportTypes: repType, assigned: by(taskStatus), plans: plans.n, tasks, usersPerDay: usersDay, reportsPerDay: repDay });
});
app.get('/api/staff/health', auth, adminOnly, async (req, res) => {
  const t0 = Date.now(); let dbOk = false; try { await db.get('SELECT 1 AS ok'); dbOk = true; } catch (e) { /* reported below */ }
  const c = await gcfg();
  res.json({ time: new Date().toISOString(), uptimeSec: Math.round(process.uptime()), node: process.version, database: { ok: dbOk, ms: Date.now() - t0 }, ai: { configured: !!c.key, model: c.model, source: process.env.GEMINI_API_KEY ? 'server settings' : (c.key ? 'saved in admin' : '') }, voice: { configured: voiceReady(), region: voiceReady() ? process.env.AZURE_SPEECH_REGION : '', swahili: process.env.AZURE_VOICE_SW || 'sw-TZ-RehemaNeural', english: process.env.AZURE_VOICE_EN || 'en-TZ-ImaniNeural' } });
});
app.post('/api/staff/voice/test', auth, adminOnly, async (req, res) => {
  if (!voiceReady()) return res.status(501).json({ error: 'AZURE_SPEECH_KEY and AZURE_SPEECH_REGION are not set on the server yet.' });
  const lang = (req.body || {}).lang === 'sw' ? 'sw' : 'en';
  try { const mp3 = await synthesize(lang === 'sw' ? 'Habari, mimi ni Agri AI. Sauti inafanya kazi.' : 'Hello, this is Agri AI. The voice is working.', lang); res.json({ ok: true, bytes: mp3.length, audio: mp3.toString('base64') }); }
  catch (e) { res.status(502).json({ error: e.message }); }
});

// any error thrown inside a route ends up here instead of crashing the server
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  if (err.code === '23505') return res.status(409).json({ error: 'already exists' });
  if (err.code === '22P02') return res.status(400).json({ error: 'invalid input' });
  res.status(500).json({ error: 'server error' });
});

(async () => {
  await db.init();
  // The admin phone and password set in the server settings (ADMIN_PHONE / ADMIN_PASSWORD) are the source of truth:
  // the account is created, or its password and role are repaired, every time the server starts.
  if (process.env.ADMIN_PHONE && process.env.ADMIN_PASSWORD) {
    const ph = String(process.env.ADMIN_PHONE).replace(/[\s-]/g, ''), hash = bcrypt.hashSync(process.env.ADMIN_PASSWORD, 10);
    const ex = await db.get('SELECT id FROM users WHERE phone IN (?,?,?) ORDER BY id LIMIT 1', ph, ph.replace(/^\+/, ''), '+' + ph.replace(/^\+/, ''));
    if (ex) await db.run("UPDATE users SET role='admin',password_hash=?,name=CASE WHEN COALESCE(name,'')='' THEN ? ELSE name END WHERE id=?", hash, process.env.ADMIN_NAME || 'Admin', ex.id);
    else await db.run('INSERT INTO users(phone,name,role,password_hash) VALUES(?,?,?,?)', ph, process.env.ADMIN_NAME || 'Admin', 'admin', hash);
  }
  const port = process.env.PORT || 3000;
  app.listen(port, '0.0.0.0', () => console.log('AgriGuide server running on port ' + port + '  (staff pages: /admin and /officer)'));
})().catch(e => { console.error('Startup failed:', e.message); process.exit(1); });
