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
   this.store.setMeta('catch_up_job','');
  }
  const active=this.store.jobs().find(j=>j&&['queued','running'].includes(j.status));
  if(active)return {state:'running',jobId:active.id,job:active};
  if(this.store.meta('paused')==='true')return {state:'paused',job};
  if(!this.ready())return {state:'unavailable',job};
  const selected=this.store.selected();if(!selected.length)return {state:'no_selected_chats',job};
  if(now-this.attemptedAt<60000)return {state:'throttled',job};
  this.attemptedAt=now;
  const from=Math.min(...selected.map(chat=>{
   const through=Date.parse(this.store.meta(`catch_up_through:${chat.id}`)??'');
   if(!Number.isFinite(through))return chat.selected_from;
   const floor=this.store.recoveryFloor(through,chat.id);
   return Math.max(chat.selected_from,Math.min(through-300000,floor));
  }));
  const id=this.store.createJob(1,selected.map(c=>c.id),'line',{from:Math.min(from,now),to:now});
  this.store.setMeta('catch_up_job',id);this.runner.enqueue();
  return {state:'running',jobId:id,job:this.store.job(id)};
 }
}
