// Checks firestore.rules against the Firebase emulator. Run with: npm install && npm test (needs Java 11+).
import {initializeTestEnvironment,assertSucceeds,assertFails} from '@firebase/rules-unit-testing';
import fs from 'node:fs';
const env=await initializeTestEnvironment({projectId:'wbc-test',firestore:{rules:fs.readFileSync(new URL('./firestore.rules',import.meta.url),'utf8'),host:'127.0.0.1',port:8085}});
const as=(uid,email,verified=true)=>env.authenticatedContext(uid,{email,email_verified:verified}).firestore();
const anon=env.unauthenticatedContext().firestore();
let pass=0,fail=0;const t=async(name,p,expectOk)=>{try{await (expectOk?assertSucceeds(p):assertFails(p));pass++;console.log('ok  ',name)}catch(e){fail++;console.log('FAIL',name,'-',String(e.message).split('\n')[0])}};
const st={date:'2026-12-22',rate:.12,mand:250,social:50,penalty:25,cap:2.5,approvals:2,deadline:'2027-11-30',opened:{},closed:{}};
const cha=as('cha','cha@x.com'),kz=as('kz','kz@x.com'),bob=as('bob','bob@x.com'),tre=as('tre','tre@x.com'),evil=as('evil','evil@x.com'),unv=as('unv','bob@x.com',false),kzUnv=as('kz2','kz@x.com',false);
const setupBatch=(db,email,mid)=>{const b=db.batch();b.set(db.doc('meta/state'),st);b.set(db.doc('members/'+mid),{name:'X',email,roles:['member','admin','committee']});b.set(db.doc('access/'+email),{mid,roles:['member','admin','committee'],active:true});return b.commit()};

// ---- before the group exists ----
await t('signed-out cannot read group settings',anon.doc('meta/state').get(),false);
await t('unverified cannot read group settings',unv.doc('meta/state').get(),false);
await t('confirmed stranger cannot read group settings',evil.doc('meta/state').get(),false);
await t('founder can check whether the group exists',kz.doc('meta/state').get(),true);
await t('confirmed stranger cannot set up the group (full atomic setup)',setupBatch(evil,'evil@x.com','e1'),false);
await t('confirmed stranger cannot create group settings alone',evil.doc('meta/state').set(st),false);
await t('founder cannot create group settings alone (must be atomic)',kz.doc('meta/state').set(st),false);
await t('founder cannot create own member-list entry alone',kz.doc('access/kz@x.com').set({mid:'m1',roles:['member','admin'],active:true}),false);
await t('unconfirmed founder email cannot set up',setupBatch(kzUnv,'kz@x.com','m1'),false);
await t('founder sets up the group in one atomic step',setupBatch(kz,'kz@x.com','m1'),true);
// ---- after setup ----
await t('second setup is refused, even for the founder',setupBatch(kz,'kz@x.com','m9'),false);
await t('confirmed stranger still cannot read group settings',evil.doc('meta/state').get(),false);
await t('stranger cannot add themselves to member list',evil.doc('access/evil@x.com').set({mid:'e',roles:['member','admin'],active:true}),false);
await t('stranger cannot read members',evil.collection('members').get(),false);
await t('stranger cannot read ledger',evil.collection('txns').get(),false);
await t('stranger can check own member-list entry',evil.doc('access/evil@x.com').get(),true);
await t("stranger cannot read someone else's member-list entry",evil.doc('access/kz@x.com').get(),false);
// admin adds members (atomic batch, as the app does)
{const b=kz.batch();b.set(kz.doc('members/m2'),{name:'Bob',email:'bob@x.com',roles:['member']});b.set(kz.doc('access/bob@x.com'),{mid:'m2',roles:['member'],active:true});await t('admin adds member and member-list entry together',b.commit(),true)}
{const b=kz.batch();b.set(kz.doc('members/m5'),{name:'Cha',email:'cha@x.com',roles:['member','chair']});b.set(kz.doc('access/cha@x.com'),{mid:'m5',roles:['member','chair'],active:true});await b.commit()}
{const b=kz.batch();b.set(kz.doc('members/m3'),{name:'Tre',email:'tre@x.com',roles:['member','treasurer']});b.set(kz.doc('access/tre@x.com'),{mid:'m3',roles:['member','treasurer'],active:true});await b.commit()}
await t('admin cannot change own roles',kz.doc('access/kz@x.com').update({roles:['member']}),false);
await t('admin cannot delete a member-list entry',kz.doc('access/bob@x.com').delete(),false);
await t('admin cannot delete a member record',kz.doc('members/m2').delete(),false);
await t('unverified Bob cannot read',unv.collection('members').get(),false);
// member
await t('member reads group settings',bob.doc('meta/state').get(),true);
await t('member reads members',bob.collection('members').get(),true);
await t('member reads ledger',bob.collection('txns').get(),true);
await t('member requests own loan',bob.doc('loans/l1').set({mid:'m2',amount:500,status:'pending',approvals:[]}),true);
await t('member cannot request a loan that is already approved by someone',bob.doc('loans/l1b').set({mid:'m2',amount:500,status:'pending',approvals:['m1']}),false);
await t('member cannot request loan for someone else',bob.doc('loans/l2').set({mid:'m3',amount:500,status:'pending'}),false);
await t('member cannot create an approved loan',bob.doc('loans/l3').set({mid:'m2',amount:500,status:'approved'}),false);
await t('member cannot approve a loan',bob.doc('loans/l1').update({approvals:['m2'],status:'pending'}),false);
await t('member sends own intention',bob.doc('intentions/i1').set({mid:'m2',total:300,status:'submitted'}),true);
await t('member cannot write ledger',bob.doc('txns/x1').set({type:'XSAV',mid:'m2',amt:9999}),false);
await t('member cannot change settings',bob.doc('meta/state').update({rate:0}),false);
await t('member cannot give self admin',bob.doc('access/bob@x.com').update({roles:['member','admin']}),false);
await t('member cannot edit own member record',bob.doc('members/m2').update({roles:['admin']}),false);
// officer: ledger entries are signed, and never by hand for yourself
await t('treasurer writes a signed ledger entry for a member',tre.doc('txns/x2').set({type:'SAV',mid:'m2',amt:250,by:'m3'}),true);
await t('treasurer cannot write an unsigned entry',tre.doc('txns/x2b').set({type:'SAV',mid:'m2',amt:250}),false);
await t("treasurer cannot sign an entry as someone else",tre.doc('txns/x2c').set({type:'SAV',mid:'m2',amt:250,by:'m1'}),false);
await t('treasurer cannot write own savings entry by hand',tre.doc('txns/x3').set({type:'XSAV',mid:'m3',amt:9999,by:'m3'}),false);
await t("treasurer cannot write 'system' entries outside the monthly update",tre.doc('txns/x4').set({type:'A80',mid:'m3',amt:50,by:'system'}),false);
// officer: the group record and monthly-update entries are server-only (review: forged lock, moved date)
await t('treasurer cannot change the interest rate',tre.doc('meta/state').update({rate:0.01}),false);
await t('treasurer cannot set a monthly-update lock',tre.doc('meta/state').update({lock:{by:'m3',until:9e12}}),false);
await t('treasurer cannot move the records date forward',tre.doc('meta/state').update({date:'2027-03-01'}),false);
await t('treasurer cannot rewind the records date',tre.doc('meta/state').update({date:'2026-01-01'}),false);
await t('admin cannot change the group record either',kz.doc('meta/state').update({date:'2027-01-06',closed:{'2027-01':'2027-01-06'}}),false);
await t("treasurer cannot write 'system' entries for a member",tre.doc('txns/j1').set({type:'A80',mid:'m2',amt:5,by:'system'}),false);
await t("treasurer cannot write 'system' entries for themselves",tre.doc('txns/j2').set({type:'A80',mid:'m3',amt:50,by:'system'}),false);
// officer: intentions
await t('treasurer confirms a member payment',tre.doc('intentions/i1').update({status:'verified',received:300,verifiedBy:'m3',verifiedAt:'2026-12-23'}),true);
await tre.doc('intentions/i2').set({mid:'m3',total:300,status:'submitted'});
await t('treasurer cannot confirm own payment',tre.doc('intentions/i2').update({status:'verified',received:300,verifiedBy:'m3',verifiedAt:'2026-12-23'}),false);
await t('admin confirms the treasurer payment',kz.doc('intentions/i2').update({status:'verified',received:300,verifiedBy:'m1',verifiedAt:'2026-12-23'}),true);
// officer: loans
await tre.doc('loans/lt').set({mid:'m3',amount:300,status:'pending',approvals:[]});
await t('treasurer cannot approve own loan',tre.doc('loans/lt').update({approvals:['m3'],status:'pending'}),false);
await t('admin approves the treasurer loan (1 of 2)',kz.doc('loans/lt').update({approvals:['m1'],status:'pending'}),true);
await t("one approval cannot mark a loan approved",kz.doc('loans/l1').update({approvals:['m1'],status:'approved'}),false);
await t("an officer cannot add someone else's approval",kz.doc('loans/l1').update({approvals:['m1','m3'],status:'approved'}),false);
await kz.doc('loans/l1').update({approvals:['m1'],status:'pending'});
await t('second approval marks the loan approved',tre.doc('loans/l1').update({approvals:['m1','m3'],status:'approved'}),true);
await t('treasurer pays out a member loan',tre.doc('loans/l1').update({status:'active',disbursedAt:'2026-12-23',lastCharged:'2027-01'}),true);
await t('officer cannot change a loan amount',kz.doc('loans/l1').update({amount:9}),false);
await t('officers cannot stamp lastCharged (server-only)',kz.doc('loans/l1').update({lastCharged:'2027-02'}),false);
await t('chair gives the second approval to the treasurer loan',cha.doc('loans/lt').update({approvals:['m1','m5'],status:'approved'}),true);
await t('treasurer cannot pay out own loan',tre.doc('loans/lt').update({status:'active',disbursedAt:'2026-12-23',lastCharged:'2027-01'}),false);
await t('treasurer closes a fully repaid member loan',tre.doc('loans/l1').update({status:'closed',closedAt:'2027-01-05'}),true);
// deletes and edits
await t('nobody deletes ledger entries',kz.doc('txns/x2').delete(),false);
await t('nobody edits ledger entries',kz.doc('txns/x2').update({amt:1}),false);
await t('nobody deletes loans',kz.doc('loans/l1').delete(),false);
await t('nobody deletes group settings',kz.doc('meta/state').delete(),false);
await t('admin promotes a member',kz.doc('access/bob@x.com').set({mid:'m2',roles:['member','committee']},{merge:true}),true);
await bob.doc('loans/l5').set({mid:'m2',amount:100,status:'pending',approvals:[]});
await t('promoted member cannot approve own loan',bob.doc('loans/l5').update({approvals:['m2'],status:'pending'}),false);
await cha.doc('loans/l6').set({mid:'m5',amount:100,status:'pending',approvals:[]});
await t("promoted member approves someone else's loan",bob.doc('loans/l6').update({approvals:['m2'],status:'pending'}),true);
// switching access off instead of deleting
await t('admin switches off a member\'s access',kz.doc('access/bob@x.com').update({active:false}),true);
await t('switched-off member cannot read',bob.collection('members').get(),false);
await t('switched-off member cannot request loans',bob.doc('loans/l4').set({mid:'m2',amount:100,status:'pending',approvals:[]}),false);
await t('admin switches access back on',kz.doc('access/bob@x.com').update({active:true}),true);
await t('member can read again',bob.collection('members').get(),true);
console.log(`\n${pass} passed, ${fail} failed`);await env.cleanup();process.exit(fail?1:0);
