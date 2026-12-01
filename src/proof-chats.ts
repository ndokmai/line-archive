import { chromium } from 'playwright-core';
export async function listProofChats(cdpUrl: string) {
 const browser=await chromium.connectOverCDP(cdpUrl,{timeout:5000});
 try {
  const page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().startsWith('chrome-extension://ophjlpahpchlmihnnnihgmmeilfjmjjc/'));
  if(!page)throw new Error('LINE page unavailable.');
  return await page.evaluate(async()=>{
   type Item=Record<string,any>;
   const root=document.getElementById('root') as (HTMLElement & Item)|null;
   const key=Object.keys(root??{}).find(k=>k.startsWith('__reactContainer$'));
   const queue:Item[]=key?[root![key]]:[],seen=new Set();let state:Item|undefined;
   while(queue.length&&seen.size<10000){const f=queue.pop();if(!f||seen.has(f))continue;seen.add(f);if(typeof f.memoizedProps?.store?.getState==='function'){state=f.memoizedProps.store.getState();break;}queue.push(f.child,f.sibling,f.alternate);}
   if(!state)throw new Error('LINE runtime unavailable.');
   const maps=(v:Item|undefined)=>Object.values(v??{}) as Item[];
   const boxes=maps(state.messageBox?.entities).flatMap(Object.values) as Item[];
   const messages=new Map((maps(state.message?.entities).flatMap(Object.values) as Item[]).map(m=>[m.id,m]));
   const names=[...maps(state.contact?.entities),...maps(state.talkChat?.entities),...maps(state.room?.entities)];
   return Promise.all(boxes.map(async box=>{
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(box.id));
    const chatHash=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
    const entity=names.map(map=>map[box.id]).find(Boolean);
    const times=(box.lastMessages??[]).map((id:string)=>Number(messages.get(id)?.createdTime)||0);
    const time=Math.max(0,...times);
    return {chatHash,title:entity?.displayName||entity?.chatName||entity?.name||`Conversation ${chatHash.slice(0,8)}`,unreadCount:Number(box.unreadCount)||0,latestMessageAt:time?new Date(time).toISOString():null};
   }));
  });
 }finally{await browser.close();}
}
