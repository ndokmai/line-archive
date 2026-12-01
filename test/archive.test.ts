import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ArchiveStore} from '../src/archive-store.js';
import {HistoryRunner} from '../src/collector.js';
import type {RuntimeMessage,RuntimeSnapshot,RuntimeSource} from '../src/runtime-source.js';
function setup(){const db=new DatabaseSync(':memory:'),store=new ArchiveStore(db);store.bind('account','Account');store.refreshChats([{id:'chat',title:'Test',kind:'direct',unreadCount:2,latestMessageAt:null},{id:'other',title:'Other',kind:'group',unreadCount:0,latestMessageAt:null}]);return {db,store};}
function message(id:string,text='Hello สวัสดี',chatId='chat',createdMs=Date.now()+5):RuntimeMessage{return {id,chatId,text,createdMs,senderId:'sender',senderName:'Sender',direction:'incoming',type:'text',attachments:[],platformContentType:0};}
test('selected-only ingestion deduplicates by IDs, keeps timestamp ties and enriches text',()=>{
 const {db,store}=setup();try{
  assert.equal(store.ingest([message('a')],'live').inserted,0);
  store.select(['chat']);const at=Date.now()+10;
  const data=[message('a','Hello สวัสดี','chat',at),message('b','HELLO โลก','chat',at),message('private','Other','other',at)];
  assert.equal(store.ingest(data,'live').inserted,2);
  assert.equal(store.ingest(data,'live').duplicates,2);
  const stub={...data[0],text:null};store.ingest([stub],'live');
  assert.equal(store.messages({q:'สวัสดี',limit:10}).messages.length,1);
  assert.equal(store.messages({q:'hello',limit:10}).messages.length,2);
  const first=store.messages({limit:1});assert.ok(first.nextCursor);
  const cursor=JSON.parse(Buffer.from(first.nextCursor!,'base64url').toString());
  const second=store.messages({limit:1,cursor});assert.equal(second.messages.length,1);
  assert.notEqual(first.messages[0].id,second.messages[0].id);
  assert.equal(store.stats().messageCount,2);
  store.select([]);store.ingest([message('new')],'live');assert.equal(store.stats().messageCount,2);
  assert.equal(store.bind('different','Different'),false);assert.equal(store.account,'account');
 }finally{db.close();}
});
test('historical import bypasses activation time, respects range and never claims complete coverage',()=>{
 const {db,store}=setup();try{
  store.select(['chat']);const old=Date.now()-86400000;
  assert.equal(store.ingest([message('old','Earlier','chat',old)],'live').inserted,0);
  const r=store.ingest([message('old','Earlier','chat',old),message('too-old','Earlier','chat',old-86400000)],'history',{from:old-100,to:old+100});
  assert.equal(r.inserted,1);assert.equal(store.stats().messageCount,1);
  store.openGap('Offline');store.closeGap();assert.equal(store.coverage().complete,false);assert.equal(store.coverage().gaps.length,1);
 }finally{db.close();}
});
test('cancellation preserves committed history batches and interrupted jobs are reported',async()=>{
 const {db,store}=setup();try{
  store.select(['chat']);const stamp=Date.now()-10000;
  const snapshot:RuntimeSnapshot={state:'ready',accountId:'account',accountName:'Account',chats:[],messages:Array.from({length:1000},(_,i)=>message(String(i),'text','chat',stamp)),observedAt:new Date().toISOString()};
  const source={read:async()=>snapshot} as unknown as RuntimeSource;
  const id=store.createJob(7,['chat']);new HistoryRunner(store,source).enqueue();
  await new Promise<void>(resolve=>setImmediate(resolve));store.cancelJob(id);
  for(let i=0;i<100&&store.job(id)?.status==='running';i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(store.job(id)?.status,'cancelled');assert.ok(store.stats().messageCount>0);assert.ok(store.stats().messageCount<1000);
  const queued=store.createJob(1,['chat']);new ArchiveStore(db);assert.equal(store.job(queued)?.status,'interrupted');
 }finally{db.close();}
});

test('collector retains uncertainty when a selected chat disappears from the cache',async()=>{
 const {db,store}=setup();try{
  store.select(['chat']);let receive:(s:RuntimeSnapshot)=>void=()=>{};
  const source={configure(){},start(cb:(s:RuntimeSnapshot)=>void){receive=cb;}} as unknown as RuntimeSource;
  const {Collector}=await import('../src/collector.js');const collector=new Collector(store,source);
  receive({state:'ready',accountId:'account',accountName:'Account',chats:[],messages:[],observedAt:new Date().toISOString()});
  assert.equal(collector.status().missingSelectedChatCount,1);
  assert.ok(store.coverage().gaps.some((g:any)=>g.endedAt===null));
  receive({state:'ready',accountId:'account',accountName:'Account',chats:[{id:'chat',title:'Test',kind:'direct',unreadCount:1,latestMessageAt:null}],messages:[],observedAt:new Date().toISOString()});
  assert.equal(collector.status().missingSelectedChatCount,0);
  assert.ok(store.coverage().gaps.every((g:any)=>g.endedAt!==null));
 }finally{db.close();}
});

test('directory metadata preserves selections and learned names when runtime names are temporarily absent',()=>{
 const {db,store}=setup();try{
  store.select(['chat']);const before=store.chats().find(c=>c.id==='chat')!;
  store.refreshChats([{id:'chat',title:'Conversation 123456',titleKnown:false,historyReady:false,kind:'direct',unreadCount:0,latestMessageAt:null}]);
  const after=store.chats().find(c=>c.id==='chat')!;
  assert.equal(after.title,'Test');assert.equal(after.selected,true);assert.equal(after.selectedFrom,before.selectedFrom);
  assert.equal(after.historyReady,false);assert.equal(after.unreadCount,null);
 }finally{db.close();}
});

test('coverage distinguishes complete catch-up attempts from unresolved gaps without claiming message loss',()=>{
 const {db,store}=setup();try{
  store.select(['chat','other']);const start=Date.now()-10000;
  store.openGap('Offline',new Date(start).toISOString());store.closeGap();
  const range={from:start-1,to:Date.now()+1000};
  const complete=(ids:string[],mode:'line'|'cache'='line',state='completed')=>{
   const id=store.createJob(1,ids,mode,range);store.updateJob(id,state,{processed:ids.length,inserted:0,duplicates:0,earliest:null,latest:null,pages:1,chatReports:ids.map(chatId=>({chatId,pages:1,stopReason:'requested_range_reached'}))});return id;
  };
  complete(['chat','other'],'cache');complete(['chat','other'],'line','partial');
  assert.equal(store.coverage().summary.unresolvedGapCount,1);
  complete(['chat']);assert.equal(store.coverage().gaps[0].recoveryState,'unresolved');
  const second=complete(['other']);const c=store.coverage();
  assert.equal(c.gaps[0].recoveryState,'catch_up_completed');assert.equal(c.summary.catchUpCompletedGapCount,1);
  assert.equal(c.complete,false);assert.equal(c.summary.confirmedMissingMessageCount,null);
  assert.ok(c.gaps[0].catchUpChecks.some(r=>r.jobId===second));
  store.select(['chat']);assert.equal(store.coverage().gaps[0].chatIds.length,2);
  store.openGap('Still offline');assert.equal(store.coverage().summary.unresolvedGapCount,1);
  assert.equal(store.coverage(start-1000,start-500).gaps.length,0);
 }finally{db.close();}
});
test('legacy gaps expose inferred scope and insufficient history ranges remain unresolved',()=>{
 const {db,store}=setup();try{
  store.select(['chat']);const start=Date.now()-10000;
  db.prepare('INSERT INTO archive_gaps(id,account_id,started_at,ended_at,reason) VALUES(?,?,?,?,?)').run('legacy','account',new Date(start).toISOString(),new Date(start+5000).toISOString(),'Old restart');
  const id=store.createJob(1,['chat'],'line',{from:start+1000,to:Date.now()});store.updateJob(id,'completed',{processed:1,inserted:0,duplicates:0,earliest:null,latest:null,pages:1,chatReports:[{chatId:'chat',stopReason:'available_history_end'}]});
  const gap=store.coverage().gaps[0];assert.equal(gap.scopeBasis,'current_selection_unverified');assert.equal(gap.recoveryState,'unresolved');assert.equal(gap.confirmedMissingMessages,null);
 }finally{db.close();}
});

test('operational events group repeat failures, preserve safe codes and bound retention',()=>{
 const {db,store}=setup();
 try{
  const error={code:'EAUTH',responseCode:535,message:'private-response-text'};
  store.recordEvent('smtp_delivery_failed',error,120_000);
  store.recordEvent('smtp_delivery_failed',error,121_000);
  const [event]=store.operationalEvents();
  assert.equal(event.occurrences,2);
  assert.equal(event.detail,'EAUTH · SMTP 535');
  assert.equal(event.issue,true);
  assert.ok(!JSON.stringify(event).includes('private-response-text'));
  for(let index=3;index<=205;index++)store.recordEvent('service_started',undefined,index*60_000);
  assert.equal(store.operationalEvents().length,200);
  assert.ok(store.operationalEvents().every(event=>!event.issue));
 }finally{db.close();}
});
