// Fails if app code copied into apps-script/Code.gs no longer matches index.html.
// Run from the repository folder: node tests/check-script-sync.mjs
// Fix: copy the named block from index.html into Code.gs between its markers, then paste Code.gs into Apps Script.
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const gs=fs.readFileSync(new URL('../apps-script/Code.gs',import.meta.url),'utf8');
const between=(s,a,b,skip)=>{let i=s.indexOf(a);if(i<0)throw new Error('start not found: '+a);if(skip)i+=a.length;const j=s.indexOf(b,i);if(j<0)throw new Error('end not found: '+b);return s.slice(i,j).replace(/\n+$/,'')};
const source={
 helpers:()=>between(html,'const K=n=>','\nconst ROLES='),
 writes:()=>between(html,'/* ---------- writes: one queue','/* ---------- ledger maths ---------- */'),
 ledger:()=>between(html,'/* ---------- ledger maths ---------- */','/* ---------- monthly jobs ---------- */'),
 jobs:()=>between(html,'function openWindow(date)','\nasync function advance('),
 export:()=>between(html,'/* Rows for the Excel export:','\nfunction vConst(){')};
const names=[...gs.matchAll(/\/\/ >>> COPIED FROM index\.html: (\w+)\n/g)].map(m=>m[1]);
if(!names.length)throw new Error('no copied blocks found in Code.gs');
let bad=0;
for(const name of names){
 const copy=between(gs,'// >>> COPIED FROM index.html: '+name+'\n','\n// <<< END '+name,true);
 if(copy===source[name]())console.log('in sync:',name);else{bad++;console.log('OUT OF SYNC:',name)}}
process.exit(bad?1:0);
