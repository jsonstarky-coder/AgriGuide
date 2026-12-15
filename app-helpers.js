/* ===== AI answers: titles, bold words and lists are shown clearly ===== */
const mdInline=(s,k)=>String(s).split(/(\*\*[^*]+\*\*)/g).map((p,i)=>/^\*\*[^*]+\*\*$/.test(p)?h('strong',{key:k+'-'+i,style:{fontWeight:700}},p.slice(2,-2)):p);
const balanceMd=s=>{const n=(String(s).match(/\*\*/g)||[]).length;return n%2?s+'**':s};
const Rich=({text})=>{
 const out=[];let list=null;
 const flush=()=>{if(list){out.push(h(list.t,{key:'l'+out.length,style:{margin:'6px 0 6px 20px',padding:0}},...list.items.map((x,i)=>h('li',{key:i,style:{margin:'3px 0'}},mdInline(x,'li'+i)))));list=null}};
 String(text).replace(/\r/g,'').split('\n').forEach((ln,i)=>{const t=ln.trim();let m;
  if(!t){flush();return}
  if((m=t.match(/^#{1,4}\s+(.*)$/))){flush();out.push(h('div',{key:'h'+i,style:{fontWeight:700,fontSize:16,color:'var(--pri)',margin:'14px 0 4px'}},mdInline(m[1].replace(/\*\*/g,''),'h'+i)));return}
  if((m=t.match(/^[-*•]\s+(.*)$/))){if(!list||list.t!=='ul'){flush();list={t:'ul',items:[]}}list.items.push(m[1]);return}
  if((m=t.match(/^\d+[.)]\s+(.*)$/))){if(!list||list.t!=='ol'){flush();list={t:'ol',items:[]}}list.items.push(m[1]);return}
  flush();out.push(h('p',{key:'p'+i,style:{margin:'6px 0'}},mdInline(t,'p'+i)))});
 flush();return h('div',null,...out)};

/* ===== dialogs that stay inside the app (the phone's own dialogs would show the server address) ===== */
function appDialog(o){return new Promise(res=>{
 const ov=document.createElement('div');ov.className='ov c';ov.style.position='fixed';ov.style.zIndex='99';
 const box=document.createElement('div');box.className='dlg';box.style.maxWidth='420px';ov.appendChild(box);
 const msg=document.createElement('p');msg.style.cssText='font-size:16px;line-height:1.5;margin-bottom:14px';msg.textContent=o.message;box.appendChild(msg);
 let inp=null;if(o.input){inp=document.createElement('input');inp.style.marginBottom='14px';box.appendChild(inp);setTimeout(()=>{try{inp.focus()}catch(e){}},60)}
 const done=v=>{ov.remove();res(v)};
 const ok=document.createElement('button');ok.className='btn';ok.style.width='100%';ok.textContent=o.ok;ok.onclick=()=>done(o.input?inp.value:true);
 const no=document.createElement('button');no.className='btn o';no.style.cssText='width:100%;margin-top:8px';no.textContent=o.cancel;no.onclick=()=>done(o.input?null:false);
 box.appendChild(ok);box.appendChild(no);ov.onclick=e=>{if(e.target===ov)done(o.input?null:false)};
 document.body.appendChild(ov)})}
const askConfirm=m=>appDialog({message:m,ok:L('Yes','Ndiyo'),cancel:L('Cancel','Ghairi')});
const askText=m=>appDialog({message:m,input:true,ok:L('OK','Sawa'),cancel:L('Cancel','Ghairi')});

/* ===== AgriGuide Memory: stored on the phone, filed into groups by the AI ===== */
const uidn=()=>Math.random().toString(36).slice(2,9);
const MK=uid=>'agri_mem2_'+uid;
const memLoad=uid=>{
 try{const j=JSON.parse(localStorage.getItem(MK(uid))||'null');if(j&&Array.isArray(j.groups))return j}catch(e){}
 const m={v:2,groups:[]};let old='';try{old=localStorage.getItem('agri_ai_memory_'+uid)||''}catch(e){}
 const facts=(old.match(/[^.!?\n]+[.!?]?/g)||[]).map(x=>x.trim()).filter(x=>x.length>2);
 if(facts.length)m.groups.push({id:uidn(),title:L('General','Jumla'),at:Date.now(),items:facts.map(t=>({id:uidn(),text:t,at:Date.now()}))});
 return m};
const memSave=(uid,m)=>{try{localStorage.setItem(MK(uid),JSON.stringify(m))}catch(e){return false}try{window.dispatchEvent(new Event('agri-ai-memory-updated'))}catch(e){}return true};
// only the notes that matter for this question go to the AI, so memory can grow without limit
const memoryFor=(uid,prompt)=>{
 const m=memLoad(uid);if(!m.groups.length)return '';
 const words=String(prompt||'').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)||[];
 const score=t=>{const s=String(t).toLowerCase();let n=0;for(const w of words)if(s.includes(w))n++;return n};
 const all=[];m.groups.forEach(g=>{const gs=score(g.title);g.items.forEach(it=>all.push({g:g.title,t:it.text,s:score(it.text)+gs*2,at:it.at||0}))});
 all.sort((a,b)=>b.s-a.s||b.at-a.at);
 let out='Memory groups: '+m.groups.map(g=>g.title+' ('+g.items.length+')').join('; ')+'.\nRelevant notes:\n';
 for(const x of all){if(x.s===0&&out.length>1800)break;const line='- ['+x.g+'] '+x.t+'\n';if(out.length+line.length>5800)break;out+=line}
 return out};
const tidying={};
async function tidyGroup(uid,gid){
 if(tidying[gid])return false;tidying[gid]=1;
 try{
  const m=memLoad(uid),g=m.groups.find(x=>x.id===gid);if(!g||g.items.length<2)return false;
  const r=await api('/ai/memory/organize',{m:'POST',b:{title:g.title,items:g.items.map(i=>({text:i.text})),language:LANG}});
  if(!r||!Array.isArray(r.groups)||!r.groups.length)return false;
  const m2=memLoad(uid),g2=m2.groups.find(x=>x.id===gid);if(!g2)return false;
  const known=new Set(g.items.map(i=>i.id)),fresh=g2.items.filter(i=>!known.has(i.id)),pos=m2.groups.indexOf(g2);
  const made=r.groups.map((x,k)=>({id:k===0?g2.id:uidn(),title:String(x.title||g2.title).slice(0,60),at:Date.now(),items:x.items.map(t=>({id:uidn(),text:String(t).slice(0,400),at:Date.now()}))}));
  made[0].items.push(...fresh);
  m2.groups.splice(pos,1,...made);return memSave(uid,m2)
 }catch(e){return false}finally{delete tidying[gid]}}
// after a chat message the AI files any lasting facts into groups; big groups are tidied automatically
async function learnFromChat(uid,text,lang){
 try{
  const m=memLoad(uid);
  const r=await api('/ai/memory',{m:'POST',b:{prompt:text,titles:m.groups.map(g=>({id:g.id,title:g.title})),language:lang}});
  const facts=(r&&r.facts)||[];if(!facts.length)return;
  const cur=memLoad(uid),big=[],norm=s=>String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();let changed=false;
  facts.forEach(f=>{
   const txt=String(f.text||'').trim().slice(0,400);if(!txt)return;
   let g=cur.groups.find(x=>x.id===f.group)||cur.groups.find(x=>x.title.toLowerCase()===String(f.title||'').trim().toLowerCase());
   if(!g){g={id:uidn(),title:String(f.title||L('General','Jumla')).trim().slice(0,60),at:Date.now(),items:[]};cur.groups.push(g)}
   if(g.items.some(i=>norm(i.text)===norm(txt)))return;
   g.items.push({id:uidn(),text:txt,at:Date.now()});g.at=Date.now();changed=true;if(g.items.length>25)big.push(g.id)});
  if(changed){memSave(uid,cur);[...new Set(big)].forEach(id=>tidyGroup(uid,id))}
 }catch(e){console.error('AgriGuide memory update failed:',e)}}

/* ===== real phone permissions (the app talks to the phone; in a browser this shows a hint) ===== */
const __np={};let __npn=0;
window.__npReply=(id,v)=>{const r=__np[id];if(r){delete __np[id];r(v)}};
const nativeCall=msg=>new Promise(res=>{
 if(!(window.ReactNativeWebView&&window.ReactNativeWebView.postMessage))return res(null);
 const id=++__npn;__np[id]=res;
 try{window.ReactNativeWebView.postMessage(JSON.stringify({...msg,id}))}catch(e){delete __np[id];return res(null)}
 setTimeout(()=>{if(__np[id]){delete __np[id];res(null)}},60000)});
function NativePerms(){
 const[st,setSt]=useState(undefined),[busy,setBusy]=useState('');
 const load=()=>nativeCall({t:'p-status'}).then(r=>setSt(r||null));
 useEffect(()=>{load();const f=()=>load();window.addEventListener('agri-app-resumed',f);return()=>window.removeEventListener('agri-app-resumed',f)},[]);
 const items=[['pin','location',L('Location','Mahali'),L('Local weather, local AI advice and problem reports','Hali ya hewa, ushauri wa eneo na ripoti za tatizo')],['cam','camera',L('Camera','Kamera'),L('Take photos for Agri AI and problem reports','Piga picha kwa Agri AI na ripoti za tatizo')],['mic','microphone',L('Microphone','Kipaza sauti'),L('Talk to Agri AI with your voice','Ongea na Agri AI kwa sauti')],['bell','notifications',L('Notifications','Arifa'),L('Alerts and reminders on your phone','Tahadhari na vikumbusho kwenye simu yako')]];
 const act=async n=>{setBusy(n);try{if(st&&st[n]==='blocked')await nativeCall({t:'p-settings'});else{const r=await nativeCall({t:'p-request',name:n});if(r)setSt(o=>({...(o||{}),[n]:r}))}}finally{setBusy('');load()}};
 if(st===undefined)return h('p',{className:'lbl'},'…');
 if(st===null)return h('p',{className:'lbl',style:{lineHeight:1.55}},L('Permissions are managed in your phone settings (Settings > Apps > AgriGuide > Permissions).','Ruhusa zinasimamiwa kwenye mipangilio ya simu yako (Mipangilio > Programu > AgriGuide > Ruhusa).'));
 const lab={granted:L('Allowed','Imeruhusiwa'),prompt:L('Not allowed yet','Bado haijaruhusiwa'),blocked:L('Blocked','Imezuiwa')};
 return h('div',null,...items.map(([i,n,t,d])=>{const s=st[n]||'prompt';
  return h('div',{className:'row',key:n},h('div',{className:'ic'},h(Ic,{n:i})),
   h('div',{className:'m'},h('b',null,t),h('small',null,d),h('small',null,h('b',{style:{color:s==='granted'?'var(--pri)':s==='blocked'?'var(--dan)':'var(--mut)'}},lab[s]))),
   s==='granted'?h('span',{className:'chip'},'✓'):h('button',{className:'btn o s',disabled:busy===n,onClick:()=>act(n)},s==='blocked'?L('Open settings','Fungua mipangilio'):L('Allow','Ruhusu')))}),
  h('p',{className:'lbl',style:{marginTop:10}},L('To turn a permission off, use your phone settings.','Ili kuzima ruhusa, tumia mipangilio ya simu yako.')))}

/* ===== the AI proposes changes to the real planner; the user approves them ===== */
function ChangeCard({m,upd,add}){
 const[busy,setBusy]=useState(false),[err,setErr]=useState(''),list=m.changes||[];
 if(!list.length)return null;
 const apply=async()=>{setBusy(true);setErr('');let ok=0;const bad=[];
  for(const c of list){try{
   if(c.op==='update')await api('/tasks/'+c.task_id,{m:'PATCH',b:{...(c.title?{title:c.title}:{}),...(c.due_at?{due_at:c.due_at}:{})}});
   else if(c.op==='add')await api('/plans/'+c.plan_id+'/tasks',{m:'POST',b:{title:c.title,due_at:c.due_at}});
   else if(c.op==='delete')await api('/tasks/'+c.task_id,{m:'DELETE'});
   ok++}catch(e){bad.push(e.message)}}
  setBusy(false);
  if(ok){upd(m.lid,{cstate:'applied'});try{window.dispatchEvent(new Event('agri-plan-changed'))}catch(e){}add(L('Done. I updated your planner ('+ok+' change'+(ok>1?'s':'')+').','Nimemaliza. Nimesasisha mpango wako (mabadiliko '+ok+').'))}
  if(bad.length)setErr(bad[0])};
 const line=(c,i)=>h('div',{key:i,style:{padding:'8px 0',borderTop:i?'1px solid var(--line)':'0'}},
  c.op==='update'?[h('b',{key:'a'},'✎ '+c.old_title),c.title?h('span',{key:'b'},' → '+c.title):null,c.due_at?h('div',{key:'c',className:'lbl'},fmt(c.old_due)+' → '+fmt(c.due_at)):null]
  :c.op==='add'?[h('b',{key:'a'},'+ '+c.title),h('div',{key:'b',className:'lbl'},c.plan_title+' · '+fmt(c.due_at))]
  :[h('b',{key:'a'},'− '+c.old_title),h('div',{key:'b',className:'lbl'},L('Remove','Ondoa')+' · '+fmt(c.old_due))]);
 return h('div',{className:'card',style:{marginTop:10,borderLeft:'4px solid var(--pri)'}},
  h('b',null,L('Suggested changes to your planner','Mabadiliko yanayopendekezwa kwenye mpango wako')),
  h('div',{style:{marginTop:6}},...list.map(line)),
  err?h('p',{className:'err'},err):null,
  m.cstate==='applied'?h('p',{className:'lbl',style:{marginTop:8}},L('Applied','Yamefanyika'))
  :m.cstate==='discarded'?h('p',{className:'lbl',style:{marginTop:8}},L('Not applied','Hayakufanyika'))
  :h('div',{style:{display:'flex',gap:8,marginTop:10}},h('button',{className:'btn s',disabled:busy,onClick:apply},busy?L('Applying…','Inatumia…'):L('Apply changes','Tumia mabadiliko')),h('button',{className:'btn o s',onClick:()=>upd(m.lid,{cstate:'discarded'})},L('Not now','Si sasa'))))}

/* ===== AgriGuide Memory pages ===== */
function GroupPage({u,gid,onClose}){
 const[m,setM]=useState(()=>memLoad(u.id)),[edit,setEdit]=useState(null),[txt,setTxt]=useState(''),[nt,setNt]=useState(''),[name,setName]=useState(null),[busy,setBusy]=useState(false),[msg,setMsg]=useState('');
 useEffect(()=>{const f=()=>setM(memLoad(u.id));window.addEventListener('agri-ai-memory-updated',f);return()=>window.removeEventListener('agri-ai-memory-updated',f)},[]);
 const g=m.groups.find(x=>x.id===gid);
 if(!g)return null;
 const mut=fn=>{const x=memLoad(u.id),gg=x.groups.find(y=>y.id===gid);if(gg){fn(gg,x);gg.at=Date.now();memSave(u.id,x)}};
 const saveEdit=()=>{const t=txt.trim().slice(0,400);if(t)mut(gg=>{const it=gg.items.find(i=>i.id===edit);if(it){it.text=t;it.at=Date.now()}});setEdit(null)};
 const addNote=()=>{const t=nt.trim().slice(0,400);if(!t)return;mut(gg=>{gg.items.push({id:uidn(),text:t,at:Date.now()})});setNt('')};
 const delNote=id=>askConfirm(L('Delete this note?','Futa kumbukumbu hii?')).then(ok=>{if(ok)mut(gg=>{gg.items=gg.items.filter(i=>i.id!==id)})});
 const rename=()=>{const t=String(name||'').trim().slice(0,60);if(t)mut(gg=>{gg.title=t});setName(null)};
 const delGroup=()=>askConfirm(L('Delete this whole group and all its notes?','Futa kundi hili lote na kumbukumbu zake zote?')).then(ok=>{if(ok){const x=memLoad(u.id);x.groups=x.groups.filter(y=>y.id!==gid);memSave(u.id,x);onClose()}});
 const tidy=async()=>{setBusy(true);setMsg('');const ok=await tidyGroup(u.id,gid);setBusy(false);setMsg(ok?L('Tidied: duplicates merged and notes grouped.','Imepangwa: zinazofanana zimeunganishwa.'):L('Could not tidy now. This needs the network.','Haikuweza kupanga sasa. Hii inahitaji mtandao.'))};
 const ta='width:100%;min-height:84px;padding:12px;border:1.5px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);font:inherit;line-height:1.5;resize:vertical';
 return html`<${Sheet} onClose=${onClose} title=${g.title}>
 <div class="card">${name===null?html`<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn o s" onClick=${()=>setName(g.title)}><${Ic} n="edit" s=${15}/> ${L('Rename group','Badilisha jina')}</button><button class="btn o s" disabled=${busy||g.items.length<2} onClick=${tidy}><${Ic} n="ai" s=${15}/> ${busy?L('Tidying…','Inapanga…'):L('Tidy with AI','Panga kwa AI')}</button><button class="btn o s" style="color:var(--dan);border-color:var(--dan)" onClick=${delGroup}><${Ic} n="trash" s=${15}/> ${L('Delete group','Futa kundi')}</button></div>`:html`<div style="display:flex;gap:8px"><input value=${name} onInput=${e=>setName(e.target.value)} maxlength="60"/><button class="btn s" onClick=${rename}>${L('Save','Hifadhi')}</button></div>`}${msg&&html`<p class="lbl" style="margin-top:8px">${msg}</p>`}</div>
 <div class="sec">${g.items.length} ${L('notes','kumbukumbu')}</div>
 ${[...g.items].reverse().map(it=>html`<div key=${it.id} class="card" style="padding:12px 14px">${edit===it.id?html`<textarea value=${txt} onInput=${e=>setTxt(e.target.value)} maxlength="400" style=${ta}></textarea><div style="display:flex;gap:8px;margin-top:8px"><button class="btn s" onClick=${saveEdit}>${L('Save','Hifadhi')}</button><button class="btn o s" onClick=${()=>setEdit(null)}>${L('Cancel','Ghairi')}</button></div>`:html`<div style="display:flex;gap:8px;align-items:flex-start"><div style="flex:1;line-height:1.5;overflow-wrap:anywhere">${it.text}</div><button class="ib" aria-label=${L('Edit','Hariri')} onClick=${()=>{setEdit(it.id);setTxt(it.text)}}><${Ic} n="edit" s=${17}/></button><button class="ib" aria-label=${L('Delete','Futa')} onClick=${()=>delNote(it.id)}><${Ic} n="trash" s=${17}/></button></div>`}</div>`)}
 <div class="sec">${L('Add a note','Ongeza kumbukumbu')}</div>
 <textarea value=${nt} onInput=${e=>setNt(e.target.value)} maxlength="400" placeholder=${L('For example: I keep 10 goats.','Mfano: Nafuga mbuzi 10.')} style=${ta}></textarea>
 <button class="btn" style="width:100%;margin-top:8px" disabled=${!nt.trim()} onClick=${addNote}>${L('Add note','Ongeza')}</button>
 <p class="lbl" style="margin-top:10px">${L('Do not save passwords, phone numbers or private details.','Usihifadhi nywila, namba za simu au taarifa za siri.')}</p><//>`}
function MemoryPage({u,onClose}){
 const[m,setM]=useState(()=>memLoad(u.id)),[open,setOpen]=useState(null),[q,setQ]=useState(''),[ng,setNg]=useState(''),[adding,setAdding]=useState(false);
 useEffect(()=>{const f=()=>setM(memLoad(u.id));window.addEventListener('agri-ai-memory-updated',f);return()=>window.removeEventListener('agri-ai-memory-updated',f)},[]);
 const total=m.groups.reduce((a,g)=>a+g.items.length,0),ql=q.trim().toLowerCase();
 const shown=m.groups.filter(g=>!ql||g.title.toLowerCase().includes(ql)||g.items.some(i=>i.text.toLowerCase().includes(ql))).sort((a,b)=>(b.at||0)-(a.at||0));
 const addGroup=()=>{const t=ng.trim().slice(0,60);if(!t)return;const x=memLoad(u.id),g={id:uidn(),title:t,at:Date.now(),items:[]};x.groups.push(g);memSave(u.id,x);setNg('');setAdding(false);setOpen(g.id)};
 return html`<${Sheet} onClose=${onClose} title=${L('AgriGuide Memory','Kumbukumbu ya AgriGuide')}>
 <div class="card" style="display:flex;gap:12px;align-items:flex-start"><div class="ic"><${Ic} n="ai" s=${26}/></div><div><b>${L('What Agri AI remembers','Anachokumbuka Agri AI')}</b><p class="lbl" style="margin-top:4px;line-height:1.55">${L('As you chat, Agri AI saves useful details about your farm or animals here and sorts them into groups. Tap a group to see, edit or delete its notes.','Unapozungumza, Agri AI huhifadhi hapa taarifa muhimu kuhusu shamba au mifugo yako na kuzipanga kwenye vikundi. Bonyeza kundi kuona, kuhariri au kufuta kumbukumbu zake.')}</p><p class="lbl" style="margin-top:6px"><b>${m.groups.length}</b> ${L('groups','vikundi')} · <b>${total}</b> ${L('notes','kumbukumbu')}</p></div></div>
 ${m.groups.length>3&&html`<input placeholder=${L('Search memory','Tafuta kumbukumbu')} value=${q} onInput=${e=>setQ(e.target.value)} style="margin-bottom:10px"/>`}
 ${!m.groups.length&&html`<${Empty} i="ai" t=${L('Nothing saved yet. It fills in as you talk to Agri AI about your crops or animals.','Hakuna kilichohifadhiwa bado. Kitajaa unapozungumza na Agri AI kuhusu mazao au mifugo yako.')}/>`}
 ${shown.map(g=>html`<button key=${g.id} class="card" style="display:flex;gap:12px;align-items:center;width:100%;text-align:left;cursor:pointer" onClick=${()=>setOpen(g.id)}><div class="ic"><${Ic} n="file" s=${22}/></div><div style="flex:1;min-width:0"><b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${g.title}</b><small class="lbl">${g.items.length} ${L('notes','kumbukumbu')}</small></div><${Ic} n="chev" s=${18}/></button>`)}
 ${adding?html`<div class="card"><label class="fl" style="margin-top:0">${L('New group name','Jina la kundi jipya')}</label><input value=${ng} onInput=${e=>setNg(e.target.value)} maxlength="60" placeholder=${L('For example: My goats','Mfano: Mbuzi wangu')}/><div style="display:flex;gap:8px;margin-top:10px"><button class="btn s" onClick=${addGroup}>${L('Create','Tengeneza')}</button><button class="btn o s" onClick=${()=>{setAdding(false);setNg('')}}>${L('Cancel','Ghairi')}</button></div></div>`:html`<button class="btn o" style="width:100%;margin-top:6px" onClick=${()=>setAdding(true)}><${Ic} n="plus" s=${16}/> ${L('Add a group','Ongeza kundi')}</button>`}<//>
 ${open&&html`<${GroupPage} u=${u} gid=${open} onClose=${()=>setOpen(null)}/>`}`}
function More({u,reload,setLang,out}){const[page,setPage]=useState(null);
 const Row=({i,t,s,on})=>html`<button class="row" style="width:100%;background:none;border:0;border-bottom:1px solid var(--line);cursor:pointer;text-align:left" onClick=${on}><div class="ic"><${Ic} n=${i}/></div><div class="m"><b>${t}</b>${s&&html`<small>${s}</small>`}</div><${Ic} n="chev" s=${18}/></button>`;
 return html`<div class="scr"><h2 class="ttl" style="margin:8px 0 14px">${L('More','Zaidi')}</h2>
 <button class="card" style="display:flex;gap:14px;align-items:center;width:100%;text-align:left;cursor:pointer" onClick=${()=>setPage('profile')}><${Av} src=${pp(u).photo} s=${48}/><div style="flex:1"><b style="font-size:17px">${u.name||u.phone}</b><div class="lbl">${u.role=='farmer'?L('Farmer','Mkulima'):L('Pastoralist','Mfugaji')} · ${u.phone}</div></div><${Ic} n="chev" s=${18}/></button>
 <div class="card"><${Row} i="ai" t=${L('AgriGuide Memory','Kumbukumbu ya AgriGuide')} s=${L('What Agri AI remembers, in groups','Anachokumbuka Agri AI, kwa vikundi')} on=${()=>setPage('memory')}/><${Row} i="sliders" t=${L('Settings','Mipangilio')} s=${L('Permissions, notifications, language and privacy','Ruhusa, arifa, lugha na faragha')} on=${()=>setPage('settings')}/><${Row} i="help" t=${L('Help','Msaada')} s=${L('Guides and answers','Maelekezo na majibu')} on=${()=>setPage('help')}/><${Row} i="info" t=${L('About','Kuhusu')} on=${()=>setPage('about')}/><${Row} i="out" t=${L('Log out','Toka')} on=${out}/></div>
 ${page=='profile'&&html`<${Profile} u=${u} reload=${reload} onClose=${()=>setPage(null)}/>`}${page=='memory'&&html`<${MemoryPage} u=${u} onClose=${()=>setPage(null)}/>`}${page=='settings'&&html`<${Settings} u=${u} setLang=${setLang} out=${out} reload=${reload} onClose=${()=>setPage(null)}/>`}${(page=='help'||page=='about')&&html`<${Info} kind=${page} role=${u.role} onClose=${()=>setPage(null)}/>`}</div>`}
