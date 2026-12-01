import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {ArchiveStore} from '../src/archive-store.js';import {HistoryRunner} from '../src/collector.js';
import {HistoryPagingError,ChatHistoryRequestError,type HistoryPagingClient} from '../src/history-pager.js';
import type {RuntimeMessage,RuntimeSource} from '../src/runtime-source.js';
function fixture(){
 const db=new DatabaseSync(':memory:'),store=new ArchiveStore(db);store.bind('account','Account');store.refreshChats([{id:'chat',title:'Chat',kind:'group',unreadCount:3,latestMessageAt:null}]);store.select(['chat']);
 const now=Date.now(),m=(id:string,days:number):RuntimeMessage=>({id,chatId:'chat',senderId:'sender',senderName:'Sender',direction:'incoming',type:'text',text:id,createdMs:now-days*86400000,attachments:[],platformContentType:0});
 const records=[m('new',0),m('old-island',20)];
 const source={read:async()=>({state:'ready',accountId:'account',accountName:'Account',chats:[],messages:[...records],observedAt:new Date().toISOString()})} as unknown as RuntimeSource;
 return {db,store,source,records,m};
}
async function finished(store:ArchiveStore,id:string){for(let i=0;i<500;i++){const job=store.job(id);if(!['queued','running'].includes(job!.status))return job!;await new Promise(r=>setTimeout(r,5));}throw new Error('Test import timed out.');}
test('paging walks returned anchors across cached holes, stops beyond range, and deduplicates reruns',async()=>{
 const f=fixture();let closed=0;const calls:string[]=[];
 const factory=():HistoryPagingClient=>({open:async()=>{},anchor:async()=> 'new',older:async(_chat,anchor)=>{
  calls.push(anchor);const next=anchor==='new'?f.m('middle',3):f.m('past-range',9);if(!f.records.some(m=>m.id===next.id))f.records.push(next);
  return {ids:[next.id],nextAnchor:next.id,allBefore:next.createdMs};
 },close:async()=>{closed++;}});
 try{
  const runner=new HistoryRunner(f.store,f.source,factory);
  const id=f.store.createJob(7,['chat'],'line');runner.enqueue();const job=await finished(f.store,id);
  assert.equal(job.status,'completed');assert.equal(job.pagesProcessed,2);assert.equal(job.inserted,2);
  assert.deepEqual(calls,['new','middle']);assert.equal(job.chatReports[0].stopReason,'requested_range_reached');assert.equal(f.store.stats().messageCount,2);assert.equal(job.coverage.complete,false);
  const repeat=f.store.createJob(7,['chat'],'line');runner.enqueue();const again=await finished(f.store,repeat);
  assert.equal(again.inserted,0);assert.equal(again.duplicates,2);assert.equal(closed,2);
 }finally{f.db.close();}
});
test('repeated anchors and page caps report partial rather than looping or claiming completion',async()=>{
 const f=fixture();try{
  const repeated:HistoryPagingClient={open:async()=>{},anchor:async()=> 'new',older:async()=>({ids:['new'],nextAnchor:'new',allBefore:Date.now()}),close:async()=>{}};
  const id=f.store.createJob(7,['chat'],'line');new HistoryRunner(f.store,f.source,()=>repeated).enqueue();const job=await finished(f.store,id);
  assert.equal(job.status,'partial');assert.equal(job.chatReports[0].stopReason,'repeated_page');
  const limited:HistoryPagingClient={...repeated,older:async()=>{const m=f.m('middle',1);f.records.push(m);return {ids:[m.id],nextAnchor:m.id,allBefore:m.createdMs};}};
  const capped=f.store.createJob(7,['chat'],'line');new HistoryRunner(f.store,f.source,()=>limited,1).enqueue();const cap=await finished(f.store,capped);
  assert.equal(cap.status,'partial');assert.equal(cap.chatReports[0].stopReason,'page_limit');assert.equal(cap.pagesProcessed,1);
 }finally{f.db.close();}
});
test('cancel and page failure preserve earlier committed messages and stop further requests',async()=>{
 const f=fixture();let requests=0;try{
  const id=f.store.createJob(7,['chat'],'line');
  const cancelled:HistoryPagingClient={open:async()=>{},anchor:async()=> 'new',older:async()=>{requests++;f.store.cancelJob(id);const m=f.m('middle',1);f.records.push(m);return {ids:[m.id],nextAnchor:m.id,allBefore:m.createdMs};},close:async()=>{}};
  new HistoryRunner(f.store,f.source,()=>cancelled).enqueue();const job=await finished(f.store,id);
  assert.equal(job.status,'cancelled');assert.equal(requests,1);assert.equal(f.store.stats().messageCount,1);
  const failed=f.store.createJob(7,['chat'],'line');
  const rejecting:HistoryPagingClient={...cancelled,older:async()=>{throw new HistoryPagingError('Read-state test failure.');}};
  new HistoryRunner(f.store,f.source,()=>rejecting).enqueue();const result=await finished(f.store,failed);
  assert.equal(result.status,'failed');assert.equal(result.error,'Read-state test failure.');assert.ok(f.store.stats().messageCount>=1);
 }finally{f.db.close();}
});

test('newly loaded conversation imports its newest anchor as well as older pages',async()=>{
 const f=fixture();f.records.length=0;
 try{
  const client:HistoryPagingClient={open:async()=>{},anchor:async()=>{f.records.push(f.m('latest',0),f.m('previous',1));return 'latest';},older:async()=>({ids:[],nextAnchor:null,allBefore:null}),close:async()=>{}};
  const id=f.store.createJob(7,['chat'],'line');new HistoryRunner(f.store,f.source,()=>client).enqueue();const job=await finished(f.store,id);
  assert.equal(job.status,'completed');assert.equal(job.inserted,2);assert.equal(f.store.stats().messageCount,2);
  assert.ok(f.store.messages({limit:10}).messages.some(m=>m.id==='latest'));
 }finally{f.db.close();}
});


test('a rejected recent-message request records diagnostics and lets other chats finish',async()=>{
 const f=fixture();
 try{
  f.store.refreshChats([{id:'broken',title:'Other chat',kind:'group',unreadCount:1,latestMessageAt:null}]);
  f.store.select(['broken','chat']);
  const calls:string[]=[];
  const diagnostic={stage:'recent_messages',outcome:'rejected',httpStatus:429} as const;
  const pager:HistoryPagingClient={
   open:async()=>{},close:async()=>{},
   anchor:async chatId=>{
    calls.push(chatId);
    if(chatId==='broken')throw new ChatHistoryRequestError(diagnostic);
    return 'new';
   },
   older:async()=>({ids:[],nextAnchor:null,allBefore:null}),
  };
  const id=f.store.createJob(7,['broken','chat'],'line');
  new HistoryRunner(f.store,f.source,()=>pager).enqueue();
  const job=await finished(f.store,id);
  assert.equal(job.status,'partial');
  assert.deepEqual(calls,['broken','chat']);
  assert.equal(job.chatReports[0].stopReason,'line_request_failed');
  assert.deepEqual(job.chatReports[0].diagnostic,diagnostic);
  assert.equal(job.chatReports[1].stopReason,'available_history_end');
  assert.equal(job.inserted,1);
 }finally{f.db.close();}
});
