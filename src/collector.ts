import {safeFailureCode} from './operational-events.js';
import {HistoryPager,HistoryPagingError,ChatHistoryRequestError,type HistoryDiagnostic,type HistoryPagingClient} from './history-pager.js';
import { ArchiveStore } from './archive-store.js';
import { RuntimeSource, type RuntimeSnapshot } from './runtime-source.js';
export class Collector {
 state:string='connecting';lastHealthyAt:string|null=null;invalidRecords=0;missingSelectedChatCount=0;
 private chatSignature='';private messageSignature='';private heartbeat=0;
 constructor(readonly store:ArchiveStore,readonly source:RuntimeSource){
  this.lastHealthyAt=store.meta('last_live_snapshot_at')??store.meta('last_snapshot_at')??null;
  if(store.selected().length)store.openGap('Service stopped or restarted; missing messages are possible.',this.lastHealthyAt??undefined);
  this.configure();source.start(s=>this.receive(s),error=>this.unavailable('disconnected',error));
 }
 private configure(){this.source.configure(this.store.meta('paused')==='true'?[]:this.store.selected().map(c=>c.id),this.store.account);}
 private lastStateCode='';
 private setState(state:string,error?:unknown){
  const code=safeFailureCode(error);
  if(this.state===state&&this.lastStateCode===code)return;
  this.lastStateCode=code;
  this.state=state;
  switch(state){
   case 'ready': this.store.recordEvent('collector_ready');break;
   case 'login_required': this.store.recordEvent('collector_login_required');break;
   case 'offline': this.store.recordEvent('collector_offline');break;
   case 'unsupported': this.store.recordEvent('collector_unsupported');break;
   case 'account_changed': this.store.recordEvent('collector_account_changed');break;
   case 'storage_error': this.store.recordEvent('collector_storage_error',error);break;
   case 'disconnected': this.store.recordEvent('collector_disconnected',error);break;
  }
 }
 private unavailable(state:string,error?:unknown){
  this.setState(state,error);
  try{
   if(this.store.selected().length)this.store.openGap(`Collector ${state}; coverage is unknown.`,this.lastHealthyAt??undefined);
  }catch(storageError){this.setState('storage_error',storageError);}
 }
 private receive(s:RuntimeSnapshot){
  try{
   if(s.state!=='ready'){this.unavailable(s.state);return;}
   const first=!this.store.account;
   if(!s.accountId||!this.store.bind(s.accountId,s.accountName??'LINE account')){this.unavailable('account_changed');return;}
   if(first)this.configure();
   const chatSig=JSON.stringify(s.chats);if(chatSig!==this.chatSignature){this.store.refreshChats(s.chats);this.chatSignature=chatSig;}
   const wasIncomplete=this.invalidRecords>0||this.missingSelectedChatCount>0;
   this.invalidRecords=s.invalidRecords??0;
   const available=new Set(s.chats.filter(c=>c.historyReady!==false).map(c=>c.id));this.missingSelectedChatCount=this.store.selected().filter(c=>!available.has(c.id)).length;
   if(this.store.meta('paused')==='true'){this.setState('ready');return;}
   const signature=JSON.stringify(s.messages);
   if(signature!==this.messageSignature){this.store.ingest(s.messages,'live');this.messageSignature=signature;}
   if(!this.invalidRecords&&!this.missingSelectedChatCount){
    this.store.closeGap();
    this.lastHealthyAt=s.observedAt;
    if(Date.now()-this.heartbeat>3000){this.store.setMeta('last_live_snapshot_at',s.observedAt);this.heartbeat=Date.now();}
   }
   if(this.invalidRecords)this.store.openGap('Some cached records could not be parsed.',this.lastHealthyAt??undefined);
   if(this.missingSelectedChatCount)this.store.openGap('Some selected chats are absent from LINE’s cache.',this.lastHealthyAt??undefined);
   if(!wasIncomplete&&(this.invalidRecords||this.missingSelectedChatCount))this.store.recordEvent('collector_incomplete');
   this.setState('ready');
  }catch(error){this.unavailable('storage_error',error);}
 }
 status(){return {historyMode:'line_paging',canPageHistory:true,lineState:this.state,accountName:this.store.meta('account_name')??null,collectorState:this.store.meta('paused')==='true'?'paused':this.state==='ready'?(this.store.selected().length?'collecting':'choose_chats'):'waiting',selectedChatCount:this.store.selected().length,lastHealthyAt:this.lastHealthyAt,invalidRecords:this.invalidRecords,missingSelectedChatCount:this.missingSelectedChatCount,...this.store.stats(),coverage:this.store.coverage()};}
 async refreshChats(){
  if(this.state!=='ready'||!this.store.account)throw new HistoryPagingError('Reconnect LINE before refreshing chats.');
  const loader=new HistoryPager(process.env.CDP_URL??'http://127.0.0.1:9222');
  try{await loader.open(this.store.account);await loader.refreshDirectory();const snapshot=await this.source.read([]);if(snapshot.state!=='ready'||snapshot.accountId!==this.store.account)throw new HistoryPagingError('LINE became unavailable.');this.store.refreshChats(snapshot.chats);return this.store.chats();}
  finally{await loader.close();}
 }
 select(ids:string[]){if(this.state!=='ready')throw new Error('Connect LINE before changing selected chats.');this.store.select(ids);this.messageSignature='';this.configure();}
 pause(paused:boolean){if(!paused&&this.state!=='ready')throw new Error('Reconnect LINE before resuming.');this.store.setMeta('paused',String(paused));if(paused)this.store.openGap('Collection was paused.');this.messageSignature='';this.configure();}
}

export class HistoryRunner {
 private busy=false;
 constructor(private store:ArchiveStore,private source:RuntimeSource,private pagerFactory:()=>HistoryPagingClient=()=>new HistoryPager(process.env.CDP_URL??'http://127.0.0.1:9222'),private pageLimit=100){}
 enqueue(){if(!this.busy)void this.work().catch(error=>this.store.recordEvent('history_worker_failed',error));}
 private async work(){
  this.busy=true;
  try{
   while(true){
    const job=this.store.jobs().reverse().find(j=>j?.status==='queued');if(!job)break;
    const progress={processed:0,inserted:0,duplicates:0,earliest:null as number|null,latest:null as number|null,pages:0,chatReports:[] as any[]};
    let pager:HistoryPagingClient|undefined;
    const automatic=job.id===this.store.meta('catch_up_job');
    const finish=(status:string,error?:string)=>{
     this.store.updateJob(job.id,status,progress,error);
     if(automatic&&['completed','partial','failed'].includes(status))this.store.setMeta('catch_up_issue',status==='completed'?'':status);
    };
    let from=Date.parse(job.from);
    const to=Date.parse(job.to);
    try{
     this.store.updateJob(job.id,'running',progress);
     let snapshot=await this.source.read(job.chatIds);
     if(snapshot.state!=='ready'||snapshot.accountId!==this.store.account)throw new Error('LINE unavailable.');
     if(job.mode==='line'){pager=this.pagerFactory();await pager.open(this.store.account!);}
     let cancelled=false,partial=false,chatFailures=0;
     const seen=new Set<string>();
     const cancelledNow=()=>!!this.store.job(job.id)?.cancelRequested;
     const checkpoint=()=>this.store.updateJob(job.id,'running',progress);
     const ingest=async(messages:RuntimeSnapshot['messages'])=>{
      for(let start=0;start<Math.max(1,messages.length);start+=100){
       if(cancelledNow()){cancelled=true;return;}
       const batch=messages.slice(start,start+100).filter(m=>!seen.has(`${m.chatId}:${m.id}`));
       for(const m of batch)seen.add(`${m.chatId}:${m.id}`);
       const r=this.store.ingest(batch,'history',{from,to});
       progress.inserted+=r.inserted;progress.duplicates+=r.duplicates;
       if(r.earliest!==null)progress.earliest=progress.earliest===null?r.earliest:Math.min(progress.earliest,r.earliest);
       if(r.latest!==null)progress.latest=progress.latest===null?r.latest:Math.max(progress.latest,r.latest);
       checkpoint();await new Promise<void>(resolve=>setImmediate(resolve));
      }
     };
     for(const chatId of job.chatIds){
      if(cancelledNow()){cancelled=true;break;}
      const selection=this.store.selected().find(c=>c.id===chatId);
      if(!selection)throw new Error('Selection changed.');
      from=automatic?Math.max(Date.parse(job.from),this.store.automaticHistoryStart(selection)):Date.parse(job.from);
      const report: {chatId:string;from:string;pages:number;stopReason:string;diagnostic?:HistoryDiagnostic}={chatId,from:new Date(from).toISOString(),pages:0,stopReason:job.mode==='cache'?'cache_only':'running'};progress.chatReports.push(report);
      try{
       snapshot=await this.source.read([chatId]);
       if(snapshot.state!=='ready'||snapshot.accountId!==this.store.account)throw new Error('LINE unavailable.');
       await ingest(snapshot.messages);if(cancelled){report.stopReason='cancelled';break;}
       if(pager){
        // Start at the newest known message; an older cache entry can be separated
        // by a hole. Advance only using anchors returned by the requested page.
        let anchor=await pager.anchor(chatId);const anchors=new Set<string>();
        // Loading a previously uncached chat can seed recent messages, including
        // the newest anchor which the older-page API intentionally excludes.
        snapshot=await this.source.read([chatId]);
        if(snapshot.state!=='ready'||snapshot.accountId!==this.store.account)throw new Error('LINE unavailable.');
        await ingest(snapshot.messages);if(cancelled){report.stopReason='cancelled';break;}
        if(!anchor){report.stopReason='no_anchor';partial=true;}
        while(anchor){
         if(cancelledNow()){cancelled=true;report.stopReason='cancelled';break;}
         if(!this.store.selected().some(c=>c.id===chatId))throw new Error('Selection changed.');
         if(report.pages>=this.pageLimit||progress.pages>=300){report.stopReason='page_limit';partial=true;break;}
         if(anchors.has(anchor)){report.stopReason='repeated_page';partial=true;break;}anchors.add(anchor);
         const page=await pager.older(chatId,anchor);report.pages++;progress.pages++;
         snapshot=await this.source.read([chatId]);
         if(snapshot.state!=='ready'||snapshot.accountId!==this.store.account)throw new Error('LINE unavailable.');
         const ids=new Set(page.ids),records=snapshot.messages.filter(m=>ids.has(m.id));
         if(records.length!==ids.size)throw new HistoryPagingError('Some returned history records could not be normalized. Import stopped before skipping them.');
         await ingest(records);if(cancelled){report.stopReason='cancelled';break;}
         if(!page.ids.length){report.stopReason='available_history_end';break;}
         if(page.allBefore!==null&&page.allBefore<from){report.stopReason='requested_range_reached';break;}
         if(!page.nextAnchor||page.nextAnchor===anchor||anchors.has(page.nextAnchor)){report.stopReason='repeated_page';partial=true;break;}
         anchor=page.nextAnchor;checkpoint();
         await new Promise(resolve=>setTimeout(resolve,300));
        }
       }
      }catch(error){
       if(!(error instanceof ChatHistoryRequestError))throw error;
       if(cancelledNow()){cancelled=true;report.stopReason='cancelled';break;}
       report.stopReason='line_request_failed';
       report.diagnostic=error.diagnostic;
       partial=true;
       chatFailures++;
      }
      if(cancelled)break;progress.processed++;checkpoint();
     }
     const status=cancelled?'cancelled':chatFailures===job.chatIds.length?'failed':partial?'partial':'completed';
     const error=chatFailures && !cancelled ? `LINE requests failed for ${chatFailures} of ${job.chatIds.length} chats. See the per-chat diagnostics.` : undefined;
     finish(status,error);
    }catch(error){
     if(safeFailureCode(error))this.store.recordEvent('history_worker_failed',error);
     const current=progress.chatReports.at(-1);if(current?.stopReason==='running')current.stopReason='error';
     finish('failed',error instanceof HistoryPagingError?error.message:'LINE became unavailable or chat selection changed. Committed messages were preserved; reconnect and retry.');
    }finally{await pager?.close().catch(error=>this.store.recordEvent('history_cleanup_failed',error));}
   }
  }finally{this.busy=false;}
 }
}
