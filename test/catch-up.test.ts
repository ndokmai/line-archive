import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {ArchiveStore} from '../src/archive-store.js';import {CatchUp} from '../src/catch-up.js';import {HistoryRunner} from '../src/collector.js';
import type {RuntimeMessage, RuntimeSource} from '../src/runtime-source.js';import {parseBoundary} from '../src/message-query.js';
test('date-time offsets resolve the same instant, ambiguous times fail',()=>{
 assert.equal(parseBoundary('2026-11-25T09:30:00+07:00'),parseBoundary('2026-11-25T02:30:00Z'));
 assert.throws(()=>parseBoundary('2026-11-25T09:30'));assert.throws(()=>parseBoundary('garbage'));
});
test('catch-up deduplicates concurrent fetches and only advances after completed paging',()=>{
 const db=new DatabaseSync(':memory:'),store=new ArchiveStore(db);store.bind('a','A');store.refreshChats([{id:'c',title:'C',kind:'group',unreadCount:1,latestMessageAt:null}]);store.select(['c']);
 let runs=0;const sync=new CatchUp(store,{enqueue(){runs++;}} as unknown as HistoryRunner,()=>true),now=Date.now();
 try{
  const first=sync.request(now);assert.equal(first.state,'running');assert.equal(runs,1);assert.equal(store.job(first.jobId!)?.trigger,'automatic');
  assert.equal(sync.request(now).jobId,first.jobId);assert.equal(runs,1);
  store.updateJob(first.jobId!,'partial');sync.request(now+61000);assert.equal(store.meta('catch_up_through'),undefined);
  const second=store.meta('catch_up_job')!;store.updateJob(second,'completed');sync.request(now+122000);
  assert.equal(store.meta('catch_up_through'),store.job(second)!.to);
  assert.equal(store.job(store.meta('catch_up_job')!)!.chatIds[0],'c');
 }finally{db.close();}
});

test('reconnect backfills an offline message older than an overlapping checkpoint',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
  const store=new ArchiveStore(db);store.bind('a','A');
  store.refreshChats([{id:'c',title:'C',kind:'group',unreadCount:1,latestMessageAt:null}]);store.select(['c']);
  const now=Date.now(), lastOnline=now-3_600_000;
  db.prepare('UPDATE archive_chats SET selected_from=?').run(lastOnline-1000);
  store.openGap('Service disconnected',new Date(lastOnline).toISOString());store.closeGap();
  store.setMeta('catch_up_through:c',new Date(now-60_000).toISOString());
  const reopened=new ArchiveStore(db);
  const message = (id:string, createdMs:number):RuntimeMessage => ({id,chatId:'c',senderId:'sender',senderName:null,direction:'incoming',type:'text',text:id,createdMs,attachments:[],platformContentType:0});
  const newest = message('newest',now-10_000);
  const missed = message('during-outage',lastOnline+1000);
  const before = message('before-outage',lastOnline-1);
  const cache = [newest];
  const source = {read:async()=>({state:'ready',accountId:'a',chats:[],messages:[...cache],observedAt:new Date().toISOString()})} as unknown as RuntimeSource;
  const runner = new HistoryRunner(reopened,source,()=>({
   open:async()=>{},close:async()=>{},anchor:async()=>newest.id,
   older:async()=>{
    cache.push(missed,before);
    return {ids:[missed.id,before.id],nextAnchor:before.id,allBefore:before.createdMs};
   },
  }));
  const sync=new CatchUp(reopened,runner,()=>true);
  const attempt=sync.request(now+1000);
  assert.equal(Date.parse(reopened.job(attempt.jobId!)!.from),lastOnline);
  async function finish(id:string) {
   for(let i=0;i<200;i++){
    const job=reopened.job(id)!;
    if(!['queued','running'].includes(job.status))return job;
    await new Promise(resolve=>setTimeout(resolve,5));
   }
   throw new Error('Catch-up timed out');
  }
  assert.equal((await finish(attempt.jobId!)).status,'completed');
  assert.deepEqual(reopened.messages({limit:10}).messages.map(message=>message.id),['newest','during-outage']);
  const next=sync.request(now+62_000);
  assert.equal(Date.parse(reopened.job(next.jobId!)!.from),now+1000-300_000);
  assert.equal((await finish(next.jobId!)).inserted,0);
 }finally{db.close();}
});

test('partial catch-up advances successful chats and retains the failed chat checkpoint',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  const store=new ArchiveStore(db);store.bind('a','A');
  store.refreshChats(['works','failed'].map(id=>({id,title:id,kind:'group',unreadCount:0,latestMessageAt:null})));
  store.select(['works','failed']);
  const runner={enqueue(){}} as unknown as HistoryRunner;
  const sync=new CatchUp(store,runner,()=>true);
  const first=sync.request(Date.now());
  const job=store.job(first.jobId!)!;
  store.updateJob(job.id,'partial',{processed:2,inserted:0,duplicates:0,earliest:null,latest:null,chatReports:[
   {chatId:'works',stopReason:'requested_range_reached'},{chatId:'failed',stopReason:'line_request_failed'},
  ]});
  sync.request(Date.now()+61_000);
  assert.equal(store.meta('catch_up_through:works'),job.to);
  assert.equal(store.meta('catch_up_through:failed'),undefined);
 }finally{db.close();}
});
