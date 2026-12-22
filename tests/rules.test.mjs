import {initializeTestEnvironment,assertSucceeds,assertFails} from '@firebase/rules-unit-testing';
import fs from 'node:fs';
const env=await initializeTestEnvironment({projectId:'wbc-test',firestore:{rules:fs.readFileSync(new URL('../firestore.rules', import.meta.url),'utf8'),host:'127.0.0.1',port:8085}});
const as=(uid,email,verified=true)=>env.authenticatedContext(uid,{email,email_verified:verified}).firestore();
const anon=env.unauthenticatedContext().firestore();
let pass=0,fail=0;const t=async(name,p,expectOk)=>{try{await (expectOk?assertSucceeds(p):assertFails(p));pass++;console.log('ok  ',name)}catch(e){fail++;console.log('FAIL',name,'-',e.message.split('\n')[0])}};
const st={date:'2026-12-22',rate:.12,mand:250,social:50,penalty:25,cap:2.5,approvals:2,deadline:'2027-11-30',opened:{},closed:{}};
const kz=as('kz','kz@x.com'),bob=as('bob','bob@x.com'),tre=as('tre','tre@x.com'),evil=as('evil','evil@x.com'),unv=as('unv','bob@x.com',false);

// before setup
await t('unverified cannot read group settings',unv.doc('meta/state').get(),false);
await t('signed-out cannot read',anon.doc('meta/state').get(),false);
const b=kz.batch();b.set(kz.doc('meta/state'),st);b.set(kz.doc('members/m1'),{name:'KZ',email:'kz@x.com',roles:['member','admin','committee']});b.set(kz.doc('access/kz@x.com'),{mid:'m1',roles:['member','admin','committee']});
await t('first admin sets up the group',b.commit(),true);
await t('second person cannot re-create group',evil.doc('meta/state').set(st),false);
await t('stranger cannot add themselves to member list',evil.doc('access/evil@x.com').set({mid:'e',roles:['member','admin']}),false);
await t('stranger cannot read members',evil.collection('members').get(),false);
await t('stranger cannot read ledger',evil.collection('txns').get(),false);
await t('stranger can check own access entry',evil.doc('access/evil@x.com').get(),true);
await t('stranger cannot read someone else\'s access entry',evil.doc('access/kz@x.com').get(),false);
// admin adds members
await t('admin adds member',kz.doc('members/m2').set({name:'Bob',email:'bob@x.com',roles:['member']}),true);
await t('admin adds access for member',kz.doc('access/bob@x.com').set({mid:'m2',roles:['member']}),true);
await kz.doc('members/m3').set({name:'Tre',email:'tre@x.com',roles:['member','treasurer']});await kz.doc('access/tre@x.com').set({mid:'m3',roles:['member','treasurer']});
await t('admin cannot change own roles',kz.doc('access/kz@x.com').update({roles:['member']}),false);
await t('unverified Bob cannot read',unv.collection('members').get(),false);
// member
await t('member reads members',bob.collection('members').get(),true);
await t('member reads ledger',bob.collection('txns').get(),true);
await t('member requests own loan',bob.doc('loans/l1').set({mid:'m2',amount:500,status:'pending'}),true);
await t('member cannot request loan for someone else',bob.doc('loans/l2').set({mid:'m3',amount:500,status:'pending'}),false);
await t('member cannot create an approved loan',bob.doc('loans/l3').set({mid:'m2',amount:500,status:'approved'}),false);
await t('member cannot approve a loan',bob.doc('loans/l1').update({status:'approved'}),false);
await t('member sends own intention',bob.doc('intentions/i1').set({mid:'m2',total:300,status:'submitted'}),true);
await t('member cannot write ledger',bob.doc('txns/x1').set({type:'XSAV',mid:'m2',amt:9999}),false);
await t('member cannot change settings',bob.doc('meta/state').update({rate:0}),false);
await t('member cannot give self admin',bob.doc('access/bob@x.com').update({roles:['member','admin']}),false);
await t('member cannot edit own member record',bob.doc('members/m2').update({roles:['admin']}),false);
// officer
await t('treasurer writes ledger',tre.doc('txns/x2').set({type:'SAV',mid:'m2',amt:250}),true);
await t('treasurer confirms intention',tre.doc('intentions/i1').update({status:'verified'}),true);
await t('treasurer runs monthly update',tre.doc('meta/state').update({date:'2027-01-06'}),true);
await t('nobody deletes ledger entries',kz.doc('txns/x2').delete(),false);
await t('nobody edits ledger entries',kz.doc('txns/x2').update({amt:1}),false);
await t('nobody deletes loans',kz.doc('loans/l1').delete(),false);
await t('admin promotes a member',kz.doc('access/bob@x.com').set({mid:'m2',roles:['member','committee']},{merge:true}),true);
await t('promoted member can now approve loans',bob.doc('loans/l1').update({status:'approved'}),true);
console.log(`\n${pass} passed, ${fail} failed`);await env.cleanup();process.exit(fail?1:0);
