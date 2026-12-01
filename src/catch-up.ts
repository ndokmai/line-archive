import {ArchiveStore} from './archive-store.js';
import {HistoryRunner} from './collector.js';
/** Uses persistent history jobs; never treats cache freshness as recovered coverage. */
export class CatchUp {
 private attemptedAt=0;
 constructor(private store:ArchiveStore,private runner:HistoryRunner,private ready:()=>boolean){}
 request(now=Date.now()){
  const previous=this.store.meta('catch_up_job');let job=previous?this.store.job(previous):null;
  if(job?.status==='completed'){
   for(const chatId of job.chatIds)this.store.setMeta(`catch_up_through:${chatId}`,job.to);
   this.store.setMeta('catch_up_through',job.to);
  }
  if(job?.status==='partial'){
   for(const report of job.chatReports){
    if(['requested_range_reached','available_history_end'].includes(report.stopReason))this.store.setMeta(`catch_up_through:${report.chatId}`,job.to);
   }
  }
  if(job?.status==='completed'||job?.status==='partial')this.store.setMeta('catch_up_job','');
  const active=this.store.jobs().find(j=>j&&['queued','running'].includes(j.status));
  if(active)return {state:'running',jobId:active.id,job:active};
  if(this.store.meta('paused')==='true')return {state:'paused',job};
  if(!this.ready())return {state:'unavailable',job};
  const selected=this.store.selected();if(!selected.length)return {state:'no_selected_chats',job};
  if(now-this.attemptedAt<60000)return {state:'throttled',job};
  this.attemptedAt=now;
  const from=Math.min(...selected.map(chat=>this.store.automaticHistoryStart(chat)));
  const id=this.store.createJob(1,selected.map(c=>c.id),'line',{from:Math.min(from,now),to:now},'automatic');
  this.store.setMeta('catch_up_job',id);this.runner.enqueue();
  return {state:'running',jobId:id,job:this.store.job(id)};
 }
}
