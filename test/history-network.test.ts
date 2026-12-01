import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {BrowserContext,Page,Request} from 'playwright-core';
import {observeHistoryNetwork} from '../src/history-network.js';

test('history diagnostics keep statuses and safe failure codes from the history window',async()=>{
 const events=new EventEmitter();
 const page={} as Page;
 const context=events as unknown as BrowserContext;
 function request(url:string,owner=page,resourceType='xhr'){
  return {
   url:()=>url,serviceWorker:()=>null,frame:()=>({page:()=>owner}),
   resourceType:()=>resourceType,failure:()=>({errorText:'net::ERR_TIMED_OUT'}),
  } as unknown as Request;
 }
 const matched=request('https://api.line.me/path/getRecentMessagesV2?private=secret');
 const unmatched=request('https://talk.line-apps.com/private-path');
 const failed=request('https://talk.line-apps.com/private-path/getRecentMessagesV2');
 const unrelated=request('https://api.line.me/path/getRecentMessagesV2',{} as Page);
 const eventStream=request('https://talk.line-apps.com/events',page,'eventsource');
 const {result,network}=await observeHistoryNetwork(context,page,async()=>{
  for(const [r,status] of [[matched,401],[unmatched,403],[unrelated,429],[eventStream,500]] as const){
   events.emit('request',r);events.emit('response',{request:()=>r,status:()=>status});
  }
  events.emit('request',failed);events.emit('requestfailed',failed);
  return 'LINE action result';
 });
 assert.equal(result,'LINE action result');
 assert.deepEqual(network,[{operation:'recent_messages',status:401},{status:403},{operation:'recent_messages',failure:'net::ERR_TIMED_OUT'}]);
 assert.equal(events.listenerCount('request'),0);
 assert.equal(events.listenerCount('response'),0);
 assert.equal(events.listenerCount('requestfailed'),0);
 assert.doesNotMatch(JSON.stringify(network),/private-path|secret|api.line.me/);
});
