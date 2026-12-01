import { chromium, type Browser, type Page } from 'playwright-core';
import { randomUUID } from 'node:crypto';

export interface RuntimeChat { id:string; title:string; kind:string; unreadCount:number; latestMessageAt:number|null; historyReady?:boolean; titleKnown?:boolean }
export interface RuntimeMessage { id:string; chatId:string; senderId:string; senderName:string|null; direction:'incoming'|'outgoing'; type:string; text:string|null; createdMs:number; attachments:Record<string,string|number>[]; platformContentType:number }
export interface RuntimeSnapshot { state:'ready'|'login_required'|'offline'|'unsupported'|'account_changed'; accountId?:string; accountName?:string; chats:RuntimeChat[]; messages:RuntimeMessage[]; observedAt:string; invalidRecords?:number }
interface BridgeConfig { mode:'snapshot'|'observe'|'update'|'stop'; binding:string; selectedIds:string[]; expectedAccount?:string }

// Executed inside the extension page. Reads its existing store only; never
// dispatches actions, navigates, requests history, or calls LINE methods.
export function runtimeBridge(config:BridgeConfig):RuntimeSnapshot|{installed:boolean} {
 type Row=Record<string,any>;
 const globals=globalThis as unknown as Row;
 const key=`${config.binding}_observer`;
 if(config.mode==='stop'){globals[key]?.stop();delete globals[key];return {installed:false};}
 if(config.mode==='update'&&globals[key]){globals[key].selectedIds=config.selectedIds;globals[key].expectedAccount=config.expectedAccount;globals[key].emit();return {installed:true};}
 const empty=(state:RuntimeSnapshot['state']):RuntimeSnapshot=>({state,chats:[],messages:[],observedAt:new Date().toISOString()});
 const root=document.getElementById('root') as (HTMLElement & Row)|null;
 const rootKey=Object.keys(root??{}).find(k=>k.startsWith('__reactContainer$'));
 const pending:Row[]=rootKey?[root![rootKey]]:[],seen=new Set();let store:Row|undefined;
 while(pending.length&&seen.size<10000){const f=pending.pop();if(!f||seen.has(f))continue;seen.add(f);if(typeof f.memoizedProps?.store?.getState==='function'){store=f.memoizedProps.store;break;}pending.push(f.child,f.sibling,f.alternate);}
 if(!store)return empty('login_required');
 function project(ids:string[],expected?:string):RuntimeSnapshot {
  const s=store!.getState(),self=s.auth?.profile?.mid;
  if(typeof self!=='string'||!self)return empty('login_required');
  if(expected&&self!==expected)return {...empty('account_changed'),accountName:s.auth.profile.displayName};
  if(!s.message?.entities||!s.messageBox?.entities)return empty('unsupported');
  const maps=(value:Row)=>Object.values(value??{}) as Row[];
  const values=(value:Row)=>maps(value).flatMap(Object.values) as Row[];
  const boxes=values(s.messageBox.entities),all=values(s.message.entities);
  const names=[...maps(s.contact?.entities),...maps(s.talkChat?.entities),...maps(s.room?.entities)];
  const name=(id:string)=>{const e=names.map(m=>m[id]).find(Boolean);return e?.displayName||e?.chatName||e?.name||null;};
  const byId=new Map(all.map(m=>[m.id,m]));
  const candidates=new Map(boxes.filter(b=>typeof b.id==='string').map(b=>[b.id,b]));
  const blocked=new Set(Array.isArray(s.contact?.blockedContactList?.data)?s.contact.blockedContactList.data:[]);
  const add=(ids:unknown,kind:number)=>{if(Array.isArray(ids))for(const id of ids)if(typeof id==='string'&&id!==self&&(kind!==0||!blocked.has(id))&&!candidates.has(id))candidates.set(id,{id,midType:kind,unreadCount:0,lastMessages:[],metadataOnly:true});};
  // Use eligible friend/joined-group lists, not every cached group member,
  // blocked contact or invitation that happens to have an entity record.
  add(s.contact?.contactList?.data,0);
  add(s.talkChat?.talkChatList?.data?.joinedList,2);
  const chats:RuntimeChat[]=[...candidates.values()].map(b=>{
   const times=(Array.isArray(b.lastMessages)?b.lastMessages:[]).map((id:string)=>Number(byId.get(id)?.createdTime)||0);
   const time=Math.max(0,...times);
   return {id:b.id,title:name(b.id)||`Conversation ${b.id.slice(-6)}`,titleKnown:!!name(b.id),kind:b.midType===0?'direct':b.midType===2?'group':'unknown',unreadCount:Number(b.unreadCount)||0,latestMessageAt:time||null,historyReady:!b.metadataOnly};
  });
  const selected=new Set(ids),messages:RuntimeMessage[]=[];
  const types:Record<number,string>={0:'text',1:'image',2:'video',3:'audio',7:'sticker',13:'contact',14:'file',15:'location'};
  let invalidRecords=0;
  for(const m of all){
   if(selected.size&&(typeof m.toType!=='number'||typeof m.to!=='string')){invalidRecords++;continue;}
   const chatId=m.toType===0&&m.to===self?m.from:m.to;
   if(!selected.has(chatId))continue;
   const timestamp=Number(m.createdTime);
   if(typeof m.id!=='string'||typeof m.from!=='string'||!Number.isSafeInteger(timestamp)||timestamp<=0||timestamp>8640000000000000){invalidRecords++;continue;}
   const type=types[m.contentType]??'unknown',meta=m.contentMetadata??{};
   const attachment:Record<string,string|number>={type};
   // Keep media metadata; exclude encryption keys, chunks, signed URLs and tokens.
   for(const k of ['FILE_NAME','FILE_SIZE','STKID','STKPKGID','STKVER','DURATION','CONTENT_TYPE','LATITUDE','LONGITUDE','TITLE','ADDRESS']){
    if(typeof meta[k]==='string'||typeof meta[k]==='number')attachment[k]=meta[k];
   }
   messages.push({id:m.id,chatId,senderId:m.from,senderName:m.from===self?s.auth.profile.displayName??null:name(m.from),direction:m.from===self?'outgoing':'incoming',type,text:typeof m.text==='string'&&m.text.length?m.text:null,createdMs:timestamp,attachments:type==='text'?[]:[attachment],platformContentType:Number(m.contentType)});
  }
  return {state:s.common?.isOffline||s.common?.isSseDisconnected?'offline':'ready',accountId:self,accountName:s.auth.profile.displayName??'LINE account',chats,messages,observedAt:new Date().toISOString(),invalidRecords};
 }
 if(config.mode==='snapshot')return project(config.selectedIds,config.expectedAccount);
 if(typeof store.subscribe!=='function')return empty('unsupported');
 globals[key]?.stop();
 const observer:Row={selectedIds:config.selectedIds,expectedAccount:config.expectedAccount};
 observer.emit=()=>{
  try{void globals[config.binding](project(observer.selectedIds,observer.expectedAccount)).catch(()=>{});}
  catch{void globals[config.binding](empty('unsupported')).catch(()=>{});}
 };
 observer.stop=store.subscribe(observer.emit);globals[key]=observer;observer.emit();
 return {installed:true};
}

export class RuntimeSource {
 private browser?:Browser;private page?:Page;private installed=false;
 private binding=`__lineArchiveCollector_${randomUUID().replaceAll('-','')}`;
 private timer?:ReturnType<typeof setInterval>;private busy=false;
 private selectedIds:string[]=[];private expectedAccount?:string;
 private receive?:(snapshot:RuntimeSnapshot)=>void;private failed?:(error?:unknown)=>void;
 constructor(private cdpUrl:string){}
 configure(ids:string[],account?:string){this.selectedIds=[...ids];this.expectedAccount=account;void this.update();}
 private async update(){if(this.page&&this.installed)try{await this.page.evaluate(runtimeBridge,{mode:'update' as const,binding:this.binding,selectedIds:this.selectedIds,expectedAccount:this.expectedAccount});}catch{this.installed=false;this.failed?.({code:'EXTENSION_OBSERVER_FAILED'});}}
 private async ensurePage(){
  if(!this.browser?.isConnected()){
   try{this.browser=await chromium.connectOverCDP(this.cdpUrl,{timeout:3000});}
   catch{throw Object.assign(new Error('Cannot connect to browser debugging.'),{code:'CDP_UNAVAILABLE'});}
   this.page=undefined;this.installed=false;
  }
  if(!this.page||this.page.isClosed()){this.page=this.browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().startsWith('chrome-extension://ophjlpahpchlmihnnnihgmmeilfjmjjc/index.html'));this.installed=false;}
  if(!this.page)throw Object.assign(new Error('LINE page unavailable.'),{code:'LINE_PAGE_MISSING'});return this.page;
 }
 async read(ids=this.selectedIds){const page=await this.ensurePage();return await page.evaluate(runtimeBridge,{mode:'snapshot' as const,binding:this.binding,selectedIds:ids,expectedAccount:this.expectedAccount}) as RuntimeSnapshot;}
 start(receive:(snapshot:RuntimeSnapshot)=>void,failed:(error?:unknown)=>void){this.receive=receive;this.failed=failed;void this.tick();this.timer=setInterval(()=>void this.tick(),3000);}
 private async tick(){
  if(this.busy)return;this.busy=true;
  try{
   const page=await this.ensurePage();
   if(!this.installed){
    await page.exposeFunction(this.binding,(snapshot:RuntimeSnapshot)=>this.receive?.(snapshot)).catch(e=>{if(!String(e).includes('already registered'))throw e;});
    const r=await page.evaluate(runtimeBridge,{mode:'observe' as const,binding:this.binding,selectedIds:this.selectedIds,expectedAccount:this.expectedAccount});
    this.installed='installed'in r&&r.installed;
    if(!this.installed)this.receive?.(r as RuntimeSnapshot);
   }
   // A heartbeat detects auth/transport changes even without message updates.
   this.receive?.(await this.read());
  }catch(error){this.installed=false;this.failed?.(error);}
  finally{this.busy=false;}
 }
 async close(){if(this.timer)clearInterval(this.timer);try{await this.page?.evaluate(runtimeBridge,{mode:'stop' as const,binding:this.binding,selectedIds:[]});}catch{}await this.browser?.close().catch(()=>{});}
}
