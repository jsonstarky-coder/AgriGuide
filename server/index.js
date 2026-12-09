require('dotenv').config();
const express = require('express'), helmet = require('helmet'), cors = require('cors'), rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), path = require('path'), { spawn } = require('node:child_process');
const db = require('./db'), ai = require('./ai');
const SECRET = process.env.JWT_SECRET && process.env.JWT_SECRET.trim()
  ? process.env.JWT_SECRET.trim()
  : 'dev-secret-change-before-deployment';
const app = express();
app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null, defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'", 'https://api.open-meteo.com'], mediaSrc: ["'self'", 'blob:'] } } }), cors(), express.json({ limit: '8mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/health', (_req,res) => res.status(200).json({ ok: true }));
const sign = u => jwt.sign({ id: u.id, role: u.role }, SECRET, { expiresIn: '30d' });
const auth = (req, res, next) => { try { req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET); next(); } catch { res.status(401).json({ error: 'login required' }); } };
const need = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'not allowed for your role' }));
const staff = need('admin', 'officer'), adminOnly = need('admin');
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });
const aiLimit = rateLimit({ windowMs: 60 * 1000, max: 20 });
const future = s => Date.parse(s) > Date.now();
const gcfg = () => ({ key: process.env.GEMINI_API_KEY || '', model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite' });
const itemsOf = profile => { try { return (JSON.parse(profile || '{}').items || []).filter(i => i && i.name).slice(0, 30).map(i => ({ name: String(i.name).slice(0, 40), qty: +i.qty || 0, unit: i.unit })); } catch { return []; } };

if (process.env.ADMIN_PHONE && process.env.ADMIN_PASSWORD) { // the admin in .env is always created or repaired when the server starts
  const ph = process.env.ADMIN_PHONE.replace(/[\s-]/g, ''), h = bcrypt.hashSync(process.env.ADMIN_PASSWORD, 10);
  const ex = db.prepare("SELECT id FROM users WHERE REPLACE(REPLACE(phone,' ',''),'-','')=?").get(ph);
  if (ex) db.prepare("UPDATE users SET role='admin',name=COALESCE(NULLIF(name,''),NULLIF(?,''),'Admin') WHERE id=?").run(process.env.ADMIN_NAME||'', ex.id);
  else db.prepare('INSERT INTO users(phone,name,role,password_hash) VALUES(?,?,?,?)').run(ph, process.env.ADMIN_NAME||'Admin', 'admin', h);
  console.log('Admin account ready. Phone: ' + ph);
} else console.log('No ADMIN_PHONE / ADMIN_PASSWORD found in .env, so no admin is created. Accounts already in the database still work.');

// ---- auth: phone + password, role chosen at sign-up, location optional ----
app.post('/api/auth/register', authLimit, (req, res) => {
  const { phone, email, password, name, role, language } = req.body || {};
  if (!/^\+?\d{9,15}$/.test(phone || '')) return res.status(400).json({ error: 'valid phone number required' });
  if (!password || password.length < 6) return res.status(400).json({ error: 'password needs 6+ characters' });
  if (!['farmer', 'pastoralist'].includes(role)) return res.status(400).json({ error: 'role must be farmer or pastoralist' });
  if (db.prepare('SELECT 1 FROM users WHERE phone=?').get(phone)) return res.status(409).json({ error: 'phone already registered' });
  const location = req.body.location || null;
  if (location && (!Number.isFinite(Number(location.lat)) || Number(location.lat) < -90 || Number(location.lat) > 90 || !Number.isFinite(Number(location.lng)) || Number(location.lng) < -180 || Number(location.lng) > 180 || (location.accuracy != null && (!Number.isFinite(Number(location.accuracy)) || Number(location.accuracy) < 0)))) return res.status(400).json({ error: 'location coordinates are invalid' });
  const r = db.prepare('INSERT INTO users(phone,email,name,role,language,password_hash,lat,lng,location_accuracy,location_updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(phone, email || null, name || '', role, language === 'en' ? 'en' : 'sw', bcrypt.hashSync(password, 10), location ? Number(location.lat) : null, location ? Number(location.lng) : null, location && location.accuracy != null ? Number(location.accuracy) : null, location ? new Date().toISOString() : null);
  res.status(201).json({ token: sign({ id: Number(r.lastInsertRowid), role }), role });
});
app.post('/api/auth/login', authLimit, (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE REPLACE(REPLACE(phone,' ',''),'-','')=?").get(String((req.body || {}).phone || '').replace(/[\s-]/g, ''));
  if (!u || !bcrypt.compareSync((req.body || {}).password || '', u.password_hash)) return res.status(401).json({ error: 'wrong phone or password' });
  res.json({ token: sign(u), role: u.role });
});
app.get('/api/me', auth, (req, res) => res.json(db.prepare('SELECT id,phone,email,name,role,language,profile,created_at FROM users WHERE id=?').get(req.user.id)));
app.get('/api/me/location', auth, (req, res) => res.json(db.prepare('SELECT lat,lng,location_accuracy accuracy,location_updated_at updated_at FROM users WHERE id=?').get(req.user.id)));
app.put('/api/me/location', auth, (req, res) => {
  const b=req.body||{},lat=Number(b.lat),lng=Number(b.lng),accuracy=Number(b.accuracy);
  if(b.lat==null||b.lng==null||!Number.isFinite(lat)||Math.abs(lat)>90||!Number.isFinite(lng)||Math.abs(lng)>180)return res.status(400).json({error:'valid coordinates are required'});
  db.prepare('UPDATE users SET lat=?,lng=?,location_accuracy=?,location_updated_at=CURRENT_TIMESTAMP WHERE id=?').run(lat,lng,Number.isFinite(accuracy)&&accuracy>=0?accuracy:null,req.user.id);
  res.json(db.prepare('SELECT lat,lng,location_accuracy accuracy,location_updated_at updated_at FROM users WHERE id=?').get(req.user.id));
});
app.delete('/api/me/location', auth, (req, res) => {db.prepare('UPDATE users SET lat=NULL,lng=NULL,location_accuracy=NULL,location_updated_at=NULL WHERE id=?').run(req.user.id);res.json({ok:true})});
app.put('/api/me/account', auth, (req, res) => {
  const b=req.body||{}, u=db.prepare('SELECT id,phone,password_hash,name FROM users WHERE id=?').get(req.user.id);
  if(!u)return res.sendStatus(404);
  if(!bcrypt.compareSync(String(b.currentPassword||''),u.password_hash))return res.status(401).json({error:'Current password is incorrect.'});
  const phone=String(b.phone||'').replace(/[\s-]/g,'');
  if(!/^\+?\d{9,15}$/.test(phone))return res.status(400).json({error:'Enter a valid phone number.'});
  if(b.password&&String(b.password).length<6)return res.status(400).json({error:'New password must have at least 6 characters.'});
  const name=b.name===undefined?u.name:String(b.name).trim().slice(0,80);
  if(b.name!==undefined&&!name)return res.status(400).json({error:'Enter your name.'});
  const duplicate=db.prepare("SELECT id FROM users WHERE REPLACE(REPLACE(phone,' ',''),'-','')=? AND id<>?").get(phone,u.id);
  if(duplicate)return res.status(409).json({error:'That phone number is already in use.'});
  db.prepare('UPDATE users SET phone=?,name=?,password_hash=? WHERE id=?').run(phone,name,b.password?bcrypt.hashSync(String(b.password),10):u.password_hash,u.id);
  res.json({ok:true});
});
app.patch('/api/me', auth, (req, res) => {
  const { language, name, email, profile } = req.body || {};
  db.prepare('UPDATE users SET language=COALESCE(?,language),name=COALESCE(?,name),email=COALESCE(?,email),profile=COALESCE(?,profile) WHERE id=?').run(language ?? null, name ?? null, email ?? null, profile ? JSON.stringify(profile) : null, req.user.id);
  res.json({ ok: true });
});
app.delete('/api/me', auth, (req, res) => {
  db.prepare('DELETE FROM plans WHERE user_id=?').run(req.user.id); db.prepare('DELETE FROM tasks WHERE user_id=?').run(req.user.id);
  db.prepare('DELETE FROM assigned_tasks WHERE user_id=?').run(req.user.id); db.prepare('DELETE FROM users WHERE id=?').run(req.user.id);
  res.json({ ok: true });
});

// ---- planner: no past times, done tasks locked, daily tasks edited for one day or all upcoming ----
function addTasks(planId, uid, t) {
  const ins = db.prepare('INSERT INTO tasks(plan_id,user_id,series_id,title,notes,due_at,repeat,subs) VALUES(?,?,?,?,?,?,?,?)');
  const subs = JSON.stringify(Array.isArray(t.subs) ? t.subs.filter(s => s && s.t).map(s => ({ t: String(s.t).slice(0, 120), done: false })) : []);
  const sid = Math.random().toString(36).slice(2), n = t.repeat === 'daily' ? Math.min(+t.days || 30, 90) : 1;
  for (let i = 0; i < n; i++) ins.run(planId, uid, sid, t.title, t.notes || '', new Date(Date.parse(t.due_at) + i * 864e5).toISOString(), n > 1 || t.repeat === 'daily' ? 'daily' : 'none', subs);
}
app.post('/api/plans', auth, (req, res) => {
  const { title, created_by, tasks } = req.body || {};
  if (!title || !Array.isArray(tasks) || !tasks.length) return res.status(400).json({ error: 'title and tasks required' });
  if (tasks.some(t => !t.title || !t.due_at || !future(t.due_at))) return res.status(400).json({ error: 'every task needs a title and a future date and time' });
  const id = db.transaction(() => {
    const p = db.prepare('INSERT INTO plans(user_id,title,created_by) VALUES(?,?,?)').run(req.user.id, title, created_by === 'ai' ? 'ai' : 'user');
    tasks.forEach(t => addTasks(p.lastInsertRowid, req.user.id, t));
    return Number(p.lastInsertRowid);
  })();
  res.status(201).json({ id });
});
app.get('/api/plans', auth, (req, res) => {
  const rows = db.prepare('SELECT p.id,p.title,p.created_by,MIN(t.due_at) first,COUNT(t.id) n,COALESCE(SUM(t.done),0) d FROM plans p LEFT JOIN tasks t ON t.plan_id=p.id WHERE p.user_id=? GROUP BY p.id ORDER BY first').all(req.user.id);
  const g = {};
  rows.forEach(r => { const m = (r.first || '').slice(0, 7) || 'none'; (g[m] = g[m] || []).push({ id: r.id, title: r.title, created_by: r.created_by, date: (r.first || '').slice(0, 10), n: r.n, d: r.d }); });
  res.json({ assigned: db.prepare("SELECT id,title,status FROM assigned_tasks WHERE user_id=? AND status<>'approved' AND COALESCE(user_hidden,0)=0 ORDER BY id DESC").all(req.user.id), months: Object.entries(g).map(([month, plans]) => ({ month, plans })) });
});
app.get('/api/plans/:id', auth, (req, res) => {
  const p = db.prepare('SELECT * FROM plans WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (!p) return res.sendStatus(404);
  res.json({ ...p, tasks: db.prepare('SELECT * FROM tasks WHERE plan_id=? ORDER BY due_at').all(p.id) });
});
app.delete('/api/plans/:id', auth, (req, res) => { db.prepare('DELETE FROM plans WHERE id=? AND user_id=?').run(req.params.id, req.user.id); res.json({ ok: true }); });
app.post('/api/plans/:id/tasks', auth, (req, res) => {
  const p = db.prepare('SELECT id FROM plans WHERE id=? AND user_id=?').get(req.params.id, req.user.id); if (!p) return res.sendStatus(404);
  const t = req.body || {};
  if (!t.title || !t.due_at || !future(t.due_at)) return res.status(400).json({ error: 'a title and a future date and time are required' });
  addTasks(p.id, req.user.id, t); res.status(201).json({ ok: true });
});
const own = (id, uid) => db.prepare('SELECT * FROM tasks WHERE id=? AND user_id=?').get(id, uid);
app.patch('/api/tasks/:id', auth, (req, res) => {
  const t = own(req.params.id, req.user.id); if (!t) return res.sendStatus(404);
  if (t.done) return res.status(403).json({ error: 'completed tasks cannot be edited' });
  const { title, notes, due_at, scope, subs } = req.body || {};
  if (due_at && !future(due_at)) return res.status(400).json({ error: 'date and time must be in the future' });
  const nt = title ?? t.title, nn = notes ?? t.notes, nd = due_at ?? t.due_at, up = db.prepare('UPDATE tasks SET title=?,notes=?,due_at=?,subs=COALESCE(?,subs) WHERE id=?'),
    sj = Array.isArray(subs) ? JSON.stringify(subs.filter(s => s && s.t).map(s => ({ t: String(s.t).slice(0, 120), done: !!s.done }))) : null;
  if (scope === 'all' && t.repeat === 'daily') {
    const tod = nd.slice(11, 19);
    db.prepare('SELECT * FROM tasks WHERE series_id=? AND done=0 AND due_at>=?').all(t.series_id, t.due_at).forEach(r => {
      const v = r.id === t.id ? nd : r.due_at.slice(0, 10) + 'T' + tod + '.000Z';
      if (future(v)) up.run(nt, nn, v, sj, r.id);
    });
  } else up.run(nt, nn, nd, sj, t.id);
  res.json({ ok: true });
});
app.post('/api/tasks/:id/done', auth, (req, res) => {
  const t = own(req.params.id, req.user.id); if (!t) return res.sendStatus(404);
  db.prepare('UPDATE tasks SET done=? WHERE id=?').run(req.body && req.body.done === false ? 0 : 1, t.id); res.json({ ok: true });
});
app.delete('/api/tasks/:id', auth, (req, res) => {
  const t = own(req.params.id, req.user.id); if (!t) return res.sendStatus(404);
  if (req.query.scope === 'all' && t.series_id) db.prepare('DELETE FROM tasks WHERE series_id=? AND done=0 AND due_at>=?').run(t.series_id, t.due_at);
  else db.prepare('DELETE FROM tasks WHERE id=?').run(t.id);
  res.json({ ok: true });
});
app.get('/api/tasks', auth, (req, res) => {
  const { from = '0000', to = '9999' } = req.query;
  res.json(db.prepare('SELECT t.*,p.title plan FROM tasks t JOIN plans p ON p.id=t.plan_id WHERE t.user_id=? AND t.due_at>=? AND t.due_at<=? ORDER BY t.due_at').all(req.user.id, from, to));
});

// ---- tasks assigned by an admin ----
app.get('/api/my/tasks', auth, (req, res) => res.json(db.prepare('SELECT a.id,a.title,a.details,a.status,a.note,a.withdrawal_reason,a.created_at,a.report_id,r.lat issue_lat,r.lng issue_lng,r.acc issue_accuracy,r.type issue_type FROM assigned_tasks a LEFT JOIN reports r ON r.id=a.report_id WHERE a.user_id=? AND COALESCE(a.user_hidden,0)=0 ORDER BY a.id DESC LIMIT 100').all(req.user.id)));
app.delete('/api/my/tasks/:id', auth, (req,res) => { const t=db.prepare('SELECT id FROM assigned_tasks WHERE id=? AND user_id=?').get(req.params.id,req.user.id); if(!t)return res.sendStatus(404); db.prepare('UPDATE assigned_tasks SET user_hidden=1,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(t.id); res.json({ok:true}); });
app.post('/api/my/tasks/:id/status', auth, (req, res) => {
  const t = db.prepare('SELECT * FROM assigned_tasks WHERE id=? AND user_id=?').get(req.params.id, req.user.id); if (!t) return res.sendStatus(404);
  const b=req.body||{};
  if(b.status==='withdrawn'){
    if(!['assigned','accepted','rejected'].includes(t.status))return res.status(400).json({error:'this task can no longer be withdrawn'});
    const reason=String(b.reason||'').trim().slice(0,300);if(reason.length<5)return res.status(400).json({error:'please give a reason (at least 5 characters)'});
    db.prepare('UPDATE assigned_tasks SET status=?,withdrawal_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run('withdrawn',reason,t.id);return res.json({ok:true});
  }
  const next = { assigned: 'accepted', accepted: 'submitted', rejected: 'accepted' }[t.status];
  if (!next || b.status !== next) return res.status(400).json({ error: 'that step is not allowed now' });
  if (next === 'submitted') { db.prepare('UPDATE assigned_tasks SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(next,t.id); return res.json({ok:true}); }
  db.prepare('UPDATE assigned_tasks SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(next, t.id); res.json({ ok: true });
});

// ---- climate problem reports: the location sent is where the problem was found (a fresh GPS reading), not the saved home location ----
const RTYPES = ['forest_clearing', 'fire', 'charcoal', 'erosion', 'water_source', 'wetland', 'overgrazing', 'pollution', 'other'];
app.post('/api/reports', auth, need('farmer', 'pastoralist'), rateLimit({ windowMs: 60 * 1000, max: 10 }), (req, res) => {
  const b = req.body || {}, lat = +b.lat, lng = +b.lng;
  if (!RTYPES.includes(b.type)) return res.status(400).json({ error: 'unknown problem type' });
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || b.lat == null || b.lng == null) return res.status(400).json({ error: 'a location is required' });
  const photo = typeof b.photo === 'string' && b.photo.startsWith('data:image/jpeg') && b.photo.length < 500000 ? b.photo : null;
  if (b.camera_capture !== true || !photo) return res.status(400).json({ error: 'take a photo with the AgriGuide camera to share a problem location' });
  if (!Number.isFinite(+b.acc) || +b.acc < 0) return res.status(400).json({ error: 'camera GPS accuracy is required' });
  const r = db.prepare('INSERT INTO reports(user_id,type,summary,lat,lng,acc,photo,source) VALUES(?,?,?,?,?,?,?,?)').run(req.user.id, b.type, String(b.summary || '').slice(0, 300), lat, lng, +b.acc, photo, 'ai_camera');
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

// Neural Kiswahili speech; generated on the server so the browser does not need a local voice pack.
app.post('/api/ai/voice', auth, rateLimit({ windowMs: 60 * 1000, max: 30 }), (req, res) => {
  const text=String((req.body||{}).text||'').trim();
  if(!text||text.length>4000)return res.status(400).json({error:'System error. Please try again later.'});
  const python=process.env.PYTHON_BIN||(process.platform==='win32'?'python':'python3');
  const child=spawn(python,[path.join(__dirname,'tts.py')],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  const chunks=[];let size=0,finished=false;
  const finishError=()=>{if(finished)return;finished=true;clearTimeout(timer);if(!res.headersSent)res.status(503).json({error:'System error. Please try again later.'})};
  const timer=setTimeout(()=>{child.kill();finishError()},25000);
  child.stdout.on('data',chunk=>{size+=chunk.length;if(size>8*1024*1024){child.kill();finishError();return}chunks.push(chunk)});
  child.on('error',finishError);
  child.on('close',code=>{if(finished)return;finished=true;clearTimeout(timer);if(code!==0||!size)return res.status(503).json({error:'System error. Please try again later.'});res.status(200).type('audio/mpeg').send(Buffer.concat(chunks))});
  child.stdin.on('error',finishError);child.stdin.end(JSON.stringify({text,voice:'sw-TZ-RehemaNeural'}));
});

// ---- Agri AI ----
app.post('/api/ai/ask', auth, aiLimit, async (req, res) => {
  const b = req.body || {}, u = db.prepare('SELECT language,role,profile FROM users WHERE id=?').get(req.user.id); if (!u) return res.sendStatus(404);
  const prompt = String(b.prompt || '').slice(0, 8000), switchTo = ai.languageSwitch(prompt), language = switchTo || (b.language === 'en' ? 'en' : b.language === 'sw' ? 'sw' : u.language);
  if (switchTo) return res.json({ reply: language === 'sw' ? 'Sawa, kuanzia sasa nitajibu kwa Kiswahili.' : 'Okay, I will reply in English from now on.', language });
  const hist = Array.isArray(b.history) ? b.history.slice(-6).filter(h => h && h.x) : [];
  const docs = Array.isArray(b.docs) ? b.docs.slice(0, 2).filter(d => d && d.mime === 'application/pdf' && typeof d.data === 'string' && d.data.length < 7e6) : [];
  const q = b.location || {}, lat = Number(q.lat), lng = Number(q.lng), accuracyM = Number(q.accuracyM);
  const w = q.weather || {}, weather = { temperature: Number(w.temperature), feels: Number(w.feels), humidity: Number(w.humidity), wind: Number(w.wind), code: Number(w.code), rain: Number(w.rain), clouds: Number(w.clouds), rainChance: Number(w.rainChance), soilMoisture: Number(w.soilMoisture), updatedAt: String(w.updatedAt || '').slice(0, 40) };
  const location = q.approved === true && Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180 ? { lat, lng, ...(Number.isFinite(accuracyM) && accuracyM >= 0 ? { accuracyM } : {}), ...(Number.isFinite(weather.temperature) ? { weather } : {}) } : null;
  const memory = String(b.memory || '').slice(0, 1000);
  res.json({ ...await ai.ask(prompt, language, +b.tzOffsetMin || 0, u.role, itemsOf(u.profile), gcfg(), hist, docs, location, memory), language });
});
app.post('/api/ai/memory', auth, rateLimit({ windowMs: 60 * 1000, max: 12 }), async (req,res) => {
  const body=req.body||{},prompt=String(body.prompt||'').trim().slice(0,1200),memory=String(body.memory||'').slice(0,1000),language=body.language==='en'?'en':'sw';
  if(!prompt)return res.json({memory:null});
  const result=await ai.updateMemory(prompt,language,memory,gcfg());
  res.json({memory:result});
});
app.post('/api/ai/photo-scan', auth, aiLimit, async (req, res) => {
  const u = db.prepare('SELECT language,role FROM users WHERE id=?').get(req.user.id); if (!u) return res.sendStatus(404);
  try { const b = req.body || {}; res.json(await ai.analysePhoto(b.image_base64, b.language === 'en' || b.language === 'sw' ? b.language : u.language, u.role, gcfg())); } catch (e) { res.status(502).json({ error: e.message }); }
});

// ---- admin and officer pages (open http://localhost:PORT/admin or /officer) ----
app.get(['/admin', '/officer'], (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'staff.html')));
app.get('/api/alerts', auth, need('farmer','pastoralist'), (req,res) => {
  res.json(db.prepare("SELECT a.id,a.title,a.body,a.category,a.severity,a.audience,a.created_at,u.name AS author,CASE WHEN r.user_id IS NULL THEN 0 ELSE 1 END AS is_read FROM staff_alerts a JOIN users u ON u.id=a.author_id LEFT JOIN staff_alert_reads r ON r.alert_id=a.id AND r.user_id=? WHERE a.audience='all' OR a.audience=? ORDER BY a.id DESC LIMIT 100").all(req.user.id,req.user.role));
});
app.post('/api/alerts/:id/read', auth, need('farmer','pastoralist'), (req,res) => {
  const a=db.prepare("SELECT id FROM staff_alerts WHERE id=? AND (audience='all' OR audience=?)").get(+req.params.id,req.user.role); if(!a)return res.sendStatus(404);
  db.prepare('INSERT INTO staff_alert_reads(alert_id,user_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(a.id,req.user.id); res.json({ok:true});
});
app.get('/api/staff/alerts', auth, staff, (req,res) => res.json(db.prepare('SELECT a.*,u.name AS author FROM staff_alerts a JOIN users u ON u.id=a.author_id ORDER BY a.id DESC LIMIT 100').all()));
app.post('/api/staff/alerts', auth, staff, (req,res) => {
  const b=req.body||{},title=String(b.title||'').trim(),body=String(b.body||'').trim(),category=['weather','crop','livestock','pests','water','general'].includes(b.category)?b.category:'general',severity=['info','warning','urgent'].includes(b.severity)?b.severity:'info',audience=['all','farmer','pastoralist'].includes(b.audience)?b.audience:'all';
  if(!title||title.length>120||!body||body.length>2000)return res.status(400).json({error:'Add a title (up to 120 characters) and message (up to 2,000 characters).'});
  const r=db.prepare('INSERT INTO staff_alerts(title,body,category,severity,audience,author_id) VALUES(?,?,?,?,?,?)').run(title,body,category,severity,audience,req.user.id);res.status(201).json({id:Number(r.lastInsertRowid)});
});
app.get('/api/staff/overview', auth, adminOnly, (req, res) => {
  const reports=db.prepare("SELECT COUNT(*) total,COALESCE(SUM(status='new'),0) pending,COALESCE(SUM(status='verified'),0) verified,COALESCE(SUM(status='rejected'),0) rejected FROM reports").get();
  const assignments=db.prepare("SELECT COUNT(*) total,COALESCE(SUM(status IN ('assigned','accepted')),0) active,COALESCE(SUM(status='submitted'),0) submitted,COALESCE(SUM(status='approved'),0) approved,COALESCE(SUM(status='rejected'),0) rejected,COALESCE(SUM(status='withdrawn'),0) withdrawn FROM assigned_tasks").get();
  const officers=db.prepare("SELECT COUNT(*) n FROM users WHERE role='officer'").get().n;
  const farmers=db.prepare("SELECT COUNT(*) n FROM users WHERE role='farmer'").get().n;
  const pastoralists=db.prepare("SELECT COUNT(*) n FROM users WHERE role='pastoralist'").get().n;
  res.json({reports,assignments,officers,farmers,pastoralists});
});
app.get('/api/staff/reports', auth, staff, (req, res) => {
  const st = ['new', 'verified', 'rejected'].includes(req.query.status) ? req.query.status : '';
  const rows = db.prepare('SELECT r.id,r.type,r.summary,r.lat,r.lng,r.acc,r.status,r.note,r.source,r.created_at,r.user_id,u.phone,u.name,u.role urole,u.profile, (r.photo IS NOT NULL) has_photo FROM reports r LEFT JOIN users u ON u.id=r.user_id WHERE (?=\'\' OR r.status=?) ORDER BY r.id DESC LIMIT 200').all(st, st);
  res.json(rows.map(r => {
    const o = { id: r.id, type: r.type, summary: r.summary, lat: r.lat, lng: r.lng, acc: r.acc, status: r.status, note: r.note, source: r.source, created_at: r.created_at, has_photo: !!r.has_photo, role: r.urole, records: itemsOf(r.profile) };
    if (req.user.role === 'admin') { o.reporter = r.name || ''; o.phone = r.phone || ''; o.user_id = r.user_id; } // officers never see who reported
    return o;
  }));
});
app.get('/api/staff/reports/:id', auth, staff, (req, res) => { const r = db.prepare('SELECT photo FROM reports WHERE id=?').get(req.params.id); if (!r) return res.sendStatus(404); res.json({ photo: r.photo }); });
app.post('/api/staff/reports/:id/review', auth, staff, (req, res) => {
  const b = req.body || {}; if (!['verified', 'rejected'].includes(b.status)) return res.status(400).json({ error: 'status must be verified or rejected' });
  db.prepare('UPDATE reports SET status=?,note=?,reviewer_id=? WHERE id=?').run(b.status, String(b.note || '').slice(0, 300), req.user.id, req.params.id); res.json({ ok: true });
});
app.get('/api/staff/users', auth, adminOnly, (req, res) => res.json(db.prepare('SELECT id,phone,name,role,created_at FROM users ORDER BY id DESC LIMIT 500').all()));
app.get('/api/staff/admins', auth, adminOnly, (req, res) => res.json(db.prepare("SELECT id,name,phone,created_at FROM users WHERE role='admin' ORDER BY id").all()));
app.post('/api/staff/admins', auth, adminOnly, (req, res) => {
  const b=req.body||{},name=String(b.name||'').trim().slice(0,80),phone=String(b.phone||'').replace(/[\s-]/g,'');
  if(!name)return res.status(400).json({error:'Admin name is required.'});
  if(!/^\+?\d{9,15}$/.test(phone))return res.status(400).json({error:'Enter a valid phone number.'});
  if(!b.password||String(b.password).length<6)return res.status(400).json({error:'Password must have at least 6 characters.'});
  if(db.prepare("SELECT 1 FROM users WHERE REPLACE(REPLACE(phone,' ',''),'-','')=?").get(phone))return res.status(409).json({error:'That phone number is already in use.'});
  db.prepare('INSERT INTO users(phone,name,role,password_hash) VALUES(?,?,?,?)').run(phone,name,'admin',bcrypt.hashSync(String(b.password),10));
  res.status(201).json({ok:true});
});
app.post('/api/staff/officers', auth, adminOnly, (req, res) => {
  const { phone, password, name } = req.body || {};
  if (!/^\+?\d{9,15}$/.test(phone || '')) return res.status(400).json({ error: 'valid phone number required' });
  if (!password || password.length < 6) return res.status(400).json({ error: 'password needs 6+ characters' });
  if (db.prepare('SELECT 1 FROM users WHERE phone=?').get(phone)) return res.status(409).json({ error: 'phone already registered' });
  db.prepare('INSERT INTO users(phone,name,role,password_hash) VALUES(?,?,?,?)').run(phone, String(name || '').slice(0, 80), 'officer', bcrypt.hashSync(password, 10)); res.status(201).json({ ok: true });
});
app.post('/api/staff/assign', auth, adminOnly, (req, res) => {
  const b = req.body || {}; if (!b.title) return res.status(400).json({ error: 'a title is required' });
  let uid; if (b.report_id) { const r = db.prepare("SELECT user_id FROM reports WHERE id=? AND status='verified'").get(b.report_id); uid = r && r.user_id; }
  else { const u = db.prepare("SELECT id FROM users WHERE phone=? AND role IN ('farmer','pastoralist')").get(b.phone || ''); uid = u && u.id; }
  if (!uid) return res.status(404).json({ error: 'user not found' });
  db.prepare('INSERT INTO assigned_tasks(user_id,title,details,report_id) VALUES(?,?,?,?)').run(uid, String(b.title).slice(0, 120), String(b.details || '').slice(0, 1000), b.report_id || null); res.status(201).json({ ok: true });
});
app.get('/api/staff/tasks', auth, adminOnly, (req, res) => res.json(db.prepare('SELECT a.id,a.title,a.details,a.status,a.note,a.withdrawal_reason,a.updated_at,a.report_id,u.phone,u.name,u.role,r.lat issue_lat,r.lng issue_lng,r.acc issue_accuracy,r.type issue_type FROM assigned_tasks a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN reports r ON r.id=a.report_id ORDER BY a.id DESC LIMIT 1000').all()));
app.post('/api/staff/tasks/:id/review', auth, adminOnly, (req, res) => {
  const t = db.prepare('SELECT * FROM assigned_tasks WHERE id=?').get(req.params.id); if (!t || t.status !== 'submitted') return res.status(400).json({ error: 'only submitted tasks can be reviewed' });
  const b=req.body||{};
  db.prepare('UPDATE assigned_tasks SET status=?,note=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(b.approve ? 'approved' : 'rejected', String(b.note || '').slice(0, 300), t.id); res.json({ ok: true });
});
app.listen(process.env.PORT || 3000, () => console.log('AgriGuide running: app http://localhost:' + (process.env.PORT || 3000) + '  admin/officer http://localhost:' + (process.env.PORT || 3000) + '/admin'));
