import {observeHistoryNetwork,type HistoryNetworkEntry,type HistoryStage} from './history-network.js';
import {chromium,type Browser,type Page,type CDPSession,type Request} from 'playwright-core';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';import {createHash,randomUUID} from 'node:crypto';
export class HistoryPagingError extends Error {}
export interface HistoryDiagnostic {
 stage:HistoryStage;
 outcome:'rejected'|'timeout'|'aborted';
 code?:number|string;
 httpStatus?:number;
 httpStatusSource?:'client'|'matched_response';
 network?:HistoryNetworkEntry[];
}
export class ChatHistoryRequestError extends HistoryPagingError {
 constructor(readonly diagnostic:HistoryDiagnostic){
  super('LINE could not load this conversation’s available messages. Previously archived data was preserved.');
 }
}

function historyDiagnostic(stage:HistoryStage,failure:Omit<HistoryDiagnostic,'stage'|'network'|'httpStatusSource'>,network:HistoryNetworkEntry[]):HistoryDiagnostic {
 const statuses=[...new Set(network.filter(e=>e.operation===stage&&e.status!==undefined&&e.status>=400).map(e=>e.status!))];
 const httpStatus=failure.httpStatus??(statuses.length===1?statuses[0]:undefined);
 return {...failure,stage,httpStatus,httpStatusSource:failure.httpStatus?'client':httpStatus?'matched_response':undefined,network};
}

// Run inside the client. Return only allowlisted transport metadata, never the
// upstream exception message or response body, which can contain private data.
const rejectionDetails=`(action)=>{
 const codes=['ECONNRESET','ETIMEDOUT','ERR_NETWORK','ERR_BAD_REQUEST','ERR_BAD_RESPONSE','UNAUTHORIZED','FORBIDDEN','NOT_FOUND','RATE_LIMITED','NOT_A_MEMBER','INVALID_MID','INTERNAL_ERROR'];
 const payload=action.payload, error=action.error;
 const code=[payload?.code,payload?.errorCode,payload?.error?.code,error?.code].find(value=>Number.isInteger(value)&&Math.abs(value)<=65535||codes.includes(value));
 const httpStatus=[payload?.httpStatus,payload?.status,payload?.statusCode,payload?.response?.status,payload?.error?.status,payload?.error?.response?.status,error?.statusCode,error?.status,error?.response?.status].find(value=>Number.isInteger(value)&&value>=400&&value<=599);
 return {outcome:timedOut?'timeout':action.meta?.aborted?'aborted':'rejected',code,httpStatus};
}`;
export interface HistoryPage {ids:string[];nextAnchor:string|null;allBefore:number|null}
export interface HistoryPagingClient {open(accountId:string):Promise<void>;anchor(chatId:string):Promise<string|null>;older(chatId:string,anchorId:string):Promise<HistoryPage>;close():Promise<void>}
const reviewedHash='2912a06d868c2829636be1613c622f28807efe74a7868cfb143678a38b80cc2a';
const storeExpression=`(()=>{const root=document.getElementById('root'),key=Object.keys(root??{}).find(k=>k.startsWith('__reactContainer$')),queue=key?[root[key]]:[],seen=new Set();while(queue.length&&seen.size<10000){const f=queue.pop();if(!f||seen.has(f))continue;seen.add(f);if(typeof f.memoizedProps?.store?.getState==='function')return f.memoizedProps.store;queue.push(f.child,f.sibling,f.alternate);}throw new Error('Store unavailable.');})()`;
export class HistoryPager implements HistoryPagingClient {
 private browser?:Browser;private page?:Page;private session?:CDPSession;private storeId='';private actionId='';private metadataId='';private recentId='';private account='';
 private directoryActions=new Map<string,string>();
 private group=`archive-history-${randomUUID()}`;private acknowledgements=0;private sends=0;
 constructor(private cdpUrl:string){}
 private observe=(request:Request)=>{try{const path=new URL(request.url()).pathname;if(path.includes('/sendChatChecked'))this.acknowledgements++;if(path.endsWith('/sendMessage'))this.sends++;}catch{}};
 async open(accountId:string){
  this.account=accountId;
  this.browser=await chromium.connectOverCDP(this.cdpUrl,{timeout:5000});
  this.page=this.browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().startsWith('chrome-extension://ophjlpahpchlmihnnnihgmmeilfjmjjc/index.html'));
  if(!this.page)throw new HistoryPagingError('Open LINE and finish login before fetching history.');
  this.session=await this.page.context().newCDPSession(this.page);
  const manifest=await this.session.send('Runtime.evaluate',{expression:'chrome.runtime.getManifest().version',returnByValue:true});
  if(manifest.result.value!=='3.7.2')throw new HistoryPagingError('This LINE version has not been verified for history paging. Use cache-only import until the adapter is updated.');
  let hash='';try{hash=createHash('sha256').update(readFileSync(join(process.env.LINE_ARCHIVE_PROFILE_DIR??'./profile','Default/Extensions/ophjlpahpchlmihnnnihgmmeilfjmjjc/3.7.2_0/static/js/main.js'))).digest('hex');}catch{}
  if(hash!==reviewedHash)throw new HistoryPagingError('The LINE extension build changed. History paging is disabled until it is reviewed.');
  const store=await this.session.send('Runtime.evaluate',{expression:storeExpression,objectGroup:this.group});
  if(!store.result.objectId)throw new HistoryPagingError('LINE runtime unavailable. Reconnect and try again.');this.storeId=store.result.objectId;
  const functions=await this.session.send('Runtime.evaluate',{expression:`(()=>{const root=document.getElementById('root'),key=Object.keys(root??{}).find(k=>k.startsWith('__reactContainer$')),queue=key?[root[key]]:[],seen=new Set(),out=[];while(queue.length&&seen.size<10000&&out.length<12){const f=queue.shift();if(!f||seen.has(f))continue;seen.add(f);if(typeof f.type==='function'&&!out.includes(f.type))out.push(f.type);queue.push(f.child,f.sibling);}return out;})()`,objectGroup:this.group});
  const candidates=await this.session.send('Runtime.getProperties',{objectId:functions.result.objectId!,ownProperties:true});
  const needed=[['XC','fetchPrevMessageList','message/fetchPrevMessageList'],['XC','fetchMessageLists','message/fetchMessageLists'],['uA','fetchMessageBoxes','messageBox/fetchMessageBoxes'],['rb','fetchAllContacts','contact/fetchAllContacts'],['rb','fetchContacts','contact/fetchContacts'],['AA','fetchAllTalkChats','talkChat/fetchAllTalkChats'],['AA','fetchTalkChats','talkChat/fetchTalkChats']];
  const resolved=new Map<string,string>();
  for(const candidate of candidates.result.filter(p=>/^\d+$/.test(p.name))){
   const fn=await this.session.send('Runtime.getProperties',{objectId:candidate.value!.objectId!,ownProperties:true});
   const scopesId=fn.internalProperties?.find(p=>p.name==='[[Scopes]]')?.value?.objectId;if(!scopesId)continue;
   const scopes=await this.session.send('Runtime.getProperties',{objectId:scopesId,ownProperties:true});
   for(const scope of scopes.result.filter(p=>/^\d+$/.test(p.name)&&p.value?.objectId&&p.value.description!=='Global')){
    const vars=await this.session.send('Runtime.getProperties',{objectId:scope.value!.objectId!,ownProperties:true});
    for(const [container,method,prefix] of needed){
     if(resolved.has(prefix))continue;
     const actions=vars.result.find(v=>v.name===container&&v.value?.objectId);if(!actions)continue;
     const methods=await this.session.send('Runtime.getProperties',{objectId:actions.value!.objectId!,ownProperties:true});
     const action=methods.result.find(m=>m.name===method&&m.value?.type==='function');if(!action)continue;
     const fields=await this.session.send('Runtime.getProperties',{objectId:action.value!.objectId!,ownProperties:true});
     if(fields.result.some(p=>p.name==='typePrefix'&&p.value?.value===prefix))resolved.set(prefix,action.value!.objectId!);
    }
    if(resolved.size===needed.length)break;
   }
   if(resolved.size===needed.length)break;
  }
  this.directoryActions=resolved;
  this.actionId=resolved.get('message/fetchPrevMessageList')??'';
  this.recentId=resolved.get('message/fetchMessageLists')??'';
  this.metadataId=resolved.get('messageBox/fetchMessageBoxes')??'';
  if(!this.actionId||!this.recentId||!this.metadataId)throw new HistoryPagingError('The verified LINE history actions are unavailable. Reconnect LINE or use cache-only import.');
  this.page.context().on('request',this.observe);
 }
 private async inspect(chatId:string,ids?:string[]){
  if(!this.session)throw new HistoryPagingError('History connection unavailable.');
  const r=await this.session.send('Runtime.callFunctionOn',{objectId:this.storeId,functionDeclaration:`function(account,chatId,ids){
   if(!['#/chats','#/friends'].includes(location.hash)||document.querySelector('div[data-is-dropzone="true"][data-mid]'))return {error:'chat_open'};
   const s=this.getState();if(s.auth?.profile?.mid!==account)return {error:'account_changed'};
   if(s.common?.isOffline||s.common?.isSseDisconnected)return {error:'offline'};
   const box=Object.values(s.messageBox.entities).flatMap(Object.values).find(b=>b.id===chatId);if(!box)return {unread:null,lastSeen:null,messages:[]};
   const all=Object.values(s.message.entities).flatMap(Object.values);
   const messages=all.filter(m=>(m.from===chatId||m.to===chatId)&&(!ids||ids.includes(m.id))).map(m=>({id:m.id,createdMs:Number(m.createdTime),deliveredMs:Number(m.deliveredTime??m.createdTime)})).filter(m=>Number.isFinite(m.createdMs)&&Number.isFinite(m.deliveredMs)).sort((a,b)=>a.deliveredMs-b.deliveredMs||a.id.localeCompare(b.id));
   return {unread:Number(box.unreadCount),lastSeen:box.lastSeenMessageId??'',messages};
  }`,arguments:[{value:this.account},{value:chatId},{value:ids??null}],returnByValue:true});
  const v=r.result.value;
  if(r.exceptionDetails||!v)throw new HistoryPagingError('LINE history state could not be read. Committed messages were preserved.');
  if(v.error==='chat_open')throw new HistoryPagingError('Close chat rooms in the LINE browser before fetching history. The archive will not navigate or mark chats read.');
  if(v.error)throw new HistoryPagingError('LINE is offline, the account changed, or the chat is unavailable. Reconnect and retry.');
  if(v.unread!==null&&!Number.isFinite(v.unread))throw new HistoryPagingError('Unexpected LINE unread state; stopped history paging.');
  return v as {unread:number|null;lastSeen:string|null;messages:{id:string;createdMs:number;deliveredMs:number}[]};
 }
 private unchanged(before:{unread:number|null;lastSeen:string|null},after:{unread:number|null;lastSeen:string|null}){
  if(before.unread!==null&&(after.unread===null||after.unread<before.unread)||before.lastSeen!==null&&after.lastSeen!==before.lastSeen||this.acknowledgements||this.sends)throw new HistoryPagingError('LINE read state changed during loading. Import stopped; committed messages remain available.');
 }
 private async load(actionId:string,args:object,chatId:string,stage:HistoryStage){
  const before=await this.inspect(chatId);if(this.acknowledgements||this.sends)throw new HistoryPagingError('Read-state activity was observed. Keep LINE chat rooms closed.');
  const thunk=await this.session!.send('Runtime.callFunctionOn',{objectId:actionId,functionDeclaration:'function(args){return this(args);}',arguments:[{value:args}],objectGroup:this.group});
  if(thunk.exceptionDetails||!thunk.result.objectId)throw new HistoryPagingError('Cannot prepare the verified LINE metadata loader.');
  const {result:result,network}=await observeHistoryNetwork(this.page!.context(),this.page!,async()=>{
   const response=await this.session!.send('Runtime.callFunctionOn',{objectId:this.storeId,functionDeclaration:`async function(thunk,account){
   if(!['#/chats','#/friends'].includes(location.hash)||document.querySelector('div[data-is-dropzone="true"][data-mid]')||this.getState().auth?.profile?.mid!==account)return {blocked:true};
   let timedOut=false;
   const pending=this.dispatch(thunk),timer=setTimeout(()=>{timedOut=true;pending.abort();},20000);
   try{
    const action=await pending;
    return action.error||action.meta?.requestStatus!=='fulfilled'?{failure:(${rejectionDetails})(action)}:{ok:true};
   }finally{clearTimeout(timer);}
  }`,arguments:[{objectId:thunk.result.objectId},{value:this.account}],awaitPromise:true,returnByValue:true});
   await new Promise(resolve=>setTimeout(resolve,300));
   return response;
  });this.unchanged(before,await this.inspect(chatId));
  const value=result.result.value;
  if(result.exceptionDetails||value?.blocked||!value)throw new HistoryPagingError('LINE changed state or the client could not run the message loader. Keep LINE connected on the chat list and retry.');
  if(value.failure)throw new ChatHistoryRequestError(historyDiagnostic(stage,value.failure,network));
  if(!value.ok)throw new HistoryPagingError('Unexpected reply from the LINE message loader.');
 }
 private async directoryState(){
  const r=await this.session!.send('Runtime.callFunctionOn',{objectId:this.storeId,functionDeclaration:`function(account){
   if(!['#/chats','#/friends'].includes(location.hash)||document.querySelector('div[data-is-dropzone="true"][data-mid]'))return {error:true};
   const s=this.getState();if(s.auth?.profile?.mid!==account||s.common?.isOffline||s.common?.isSseDisconnected)return {error:true};
   const boxes=Object.values(s.messageBox.entities).flatMap(Object.values);
   return {contacts:s.contact.contactList?.data??[],groups:s.talkChat.talkChatList?.data?.joinedList??[],markers:boxes.map(b=>({id:b.id,unread:Number(b.unreadCount),lastSeen:b.lastSeenMessageId??''}))};
  }`,arguments:[{value:this.account}],returnByValue:true});
  if(r.exceptionDetails||r.result.value?.error)throw new HistoryPagingError('Keep LINE on its chat-list screen and reconnect the original account before refreshing chats.');
  return r.result.value as {contacts:string[];groups:string[];markers:{id:string;unread:number;lastSeen:string}[]};
 }
 private async directoryAction(prefix:string,arg:number|object){
  const actionId=this.directoryActions.get(prefix);if(!actionId)throw new HistoryPagingError('The verified LINE directory loader is unavailable.');
  const before=await this.directoryState();if(this.acknowledgements||this.sends)throw new HistoryPagingError('LINE read-state activity was observed. Refresh stopped.');
  const thunk=await this.session!.send('Runtime.callFunctionOn',{objectId:actionId,functionDeclaration:'function(arg){return this(arg);}',arguments:[{value:arg}],objectGroup:this.group});
  if(thunk.exceptionDetails||!thunk.result.objectId)throw new HistoryPagingError('Cannot prepare the verified directory read.');
  const response=await this.session!.send('Runtime.callFunctionOn',{objectId:this.storeId,functionDeclaration:`async function(thunk,account){
   if(!['#/chats','#/friends'].includes(location.hash)||document.querySelector('div[data-is-dropzone="true"][data-mid]')||this.getState().auth?.profile?.mid!==account)return {error:true};
   const pending=this.dispatch(thunk),timer=setTimeout(()=>pending.abort(),20000);
   try{const a=await pending;return {error:!!a.error||a.meta?.requestStatus!=='fulfilled'};}finally{clearTimeout(timer);}
  }`,arguments:[{objectId:thunk.result.objectId},{value:this.account}],awaitPromise:true,returnByValue:true});
  const after=await this.directoryState();
  for(const previous of before.markers){const current=after.markers.find(m=>m.id===previous.id);if(current&&(current.unread<previous.unread||current.lastSeen!==previous.lastSeen))throw new HistoryPagingError('LINE read state changed. Directory refresh stopped.');}
  if(this.acknowledgements||this.sends)throw new HistoryPagingError('LINE read-state activity was observed. Directory refresh stopped.');
  if(response.exceptionDetails||response.result.value?.error)throw new HistoryPagingError('LINE could not refresh the contact/group directory. Existing selections are preserved.');
 }
 async refreshDirectory(){
  await this.directoryAction('contact/fetchAllContacts',1);
  await this.directoryAction('talkChat/fetchAllTalkChats',1);
  const ids=await this.directoryState();
  if(ids.contacts.length)await this.directoryAction('contact/fetchContacts',{mids:ids.contacts,forcibly:true,syncReason:1});
  if(ids.groups.length)await this.directoryAction('talkChat/fetchTalkChats',{mids:ids.groups,forcibly:true,syncReason:1});
  return {contacts:ids.contacts.length,joinedGroups:ids.groups.length};
 }
 async anchor(chatId:string){
  let state=await this.inspect(chatId);
  if(state.unread===null){await this.load(this.metadataId,{mids:[chatId],forcibly:true,syncReason:1},chatId,'conversation_details');state=await this.inspect(chatId);}
  {await this.load(this.recentId,{messageBoxIdList:[chatId],messagesCount:50},chatId,'recent_messages');state=await this.inspect(chatId);}
  return state.messages.at(-1)?.id??null;
 }
 async older(chatId:string,anchorId:string):Promise<HistoryPage>{
  const before=await this.inspect(chatId);if(this.acknowledgements||this.sends)throw new HistoryPagingError('Read-state activity was observed in LINE. History paging stopped; keep LINE chat rooms closed.');
  const thunk=await this.session!.send('Runtime.callFunctionOn',{objectId:this.actionId,functionDeclaration:'function(chatId,anchorId){return this({messageBoxId:chatId,endMessageId:anchorId,syncReason:1});}',arguments:[{value:chatId},{value:anchorId}],objectGroup:this.group});
  if(thunk.exceptionDetails||!thunk.result.objectId)throw new HistoryPagingError('Could not prepare the verified history action.');
  const {result:response,network}=await observeHistoryNetwork(this.page!.context(),this.page!,async()=>{
   const response=await this.session!.send('Runtime.callFunctionOn',{objectId:this.storeId,functionDeclaration:`async function(thunk,account,chatId,anchor){
   if(!['#/chats','#/friends'].includes(location.hash)||document.querySelector('div[data-is-dropzone="true"][data-mid]'))return {blocked:true};
   const s=this.getState();if(s.auth?.profile?.mid!==account||!s.message.entities.messages[anchor])return {blocked:true};
   let timedOut=false;
   const pending=this.dispatch(thunk);const timer=setTimeout(()=>{timedOut=true;pending.abort();},20000);
   try{const action=await pending;return action.error||action.meta?.requestStatus!=='fulfilled'?{failure:(${rejectionDetails})(action)}:{ids:Array.isArray(action.payload)?action.payload:null};}finally{clearTimeout(timer);}
  }`,arguments:[{objectId:thunk.result.objectId},{value:this.account},{value:chatId},{value:anchorId}],awaitPromise:true,returnByValue:true});
   await new Promise(resolve=>setTimeout(resolve,300));
   return response;
  });
  const after=await this.inspect(chatId);
  this.unchanged(before,after);
  const value=response.result.value;
  if(!response.exceptionDetails&&value?.failure)throw new ChatHistoryRequestError(historyDiagnostic('older_page',value.failure,network));
  if(response.exceptionDetails||value?.blocked||!Array.isArray(value?.ids)||value.ids.some((id:unknown)=>typeof id!=='string'))throw new HistoryPagingError('LINE could not return a valid history page. Previously committed pages were preserved.');
  const ids=[...new Set(value.ids as string[])].filter(id=>id!==anchorId);
  const page=await this.inspect(chatId,ids);
  if(page.messages.length!==ids.length)throw new HistoryPagingError('Some returned LINE history records are unavailable. Import stopped before skipping a page.');
  return {ids,nextAnchor:page.messages[0]?.id??null,allBefore:page.messages.length?Math.max(...page.messages.map(m=>m.createdMs)):null};
 }
 async close(){this.page?.context().off('request',this.observe);if(this.session){await this.session.send('Runtime.releaseObjectGroup',{objectGroup:this.group}).catch(()=>{});await this.session.detach().catch(()=>{});}await this.browser?.close().catch(()=>{});}
}
