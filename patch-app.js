// patch-app.js
// Applies the AgriGuide app changes to public/index.html in one safe step:
//   clearer AI answers, grouped AgriGuide Memory, real phone permissions, in-app dialogs, AI planner review.
// It needs the file app-helpers.js in the same folder.
// It makes a backup first, checks every change, and saves NOTHING if any change does not match or the page would break.
const fs = require('fs'), path = require('path');
const file = process.argv[2] || path.join('public', 'index.html');
if (!fs.existsSync(file)) { console.error('Cannot find ' + file + '. Run this from the agriguide folder, or give the path to index.html.'); process.exit(1); }
const helpersFile = path.join(__dirname, 'app-helpers.js');
if (!fs.existsSync(helpersFile)) { console.error('Cannot find app-helpers.js next to this script. Create that file (from my message) in the same folder.'); process.exit(1); }
const helpers = fs.readFileSync(helpersFile, 'utf8').replace(/\s+$/, '');
if (!helpers.includes('/* ===== AI answers: titles') || !helpers.includes('function GroupPage(') || !helpers.includes('function More(')) { console.error('app-helpers.js looks incomplete. Paste the whole file again.'); process.exit(1); }
if (/<\/script/i.test(helpers)) { console.error('app-helpers.js contains </script, which would break the page.'); process.exit(1); }
let s = fs.readFileSync(file, 'utf8');
if (s.includes('/* ===== AI answers: titles')) { console.log('These changes are already in ' + file + '. Nothing to do.'); process.exit(0); }
let failed = 0;
const step = (name, fn) => { try { fn(); console.log('  OK      ' + name); } catch (e) { failed++; console.log('  FAILED  ' + name + '\n          ' + e.message); } };
const swap = (from, to, count = 1) => {
  const n = s.split(from).length - 1;
  if (n !== count) throw new Error('expected to find this text ' + count + ' time(s) but found ' + n + ': ' + from.slice(0, 90));
  s = s.split(from).join(to);
};
console.log('Checking ' + file + ' ...');

step('Add the new answers, memory, permissions and dialogs code; replace the More page', () => {
  const m = s.indexOf('function More('), f = s.indexOf('function Fab(');
  if (m < 0 || f < 0 || f < m) throw new Error('could not find the More page code');
  let a = s.indexOf('function MemoryPage('); if (a < 0 || a > m) a = m;
  const names = [...s.slice(a, f).matchAll(/(?:^|\n)(?:async )?function (\w+)/g)].map(x => x[1]);
  if (names.some(n => n !== 'MemoryPage' && n !== 'More')) throw new Error('unexpected code between the Memory/More pages and Fab: ' + names.join(', '));
  s = s.slice(0, a) + helpers + '\n' + s.slice(f);
});
step('AI answers show titles, bold words and lists', () => {
  swap('return html`<span>${formatAnswer(text.slice(0,n))}${n<text.length&&html`<i class="cur"></i>`}</span>`}', "return h('div',null,h(Rich,{text:balanceMd(text.slice(0,n))}),n<text.length?h('i',{className:'cur'}):null)}");
  swap('const speak=async(t,l=LANG)=>{', "const speak=async(t,l=LANG)=>{t=String(t).replace(/\\*\\*/g,'').replace(/^#{1,4}\\s*/gm,'').replace(/^[-*\u2022]\\s+/gm,'');");
  swap('navigator.clipboard&&navigator.clipboard.writeText(m.x)', "navigator.clipboard&&navigator.clipboard.writeText(String(m.x).replace(/\\*\\*/g,'').replace(/^#{1,4}\\s*/gm,''))");
});
step('Memory: send only the relevant notes, let the AI file new facts into groups', () => {
  swap('memory:memoryContext(memory,prompt)}});out.push(r.reply);', 'memory:memoryFor(uid,prompt)}});out.push(r.reply);');
  const start = "if(t&&!pics.length&&!dcs.length){const full=", end = 'if(r.language)';
  if (s.split(start).length - 1 !== 1) throw new Error('expected to find the old memory-saving block once');
  const a = s.indexOf(start), b = s.indexOf(end, a);
  if (b < 0) throw new Error('could not find the end of the old memory-saving block');
  s = s.slice(0, a) + 'if(t&&!pics.length&&!dcs.length)learnFromChat(uid,t,chatLang);' + s.slice(b);
});
step('AI can propose changes to the planner (review and fix)', () => {
  swap("needsCameraForReport=false,note='',draft=null,doc=null;", "needsCameraForReport=false,note='',draft=null,doc=null,changes=null;");
  swap('draft=r.draft;doc=r.doc;', 'draft=r.draft;doc=r.doc;changes=r.changes||null;');
  swap('{problem:prob,doc,pic,gps:probGps}', '{problem:prob,doc,pic,gps:probGps,changes}');
  swap('<div class="act">${Act(cp==m.lid', '${m.changes&&html`<${ChangeCard} m=${m} upd=${upd} add=${add}/>`}<div class="act">${Act(cp==m.lid');
  swap("useEffect(()=>{refresh().catch(e=>setErr(e.message))},[]);", "useEffect(()=>{refresh().catch(e=>setErr(e.message))},[]);\n  useEffect(()=>{const f=()=>refresh().catch(()=>{});window.addEventListener('agri-plan-changed',f);return()=>window.removeEventListener('agri-plan-changed',f)},[]);");
});
step('Dialogs stay inside the app (no server address shown)', () => {
  swap("if(confirm(L('Delete this task?','Futa kazi hii?')))run(()=>api('/tasks/'+t.id,{m:'DELETE'}))", "askConfirm(L('Delete this task?','Futa kazi hii?')).then(ok=>{if(ok)run(()=>api('/tasks/'+t.id,{m:'DELETE'}))})", 2);
  swap("const reason=prompt(L('Tell the admin why you need to leave this task.','Eleza kwa nini unahitaji kuacha kazi hii.'));if(reason&&reason.trim())go(x.id,'withdrawn',reason.trim())", "askText(L('Tell the admin why you need to leave this task.','Eleza kwa nini unahitaji kuacha kazi hii.')).then(reason=>{if(reason&&reason.trim())go(x.id,'withdrawn',reason.trim())})");
  swap("if(confirm(L('Remove this task from your list?','Ondoa kazi hii kwenye orodha yako?')))remove(x.id)", "askConfirm(L('Remove this task from your list?','Ondoa kazi hii kwenye orodha yako?')).then(ok=>{if(ok)remove(x.id)})");
});
step('Settings: use real phone permissions', () => {
  const perm = "...nativeSection(L('App permissions','Ruhusa za programu'),[", note = "...nativeSection(L('Notifications','Arifa'),[";
  for (const t of [perm, note]) { const n = s.split(t).length - 1; if (n !== 1) throw new Error('expected to find "' + t + '" once but found ' + n); }
  const a = s.indexOf(perm), b = s.indexOf(note, a);
  if (b < 0) throw new Error('the Settings sections are in an unexpected order');
  s = s.slice(0, a) + "...nativeSection(L('App permissions','Ruhusa za programu'),[h(NativePerms)])," + s.slice(b);
});

// any phone-style pop-up left over would show the server address
const left = [];
s.split('\n').forEach((ln, i) => { if (/(^|[^\w.$])(confirm|prompt|alert)\(/.test(ln)) left.push(i + 1); });
if (left.length) console.log('  NOTE    pop-up calls still in the page at lines: ' + left.join(', ') + ' (tell me if any of them can show to users)');

if (!failed) {
  const scripts = [...s.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]);
  for (const c of scripts) { try { new Function(c); } catch (e) { failed++; console.log('  FAILED  the page would have a code error after these changes: ' + e.message); } }
}
if (failed) { console.log('\nNOTHING WAS CHANGED. ' + failed + ' step(s) failed. Copy this whole output and send it to me.'); process.exit(1); }
const backup = file + '.backup-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
fs.copyFileSync(file, backup);
fs.writeFileSync(file, s);
console.log('\nDONE. All changes applied to ' + file + '\nYour old copy is saved as ' + backup + '\nNext: run   node build-webapp.js   in the agriguide-app folder, then build the app.');
