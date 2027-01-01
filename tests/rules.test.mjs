// Checks firestore.rules against the Firebase emulator. Run with: npm install && npm test (needs Java 11+).
// Dates the app writes must be "today in Lusaka" by the server clock, so the cases below build them from the real
// current time. Cases that only apply on some days of the month (first interest at payout: 6th to 21st) say so.
import {initializeTestEnvironment,assertSucceeds,assertFails} from '@firebase/rules-unit-testing';
import fs from 'node:fs';
const env=await initializeTestEnvironment({projectId:'demo-wbc-test',firestore:{rules:fs.readFileSync(new URL('./firestore.rules',import.meta.url),'utf8'),host:'127.0.0.1',port:8085}});
const as=(uid,email,verified=true)=>env.authenticatedContext(uid,{email,email_verified:verified}).firestore();
const anon=env.unauthenticatedContext().firestore();
let pass=0,fail=0;const t=async(name,p,expectOk)=>{try{await (expectOk?assertSucceeds(p):assertFails(p));pass++;console.log('ok  ',name)}catch(e){fail++;console.log('FAIL',name,'-',String(e.message).split('\n')[0])}};

// Today and the payment window's month in Lusaka (UTC+2)
const L=new Date(Date.now()+2*3600e3),Y=L.getUTCFullYear(),M=L.getUTCMonth()+1,D=L.getUTCDate(),p2=n=>String(n).padStart(2,'0');
const TODAY=`${Y}-${p2(M)}-${p2(D)}`;
const ym=i=>`${Math.floor((i-1)/12)}-${p2((i-1)%12+1)}`;
const WIN=ym(Y*12+M+(D>5?1:0));                       // this month up to the 5th, next month from the 6th
const YESTERDAY=new Date(Date.UTC(Y,M-1,D-1)).toISOString().slice(0,10);
const FAR=ym(Y*12+M+40);
console.log(`today in Lusaka ${TODAY}, window month ${WIN}`);

const st={date:TODAY,rate:.12,mand:250,social:50,penalty:25,cap:2.5,approvals:2,deadline:'2027-11-30',opened:{},closed:{}};
const cha=as('cha','cha@x.com'),kz=as('kz','kz@x.com'),bob=as('bob','bob@x.com'),tre=as('tre','tre@x.com'),evil=as('evil','evil@x.com'),unv=as('unv','bob@x.com',false),kzUnv=as('kz2','kz@x.com',false);
const setupBatch=(db,email,mid)=>{const b=db.batch();b.set(db.doc('meta/state'),st);b.set(db.doc('members/'+mid),{name:'X',email,roles:['member','admin','committee']});b.set(db.doc('access/'+email),{mid,roles:['member','admin','committee'],active:true});return b.commit()};
const addMember=async(mid,email,roles)=>{const b=kz.batch();b.set(kz.doc('members/'+mid),{name:mid,email,roles});b.set(kz.doc('access/'+email),{mid,roles,active:true});await b.commit()};
const entry=(o)=>({date:TODAY,by:'m3',...o});      // a ledger entry written by the treasurer (m3) today
const setState=async(fields)=>env.withSecurityRulesDisabled(async c=>{await c.firestore().doc('meta/state').update(fields)});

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
{const b=kz.batch();b.set(kz.doc('members/m2'),{name:'Bob',email:'bob@x.com',roles:['member']});b.set(kz.doc('access/bob@x.com'),{mid:'m2',roles:['member'],active:true});await t('admin adds member and member-list entry together',b.commit(),true)}
await addMember('m5','cha@x.com',['member','chair']);
await addMember('m3','tre@x.com',['member','treasurer']);
await t('admin cannot change own roles',kz.doc('access/kz@x.com').update({roles:['member']}),false);
await t('admin cannot delete a member-list entry',kz.doc('access/bob@x.com').delete(),false);
await t('admin cannot delete a member record',kz.doc('members/m2').delete(),false);
await t('unverified Bob cannot read',unv.collection('members').get(),false);

// ---- member ----
await t('member reads group settings',bob.doc('meta/state').get(),true);
await t('member reads members',bob.collection('members').get(),true);
await t('member reads ledger',bob.collection('txns').get(),true);
await t('member requests own loan (dated today)',bob.doc('loans/l1').set({mid:'m2',amount:500,status:'pending',approvals:[],date:TODAY}),true);
await t('member cannot back-date a loan request',bob.doc('loans/l1x').set({mid:'m2',amount:500,status:'pending',approvals:[],date:YESTERDAY}),false);
await t('member cannot request a loan that is already approved by someone',bob.doc('loans/l1b').set({mid:'m2',amount:500,status:'pending',approvals:['m1'],date:TODAY}),false);
await t('member cannot request loan for someone else',bob.doc('loans/l2').set({mid:'m3',amount:500,status:'pending',approvals:[],date:TODAY}),false);
await t('member cannot create an approved loan',bob.doc('loans/l3').set({mid:'m2',amount:500,status:'approved',approvals:[],date:TODAY}),false);
await t('member cannot approve a loan',bob.doc('loans/l1').update({approvals:['m2'],status:'pending'}),false);
// an intention is sent together with its lock (one waiting intention per member per kind)
const sendI=(db,id,d,lockAs)=>{const b=db.batch();b.set(db.doc('intentions/'+id),{kind:'save',status:'submitted',date:TODAY,...d});if(lockAs!==null)b.set(db.doc('intentLocks/'+(lockAs||(d.mid+'_'+(d.kind||'save')))),{id,kind:d.kind||'save'});return b.commit()};
await t('member sends own intention with its lock',sendI(bob,'i1',{mid:'m2',total:300}),true);
await t('member cannot send a second savings intention while one is waiting',sendI(bob,'i1b',{mid:'m2',total:300}),false);
await t('...nor without taking the lock',bob.doc('intentions/i1c').set({mid:'m2',kind:'save',total:300,status:'submitted',date:TODAY}),false);
await t('member can have a loan repayment waiting alongside savings',sendI(bob,'i1r',{mid:'m2',kind:'loan',total:100,loan:100}),true);
await t('member cannot take another member\'s lock',sendI(bob,'i1d',{mid:'m2',kind:'save',total:300},'m3_save'),false);
await t('lock must name a new intention of the same kind',bob.doc('intentLocks/m2_loanx').set({id:'i1',kind:'loanx'}),false);
await t('member cannot move their lock',bob.doc('intentLocks/m2_save').update({id:'other'}),false);
await t('member cannot free their own lock',bob.doc('intentLocks/m2_save').delete(),false);
await t('member cannot back-date an intention',sendI(cha,'i1x',{mid:'m5',total:300,date:YESTERDAY}),false);
await t('intention needs a kind',cha.doc('intentions/i1y').set({mid:'m5',total:300,status:'submitted',date:TODAY}),false);
await t('intention amount must be a positive number',sendI(cha,'i1z',{mid:'m5',total:0}),false);
await t('member edits the amount of their waiting intention',bob.doc('intentions/i1').update({extra:100,total:400,editedAt:TODAY}),true);
await t('member cannot mark their own intention received',bob.doc('intentions/i1').update({status:'verified',received:400,verifiedBy:'m2',verifiedAt:TODAY}),false);
await t('member cannot change the month or kind when editing',bob.doc('intentions/i1').update({kind:'loan',editedAt:TODAY}),false);
await t('member cannot back-date an edit',bob.doc('intentions/i1').update({total:450,editedAt:YESTERDAY}),false);
await t('member cannot cancel their own intention',bob.doc('intentions/i1').update({status:'cancelled',cancelledBy:'m2',cancelledAt:TODAY}),false);
await t('member cannot write ledger',bob.doc('txns/x1').set({type:'XSAV',mid:'m2',amt:9999,by:'m2',date:TODAY}),false);
await t('member cannot change settings',bob.doc('meta/state').update({rate:0}),false);
await t('member cannot give self admin',bob.doc('access/bob@x.com').update({roles:['member','admin']}),false);
await t('member cannot edit own member record',bob.doc('members/m2').update({roles:['admin']}),false);
await t('member updates own phone and next of kin',bob.doc('members/m2').update({phone:'0977 123456',kinName:'Mary Banda',kinRel:'Sister',kinPhone:'0966 654321'}),true);
await t('member cannot change own name with next of kin',bob.doc('members/m2').update({kinName:'Mary',name:'Robert'}),false);
await t('member cannot change own email',bob.doc('members/m2').update({email:'other@x.com'}),false);
await t('member cannot mark own invitation fields',bob.doc('members/m2').update({phone:'1',inviteRequested:true}),false);
await t('next of kin must be text',bob.doc('members/m2').update({kinName:{evil:true}}),false);
await t('next of kin name has a length limit',bob.doc('members/m2').update({kinName:'x'.repeat(81)}),false);
await t('member cannot edit another member\'s next of kin',bob.doc('members/m1').update({kinName:'Someone'}),false);
await t('admin can update own next of kin',kz.doc('members/m1').update({kinName:'Bee',kinPhone:'0955 000000'}),true);
await t('admin still cannot change own roles',kz.doc('members/m1').update({roles:['member']}),false);

// ---- the group record and monthly-update entries are server-only ----
await t('treasurer cannot change the interest rate',tre.doc('meta/state').update({rate:0.01}),false);
await t('treasurer cannot set a monthly-update lock',tre.doc('meta/state').update({lock:{by:'m3',until:9e12}}),false);
await t('treasurer cannot move the records date forward',tre.doc('meta/state').update({date:'2099-03-01'}),false);
await t('treasurer cannot rewind the records date',tre.doc('meta/state').update({date:'2026-01-01'}),false);
await t('admin cannot change the group record either',kz.doc('meta/state').update({closed:{'2027-01':'2027-01-06'}}),false);
await t("treasurer cannot write 'system' entries",tre.doc('txns/j1').set(entry({type:'A80',mid:'m2',amt:5,by:'system'})),false);
await t('treasurer cannot write interest shares even signed',tre.doc('txns/j2').set(entry({type:'A80',mid:'m2',amt:5})),false);
await t('treasurer cannot write defaults or penalties',tre.doc('txns/j3').set(entry({type:'PEN',mid:'m2',amt:25})),false);
await t("treasurer cannot write entries 'paid from 20% share'",tre.doc('txns/j4').set(entry({type:'SAV',mid:'m2',amt:250,src:'share'})),false);

// ---- ledger entries: treasurer/admin only, signed, today, never for themselves ----
await t('treasurer records a member savings payment',tre.doc('txns/x2').set(entry({type:'SAV',mid:'m2',amt:250,month:WIN})),true);
await t('registration fee must be K250',tre.doc('txns/reg_m2').set(entry({type:'REG',mid:'m2',amt:1})),false);
await t('registration fee must use the member\'s fee entry (reg_<id>)',tre.doc('txns/x2r').set(entry({type:'REG',mid:'m2',amt:250})),false);
await t('registration fee entry must match its member',tre.doc('txns/reg_m4').set(entry({type:'REG',mid:'m2',amt:250})),false);
await t('treasurer records a late registration fee',tre.doc('txns/reg_m2').set(entry({type:'REG',mid:'m2',amt:250,note:'Registration fee recorded by treasurer'})),true);
await t('a second registration fee for the same member is refused',tre.doc('txns/reg_m2').set(entry({type:'REG',mid:'m2',amt:250})),false);
await t('treasurer cannot record their own registration fee',tre.doc('txns/reg_m3').set(entry({type:'REG',mid:'m3',amt:250})),false);
{const b=kz.batch();b.set(kz.doc('members/m9'),{name:'Nine',email:'nine@x.com',roles:['member']});b.set(kz.doc('access/nine@x.com'),{mid:'m9',roles:['member'],active:true});b.set(kz.doc('txns/reg_m9'),{type:'REG',mid:'m9',amt:250,date:TODAY,by:'m1'});await t('admin adds a member with the fee in one batch',b.commit(),true)}
await t('treasurer cannot back-date an entry',tre.doc('txns/x2b').set(entry({type:'SAV',mid:'m2',amt:250,date:YESTERDAY})),false);
await t('treasurer cannot write an unsigned entry',tre.doc('txns/x2c').set({type:'SAV',mid:'m2',amt:250,date:TODAY}),false);
await t('treasurer cannot sign an entry as someone else',tre.doc('txns/x2d').set(entry({type:'SAV',mid:'m2',amt:250,by:'m1'})),false);
await t('treasurer cannot write own savings entry',tre.doc('txns/x3').set(entry({type:'XSAV',mid:'m3',amt:9999})),false);
await t('treasurer cannot write a zero or negative amount',tre.doc('txns/x3b').set(entry({type:'XSAV',mid:'m2',amt:-50})),false);
await t('chair (not a treasurer) cannot write ledger entries',cha.doc('txns/x4').set({type:'XSAV',mid:'m2',amt:100,by:'m5',date:TODAY}),false);
await t('admin records a social fund expense',kz.doc('txns/x5').set({type:'SOCX',amt:120,by:'m1',date:TODAY,note:'Funeral'}),true);

// ---- intentions ----
await t('treasurer cannot confirm without freeing the lock',tre.doc('intentions/i1').update({status:'verified',received:400,verifiedBy:'m3',verifiedAt:TODAY}),false);
await t('treasurer cannot free a lock without confirming or cancelling',tre.doc('intentLocks/m2_save').delete(),false);
{const b=tre.batch();b.update(tre.doc('intentions/i1'),{status:'verified',received:400,verifiedBy:'m3',verifiedAt:TODAY});b.delete(tre.doc('intentLocks/m2_save'));await t('treasurer confirms a member payment and frees the lock',b.commit(),true)}
await t('member cannot edit a confirmed intention',bob.doc('intentions/i1').update({total:1,editedAt:TODAY}),false);
await t('after confirming, the member can send the next savings intention',sendI(bob,'i1e',{mid:'m2',total:250}),true);
{const b=tre.batch();b.update(tre.doc('intentions/i1e'),{status:'cancelled',cancelledBy:'m3',cancelledAt:TODAY});b.delete(tre.doc('intentLocks/m2_save'));await t('treasurer cancels a waiting intention and frees the lock',b.commit(),true)}
await t('cannot confirm a cancelled intention',kz.doc('intentions/i1e').update({status:'verified',received:250,verifiedBy:'m1',verifiedAt:TODAY}),false);
await t('chair (not a treasurer) cannot cancel',cha.doc('intentions/i1r').update({status:'cancelled',cancelledBy:'m5',cancelledAt:TODAY}),false);
// an older duplicate with no lock (sent before this change) can be cancelled on its own
await env.withSecurityRulesDisabled(async c=>{await c.firestore().doc('intentions/old1').set({mid:'m2',kind:'loan',total:100,status:'submitted',date:TODAY})});
await t('treasurer cancels an older duplicate (the lock names the newer one)',tre.doc('intentions/old1').update({status:'cancelled',cancelledBy:'m3',cancelledAt:TODAY}),true);
// an older intention with no kind counts as savings: once its lock is set (lockWaitingIntentions), it blocks and must free it
await env.withSecurityRulesDisabled(async c=>{const f=c.firestore();await f.doc('intentions/old2').set({mid:'m5',total:300,loan:0,status:'submitted',date:TODAY});await f.doc('intentLocks/m5_save').set({id:'old2',kind:'save'})});
await t('older kind-less intention with a lock blocks a new savings one',sendI(cha,'i9',{mid:'m5',total:300}),false);
await t('confirming the kind-less one must free its lock',kz.doc('intentions/old2').update({status:'verified',received:300,verifiedBy:'m1',verifiedAt:TODAY}),false);
{const b=kz.batch();b.update(kz.doc('intentions/old2'),{status:'verified',received:300,verifiedBy:'m1',verifiedAt:TODAY});b.delete(kz.doc('intentLocks/m5_save'));await t('confirming the kind-less one and freeing its lock',b.commit(),true)}
await sendI(tre,'i2',{mid:'m3',total:300});
await t('treasurer cannot confirm own payment',tre.doc('intentions/i2').update({status:'verified',received:300,verifiedBy:'m3',verifiedAt:TODAY}),false);
await t('admin cannot back-date a confirmation',kz.doc('intentions/i2').update({status:'verified',received:300,verifiedBy:'m1',verifiedAt:YESTERDAY}),false);
{const b=kz.batch();b.update(kz.doc('intentions/i2'),{status:'verified',received:300,verifiedBy:'m1',verifiedAt:TODAY});b.delete(kz.doc('intentLocks/m3_save'));await t('admin confirms the treasurer payment',b.commit(),true)}

// ---- loans: steps, ownership, dates ----
await tre.doc('loans/lt').set({mid:'m3',amount:300,status:'pending',approvals:[],date:TODAY});
await t('treasurer cannot approve own loan',tre.doc('loans/lt').update({approvals:['m3'],status:'pending'}),false);
await t('admin approves the treasurer loan (1 of 2)',kz.doc('loans/lt').update({approvals:['m1'],status:'pending'}),true);
await t('one approval cannot mark a loan approved',kz.doc('loans/l1').update({approvals:['m1'],status:'approved'}),false);
await t("an officer cannot add someone else's approval",kz.doc('loans/l1').update({approvals:['m1','m3'],status:'approved'}),false);
await kz.doc('loans/l1').update({approvals:['m1'],status:'pending'});
await t('second approval marks the loan approved',tre.doc('loans/l1').update({approvals:['m1','m3'],status:'approved'}),true);
await t('payout entry must match the loan amount',tre.doc('txns/d0').set(entry({type:'DISB',mid:'m2',ref:'l1',amt:5000})),false);
await t('payout entry must be for the borrower',tre.doc('txns/d0b').set(entry({type:'DISB',mid:'m5',ref:'l1',amt:500})),false);
await t('chair cannot pay out a loan',cha.doc('loans/l1').update({status:'active',disbursedAt:TODAY,lastCharged:WIN}),false);
await t('payout cannot set interest paid far ahead (interest-free trick)',tre.doc('loans/l1').update({status:'active',disbursedAt:TODAY,lastCharged:FAR}),false);
await t('payout cannot be back-dated',tre.doc('loans/l1').update({status:'active',disbursedAt:YESTERDAY,lastCharged:WIN}),false);
{const b=tre.batch();b.set(tre.doc('txns/d1'),entry({type:'DISB',mid:'m2',ref:'l1',amt:500,month:WIN}));
 if(D>5&&D<22)b.set(tre.doc('txns/d1i'),entry({type:'INT',mid:'m2',ref:'l1',amt:500*0.12,month:WIN}));
 b.update(tre.doc('loans/l1'),{status:'active',disbursedAt:TODAY,lastCharged:WIN});
 await t('treasurer pays out a member loan in one batch'+(D>5&&D<22?' (with first interest)':''),b.commit(),true)}
if(D>5&&D<22)await t('first-interest entry must be 12% of the loan',tre.doc('txns/d2').set(entry({type:'INT',mid:'m2',ref:'l1',amt:1,month:WIN})),false);
else await t('no first-interest entry by hand inside the payment window',tre.doc('txns/d2').set(entry({type:'INT',mid:'m2',ref:'l1',amt:60,month:WIN})),false);
await t('officer cannot change a loan amount',kz.doc('loans/l1').update({amount:9}),false);
await t('officers cannot stamp lastCharged (server-only)',kz.doc('loans/l1').update({lastCharged:FAR}),false);
await t('chair gives the second approval to the treasurer loan',cha.doc('loans/lt').update({approvals:['m1','m5'],status:'approved'}),true);
await t('treasurer cannot pay out own loan',tre.doc('loans/lt').update({status:'active',disbursedAt:TODAY,lastCharged:WIN}),false);
await t('repayment entry for the borrower of an active loan',tre.doc('txns/r1').set(entry({type:'PRIN',mid:'m2',ref:'l1',amt:500,month:WIN})),true);
await t('repayment entry cannot point at someone else\'s loan',tre.doc('txns/r2').set(entry({type:'PRIN',mid:'m5',ref:'l1',amt:10,month:WIN})),false);
await t('treasurer cannot back-date closing a loan',tre.doc('loans/l1').update({status:'closed',closedAt:YESTERDAY}),false);
await t('treasurer closes a fully repaid member loan',tre.doc('loans/l1').update({status:'closed',closedAt:TODAY}),true);

// ---- deletes and edits ----
await t('nobody deletes ledger entries',kz.doc('txns/x2').delete(),false);
await t('nobody edits ledger entries',kz.doc('txns/x2').update({amt:1}),false);
await t('nobody deletes loans',kz.doc('loans/l1').delete(),false);
await t('nobody deletes group settings',kz.doc('meta/state').delete(),false);
await t('admin promotes a member',kz.doc('access/bob@x.com').set({mid:'m2',roles:['member','committee']},{merge:true}),true);
await bob.doc('loans/l5').set({mid:'m2',amount:100,status:'pending',approvals:[],date:TODAY});
await t('promoted member cannot approve own loan',bob.doc('loans/l5').update({approvals:['m2'],status:'pending'}),false);
await cha.doc('loans/l6').set({mid:'m5',amount:100,status:'pending',approvals:[],date:TODAY});
await t("promoted member approves someone else's loan",bob.doc('loans/l6').update({approvals:['m2'],status:'pending'}),true);

// ---- the pause while a monthly update is due (review: stale snapshot) ----
await setState({writableUntil:new Date(Date.now()-60e3)});       // as on a job day before the morning update
await t('while an update is due: no loan requests',bob.doc('loans/p1').set({mid:'m2',amount:50,status:'pending',approvals:[],date:TODAY}),false);
await t('while an update is due: no intentions',sendI(cha,'p2',{mid:'m5',total:300}),false);
await t('while an update is due: no intention edits',bob.doc('intentions/i1r').update({loan:50,total:50,editedAt:TODAY}),false);
await t('while an update is due: no ledger entries',tre.doc('txns/p3').set(entry({type:'SAV',mid:'m2',amt:250})),false);
await t('while an update is due: no approvals',cha.doc('loans/l5').update({approvals:['m5'],status:'pending'}),false);
await t('while an update is due: no new members',kz.doc('members/m8').set({name:'New',email:'n@x.com',roles:['member']}),false);
await t('while an update is due: no next-of-kin edits',bob.doc('members/m2').update({kinName:'Paused'}),false);
await t('while an update is due: members can still read',bob.collection('txns').get(),true);
await setState({writableUntil:new Date(Date.now()+86400e3)});    // as after the morning update ran
await t('after the update: changes open again',bob.doc('loans/p1').set({mid:'m2',amount:50,status:'pending',approvals:[],date:TODAY}),true);

// ---- invitations (sent by the server script) ----
{const b=kz.batch();b.set(kz.doc('members/m2dup'),{name:'Bob again',email:'bob@x.com',roles:['member']});b.set(kz.doc('access/bob@x.com'),{mid:'m2dup',roles:['member'],active:true});
 await t('admin cannot add a second member for an email already on the list',b.commit(),false)}
await t("admin cannot repoint a member-list entry to another member",kz.doc('access/bob@x.com').set({mid:'m5',roles:['member'],active:true}),false);
await t('the refused add left no second member record',kz.doc('members/m2dup').get().then(d=>{if(d.exists)throw new Error('duplicate exists')}),true);
await t('admin asks for an invitation to be sent again',kz.doc('members/m2').update({inviteRequested:true}),true);
await t('member cannot mark themselves invited',bob.doc('members/m2').update({invitedAt:'22 Dec 2026 12:00'}),false);

// ---- switching access off instead of deleting ----
await t("admin switches off a member's access",kz.doc('access/bob@x.com').update({active:false}),true);
await t('switched-off member cannot read',bob.collection('members').get(),false);
await t('switched-off member cannot request loans',bob.doc('loans/l4').set({mid:'m2',amount:100,status:'pending',approvals:[],date:TODAY}),false);
await t('admin switches access back on',kz.doc('access/bob@x.com').update({active:true}),true);
await t('member can read again',bob.collection('members').get(),true);
console.log(`\n${pass} passed, ${fail} failed`);await env.cleanup();process.exit(fail?1:0);
