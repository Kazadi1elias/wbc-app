/**
 * Wealth Builders Circle: the group's server script (Google Apps Script, free).
 *
 * Every morning between 07:00 and 08:00 (Lusaka time) it runs the monthly update that the app used to run on
 * officers' phones:
 *   - on each 22nd: charges 12% interest on loan balances and opens the payment window;
 *   - on each 6th: closes the window, records defaults and penalties, and shares the month's interest 80/20;
 *   - and moves the records date to today, and re-opens the app for changes until the next job day starts.
 * Everything is saved in ONE atomic commit, which Firestore refuses if the group record changed since it was read,
 * so an update can never be half-saved or run twice.
 *
 * It uses this Google account's access to the Firebase project (owner, or the "Cloud Datastore User" role), which
 * isn't bound by the app's security rules. That is why the rules can stop every phone, officers included, from
 * writing the group record or monthly-update entries.
 *
 * Setup: see SETUP.md in this folder.
 * The app code below is copied from index.html; tests/check-script-sync.mjs fails if the copies drift apart.
 */

// ===== Settings: fill these in =====
var CONFIG = {
  PROJECT_ID: 'your-firebase-project-id',          // Firebase console > Project settings > Project ID
  TIME_ZONE: 'Africa/Lusaka'
};

// ===== Entry points =====

/** Run once by hand: installs the daily run (07:00 to 08:00). */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyRun') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyRun').timeBased().everyDays(1).atHour(7).inTimezone(CONFIG.TIME_ZONE).create();
  Logger.log('Daily run installed for 07:00-08:00 ' + CONFIG.TIME_ZONE);
}

/** The daily job (installed by installDailyTrigger). */
function dailyRun() {
  runMonthlyUpdate(false);
}

/** Run by hand to see what the next update would write, without saving anything. */
function previewMonthlyUpdate() {
  runMonthlyUpdate(true);
}

/** Brings the records up to today: runs every 22nd and 6th job that is due, then saves it all in one commit. */
function runMonthlyUpdate(dryRun) {
  var data = loadAll(), t = today();
  useData(data);
  if (!S.st.date || S.st.date >= t) { Logger.log('Records are already up to ' + S.st.date + '. Nothing to do.'); return null; }
  writes = [];
  var from = S.st.date, d = from, ran = [];
  while (d < t) {
    d = addDays(d, 1); S.st.date = d;
    if (day(d) === 22) { openWindow(d); ran.push('22nd job on ' + d); }
    if (day(d) === 6) { closeWindow(d); ran.push('6th job on ' + d); }
  }
  // Re-open the app for changes until midnight before the next job day (22nd or 6th).
  saveState({ date: t, writableUntil: nextJobStart(t) });
  var summary = 'Update from ' + from + ' to ' + t + ': ' + (ran.length ? ran.join(', ') : 'no monthly jobs due, date moved on') + '; ' + writes.length + ' writes.';
  if (dryRun) { Logger.log('DRY RUN, nothing saved. ' + summary); writes.forEach(function (w) { Logger.log(JSON.stringify(w)); }); return summary; }
  commit(writes, data.stateUpdateTime);
  Logger.log('Saved. ' + summary);
  return summary;
}

/** Midnight (Lusaka) at the start of the next 22nd or 6th after day t: from then until that morning's update has run,
 *  the security rules refuse changes from the app, so the update always works from records nobody is changing. */
function nextJobStart(t) {
  var d = t;
  do { d = addDays(d, 1); } while (day(d) !== 22 && day(d) !== 6);
  return new Date(d + 'T00:00:00+02:00').toISOString();
}

// ===== Firestore (REST, using this Google account's access) =====
function base() { return 'https://firestore.googleapis.com/v1/projects/' + CONFIG.PROJECT_ID + '/databases/(default)/documents'; }
function docName(path) { return 'projects/' + CONFIG.PROJECT_ID + '/databases/(default)/documents/' + path; }
function headers() { return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'x-goog-user-project': CONFIG.PROJECT_ID }; }
function fsValue(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) { var o = {}, f = v.mapValue.fields || {}; for (var k in f) o[k] = fsValue(f[k]); return o; }
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fsValue);
  return null;
}
function toValue(x) {
  if (x === null) return { nullValue: null };
  if (typeof x === 'string') return { stringValue: x };
  if (typeof x === 'boolean') return { booleanValue: x };
  if (typeof x === 'number') return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (Array.isArray(x)) return { arrayValue: { values: x.filter(function (v) { return v !== undefined; }).map(toValue) } };
  return { mapValue: { fields: toFields(x) } };
}
function toFields(o) {
  var f = {};
  Object.keys(o).forEach(function (k) {
    if (o[k] === undefined) return;
    f[k] = k === 'writableUntil' && typeof o[k] === 'string' ? { timestampValue: o[k] } : toValue(o[k]);   // the rules compare it with the server clock
  });
  return f;
}
function request(method, url, body) {
  var opt = { method: method, headers: headers(), muteHttpExceptions: true, contentType: 'application/json' };
  if (body) opt.payload = JSON.stringify(body);
  var r = UrlFetchApp.fetch(url, opt), code = r.getResponseCode();
  if (code === 404 && method === 'get') return null;
  if (code !== 200) throw new Error('Firestore said ' + code + ' for ' + url.replace(base(), '') + ': ' + r.getContentText().slice(0, 400));
  return JSON.parse(r.getContentText());
}
function list(coll) {
  var out = [], token = '';
  do {
    var j = request('get', base() + '/' + coll + '?pageSize=300' + (token ? '&pageToken=' + encodeURIComponent(token) : '')) || {};
    (j.documents || []).forEach(function (d) {
      var o = fsValue({ mapValue: { fields: d.fields || {} } }); o.id = d.name.split('/').pop(); out.push(o);
    });
    token = j.nextPageToken || '';
  } while (token);
  return out;
}
function loadAll() {
  var state = request('get', base() + '/meta/state');
  if (!state) throw new Error('No group found in project ' + CONFIG.PROJECT_ID + ' (meta/state is missing).');
  return { st: fsValue({ mapValue: { fields: state.fields || {} } }), stateUpdateTime: state.updateTime,
    members: list('members'), loans: list('loans'), intents: list('intentions'), txns: list('txns') };
}
/** One atomic commit. The group record must be exactly as it was read (updateTime), or nothing is saved. */
function commit(ws, stateUpdateTime) {
  if (ws.length > 490) throw new Error('This update has ' + ws.length + ' writes, more than one commit can hold.');
  var out = ws.map(function (w) {
    var x = { update: { name: docName(w.path), fields: toFields(w.data) } };
    if (w.kind === 'update') { x.updateMask = { fieldPaths: Object.keys(w.data) }; x.currentDocument = { exists: true }; }
    if (w.path === 'meta/state') x.currentDocument = { updateTime: stateUpdateTime };
    return x;
  });
  return request('post', base() + ':commit', { writes: out });
}

// The app's write helpers record into this list instead of writing straight away.
var writes = [];
function ref(path) {
  return {
    set: function (data) { writes.push({ kind: 'set', path: path, data: JSON.parse(JSON.stringify(data)) }); return Promise.resolve(); },
    update: function (data) { writes.push({ kind: 'update', path: path, data: JSON.parse(JSON.stringify(data)) }); return Promise.resolve(); }
  };
}

// ===== App code (copied from index.html; do not edit here) =====
var crypto = {};                 // no browser crypto here: the app's id helper falls back to time + random
var S = { st: null, members: [], loans: [], intents: [], txns: [] };
var me = null, pending = 0, busy = false, incoming = {};
var db = { doc: ref, collection: function (c) { return { doc: function (id) { return ref(c + '/' + id); } }; } };
function render() {}
function saveErr(e) { return String(e && e.message || e); }
function toast(m) { Logger.log(m); }
function useData(d) { S.st = d.st; S.members = d.members; S.loans = d.loans; S.intents = d.intents; S.txns = d.txns; }
function today() { return Utilities.formatDate(new Date(), CONFIG.TIME_ZONE, 'yyyy-MM-dd'); }
var todayStr = today;
var nm = function (id) { return (S.members.find(function (m) { return m.id === id; }) || {}).name || 'Unknown'; };
var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
var kindLbl = { save: 'Savings', loan: 'Loan repayment' };
var stLbl = { pending: 'Waiting for approval', approved: 'Approved, waiting for payout', active: 'Active', closed: 'Repaid', rejected: 'Declined' };
// >>> COPIED FROM index.html: helpers
const K=n=>{const v=Math.round(((n||0)+Number.EPSILON)*100)/100;return (v<0?'-K':'K')+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})};
const pd=s=>{const[y,m,d]=s.split('-').map(Number);return new Date(Date.UTC(y,m-1,d))};
const fd=d=>d.toISOString().slice(0,10);
const addDays=(s,n)=>{const d=pd(s);d.setUTCDate(d.getUTCDate()+n);return fd(d)};
const mk=(y,m)=>y+'-'+String(m).padStart(2,'0');
const mAdd=(k,n)=>{let[y,m]=k.split('-').map(Number);m+=n;while(m>12){m-=12;y++}while(m<1){m+=12;y--}return mk(y,m)};
const mOf=s=>s.slice(0,7),day=s=>+s.slice(8,10);
const MN=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const mName=k=>k?MN[+k.slice(5,7)-1]+' '+k.slice(0,4):'';
const dName=s=>s?day(s)+' '+MN[+s.slice(5,7)-1]+' '+s.slice(0,4):'';
const rid=()=>(crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2)).replace(/-/g,'').slice(0,16);
let ctr=0;const stamp=()=>Date.now()*1000+(ctr++%1000);
function win(s){const d=day(s),M=mOf(s);if(d>=22)return{open:true,month:mAdd(M,1),closes:mAdd(M,1)+'-05'};if(d<=5)return{open:true,month:M,closes:M+'-05'};return{open:false,month:mAdd(M,1),opens:M+'-22'}}
const LBL={REG:'Registration fee',SAV:'Mandatory savings',XSAV:'Extra savings',SOC:'Social contribution',SOCX:'Social fund expense',PEN:'Penalty charged',PENP:'Penalty paid',DEF:'Missed K300 (default)',DISB:'Loan paid out',INT:'Interest charged (12%)',INTP:'Interest paid',PRIN:'Principal repaid',A80:'80% savings share (provisional)',A20:'20% borrower share (provisional)'};
// <<< END helpers
// >>> COPIED FROM index.html: writes
/* ---------- writes: one queue, applied locally first ---------- */
let q=Promise.resolve();
let jobMode=false;
function W(fn){if(jobMode){fn();return q}pending++;q=q.then(fn).catch(e=>toast(saveErr(e),1)).finally(()=>{pending--;if(!pending)flush()});return q}
/* Live mode: several writes that belong together (a payout, a confirmed payment) are saved as one batch:
   all of them or none. If the batch is refused, the app reloads the records so nothing unsaved stays on screen. */
function atomic(fn){if(!PROD()){fn();return}
 const real=db,bt=real.batch(),bref=p=>{const r=real.doc(p);return{set:(d,o)=>{if(o)bt.set(r,d,o);else bt.set(r,d);return Promise.resolve()},update:d=>{bt.update(r,d);return Promise.resolve()}}};
 db={doc:bref,collection:c=>({doc:id=>bref(c+'/'+id)})};jobMode=true;
 try{fn()}finally{db=real;jobMode=false}
 W(()=>bt.commit().catch(e=>{setTimeout(()=>bootUser(fbUser),1500);throw e}))}
function addTxn(t){const o={id:rid(),ts:stamp(),by:me?me.id:'system',...t};S.txns.push(o);const{id,...data}=o;W(()=>db.collection('txns').doc(id).set(data));return o}
function putDoc(coll,arr,o){arr.push(o);const{id,...data}=o;W(()=>db.collection(coll).doc(id).set(data))}
function upd(coll,obj,fields){Object.assign(obj,fields);W(()=>db.collection(coll).doc(obj.id).update(fields))}
function saveState(fields){Object.assign(S.st,fields);W(()=>db.doc('meta/state').set({...S.st}))}
function flush(){if(pending||busy)return;for(const k in incoming)S[k]=incoming[k];incoming={};render()}
function take(k,v){if(pending||busy){incoming[k]=v}else{S[k]=v;render()}}
// <<< END writes
jobMode = true;                  // app write helper: record each write at once (into the commit list) instead of queueing
// >>> COPIED FROM index.html: ledger
/* ---------- ledger maths ---------- */
const st=()=>S.st;
function txnsSorted(){return S.txns.slice().sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:(a.ts||0)-(b.ts||0))}
function calc(){
 const s=st(),M={},L={},G={cash:0,soc:0,charged:{},collected:{},a80:{},a20:{},defs:{},elig:{},prin:0,int:0,savings:0};
 S.members.forEach(m=>M[m.id]={sav:0,xsav:0,soc:0,savM:{},socM:{},pen:0,penPaid:0,a80:{},a20:{},used20:0,defs:{},bal:0,prin:0,int:0});
 S.loans.forEach(l=>L[l.id]={disb:0,prinPaid:0,ch:{},pd:{}});
 const add=(o,k,a)=>o[k]=(o[k]||0)+a;
 for(const t of txnsSorted()){const m=M[t.mid],l=L[t.ref],a=+t.amt||0,cash=t.src!=='share';
  switch(t.type){
   case'REG':G.cash+=a;break;
   case'SAV':if(m){m.sav+=a;add(m.savM,t.month,a);if(!cash)m.used20+=a}if(cash)G.cash+=a;break;
   case'XSAV':if(m)m.xsav+=a;G.cash+=a;break;
   case'SOC':if(m){m.soc+=a;add(m.socM,t.month,a);if(!cash)m.used20+=a}G.soc+=a;if(cash)G.cash+=a;break;
   case'SOCX':G.soc-=a;G.cash-=a;break;
   case'PEN':if(m)m.pen+=a;break;
   case'PENP':if(m){m.penPaid+=a;if(!cash)m.used20+=a}if(cash)G.cash+=a;break;
   case'DEF':if(m)m.defs[t.month]=a;(G.defs[t.month]=G.defs[t.month]||[]).push(t.mid);break;
   case'DISB':if(l)l.disb+=a;G.cash-=a;break;
   case'INT':if(l)add(l.ch,t.month,a);add(G.charged,t.month,a);break;
   case'INTP':if(l)add(l.pd,t.month,a);add(G.collected,t.month,a);G.cash+=a;break;
   case'PRIN':if(l)l.prinPaid+=a;G.cash+=a;break;
   case'A80':if(m)add(m.a80,t.month,a);add(G.a80,t.month,a);break;
   case'A20':if(m)add(m.a20,t.month,a);add(G.a20,t.month,a);(G.elig[t.month]=G.elig[t.month]||[]).push(t.mid);break;
  }}
 const ratio=k=>G.charged[k]?Math.min(1,(G.collected[k]||0)/G.charged[k]):0;G.ratio=ratio;
 for(const id in L){const l=L[id];l.prin=l.disb-l.prinPaid;l.int=Object.keys(l.ch).reduce((x,k)=>x+l.ch[k]-(l.pd[k]||0),0);if(Math.abs(l.int)<.005)l.int=0;if(Math.abs(l.prin)<.005)l.prin=0;l.bal=l.prin+l.int}
 S.loans.forEach(l=>{if(l.status==='active'&&M[l.mid]){const x=L[l.id];M[l.mid].prin+=x.prin;M[l.mid].int+=x.int;M[l.mid].bal+=x.bal;G.prin+=x.prin;G.int+=x.int}});
 const sum=o=>Object.values(o).reduce((a,b)=>a+b,0),relOf=o=>Object.keys(o).reduce((x,k)=>x+o[k]*ratio(k),0);
 const closed=Object.keys(s.closed||{}).sort();
 S.members.forEach(mm=>{const m=M[mm.id];m.savings=m.sav+m.xsav;G.savings+=m.savings;m.al80=sum(m.a80);m.al20=sum(m.a20);m.rel80=relOf(m.a80);m.rel20=relOf(m.a20);m.avail20=Math.max(0,m.rel20-m.used20);
  m.penOwed=Math.max(0,m.pen-m.penPaid);m.arrears=[];closed.forEach(k=>{if(k<(mm.joinMonth||'0'))return;const a=Math.max(0,s.mand-(m.savM[k]||0)),b=Math.max(0,s.social-(m.socM[k]||0));if(a+b>.004)m.arrears.push({month:k,sav:a,soc:b})});
  m.arrearsTotal=m.arrears.reduce((x,r)=>x+r.sav+r.soc,0);m.owed=m.arrearsTotal+m.penOwed;m.defCount=Object.keys(m.defs).length;
  const pendAmt=S.loans.filter(l=>l.mid===mm.id&&(l.status==='pending'||l.status==='approved')).reduce((x,l)=>x+l.amount,0);
  m.capRaw=s.cap*m.savings;m.limit=Math.max(0,m.capRaw-m.bal-pendAmt);m.pendAmt=pendAmt;m.overCap=m.bal>m.capRaw+.004&&m.bal>0});
 G.pool=G.cash-G.soc;G.allocTot=sum(G.a80)+sum(G.a20);G.chargedTot=sum(G.charged);G.collectedTot=sum(G.collected);
 G.releasedTot=Object.keys(G.a80).concat(Object.keys(G.a20)).filter((k,i,a)=>a.indexOf(k)===i).reduce((x,k)=>x+((G.a80[k]||0)+(G.a20[k]||0))*ratio(k),0);
 return{M,L,G};
}
function split(total,weights){const ids=Object.keys(weights).filter(k=>weights[k]>0),T=ids.reduce((a,k)=>a+weights[k],0),out={};if(!T)return out;const c=Math.round(total*100);const b=ids.map(k=>{const v=c*weights[k]/T;return{k,c:Math.floor(v),f:v-Math.floor(v)}});let r=c-b.reduce((a,x)=>a+x.c,0);b.sort((x,y)=>y.f-x.f);for(let i=0;i<r;i++)b[i%b.length].c++;b.forEach(x=>out[x.k]=x.c/100);return out}
// <<< END ledger
// >>> COPIED FROM index.html: jobs
function openWindow(date){const Wm=mAdd(mOf(date),1),s=st();if((s.opened||{})[Wm])return;const{L}=calc();
 S.loans.filter(l=>l.status==='active'&&(l.lastCharged||'')<Wm).forEach(l=>{const b=L[l.id].bal;if(b>.004){addTxn({type:'INT',mid:l.mid,ref:l.id,month:Wm,amt:b*s.rate,date,by:'system',note:'12% on balance '+K(b)});upd('loans',l,{lastCharged:Wm})}});
 s.opened={...(s.opened||{}),[Wm]:date}}
function closeWindow(date){const Mo=mOf(date),s=st();if((s.closed||{})[Mo])return;
 let c=calc();const defaulters=new Set();
 S.members.filter(m=>m.active!==false&&(m.joinMonth||'')<=Mo).forEach(mm=>{const m=c.M[mm.id],ps=m.savM[Mo]||0,pc=m.socM[Mo]||0;let a=Math.max(0,s.mand-ps),b=Math.max(0,s.social-pc);if(a+b<.005)return;
  defaulters.add(mm.id);addTxn({type:'DEF',mid:mm.id,month:Mo,amt:a+b,date,by:'system',note:'K'+(a+b).toFixed(2)+' of '+mName(Mo)+' contribution missing at close'});addTxn({type:'PEN',mid:mm.id,month:Mo,amt:s.penalty,date,by:'system',note:'Late or missed contribution'});
  let av=m.avail20;const x=Math.min(av,a);if(x>.004){addTxn({type:'SAV',mid:mm.id,month:Mo,amt:x,src:'share',date,by:'system',note:'Covered from 20% share'});av-=x}
  const y=Math.min(av,b);if(y>.004){addTxn({type:'SOC',mid:mm.id,month:Mo,amt:y,src:'share',date,by:'system',note:'Covered from 20% share'});av-=y}
  const z=Math.min(av,s.penalty);if(z>.004){addTxn({type:'PENP',mid:mm.id,month:Mo,amt:z,src:'share',date,by:'system',note:'Covered from 20% share'})}});
 c=calc();const I=c.G.charged[Mo]||0;
 if(I>.004){const elig={},grp=!S.loans.some(l=>(c.L[l.id].ch[Mo]||0)>0);S.loans.forEach(l=>{if((c.L[l.id].ch[Mo]||0)>0)elig[l.mid]=1});
  const p80=I*.8,p20=I*.2;
  const wts={};S.members.forEach(m=>{if((m.joinMonth||'')<=Mo&&m.active!==false){wts[m.id]=c.M[m.id].savings;if(grp)elig[m.id]=1}});
  const s80=split(p80,wts),s20=split(p20,elig),nb=Object.keys(elig).length;
  for(const id in s80)addTxn({type:'A80',mid:id,month:Mo,amt:s80[id],date,by:'system',note:'Share of '+mName(Mo)+' 80% pool '+K(p80)});
  for(const id in s20)addTxn({type:'A20',mid:id,month:Mo,amt:s20[id],date,by:'system',note:(grp?'No active loans: shared by all '+nb+' members':'1 of '+nb+' active borrowers')+', 20% pool '+K(p20)});}
 s.closed={...(s.closed||{}),[Mo]:date}}
// <<< END jobs
