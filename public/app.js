const $=id=>document.getElementById(id);
let csrf,setupRequired,rfb;
async function request(path,body){
 const r=await fetch(`/api/v1/${path}`,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(csrf?{'X-CSRF-Token':csrf}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(!r.ok){let message='Request failed. Please sign in again if your session expired.';try{message=(await r.json()).error??message;}catch{}throw new Error(message);}
 return r.status===204?null:r.json();
}
function error(e){$('error').textContent=e.message;}
async function refresh(){const state=await request('auth');csrf=state.csrf;setupRequired=state.setupRequired;$('auth').hidden=state.authenticated;$('workspace').hidden=!state.authenticated;$('auth-title').textContent=setupRequired?'Create your local password':'Sign in';$('password').autocomplete=setupRequired?'new-password':'current-password';}
$('login').onsubmit=async e=>{e.preventDefault();$('error').textContent='';const button=e.submitter;button.disabled=true;try{await request('auth',{password:$('password').value,remember:$('remember').checked,setup:setupRequired});$('password').value='';await refresh();}catch(e){error(e);}finally{button.disabled=false;}};
function closeBrowser(){rfb?.disconnect();rfb=undefined;$('screen').hidden=true;$('screen').replaceChildren();}
$('show').onclick=async()=>{try{closeBrowser();const {default:RFB}=await import('/novnc/novnc.js');$('screen').hidden=false;rfb=new RFB($('screen'),`${location.protocol==='https:'?'wss':'ws'}://${location.host}/browser?csrf=${encodeURIComponent(csrf)}`);rfb.scaleViewport=true;rfb.resizeSession=false;rfb.addEventListener('disconnect',()=>{$('screen').hidden=true;});}catch(e){error(e);}};
$('hide').onclick=closeBrowser;
$('logout').onclick=async()=>{try{await request('logout',{});closeBrowser();await refresh();}catch(e){error(e);}};
$('revoke').onclick=async()=>{try{await request('revoke-sessions',{});closeBrowser();await refresh();}catch(e){error(e);}};
$('inspect').onclick=async()=>{$('inspect').disabled=true;try{$('report').textContent=JSON.stringify(await request('inspect',{}),null,2);}catch(e){error(e);}finally{$('inspect').disabled=false;}};


let proofChats=[],currentProofId,proofBusy=false;
function renderChats(){
 const selected=$('proof-chat').value,query=$('chat-search').value.toLocaleLowerCase();
 const options=proofChats.filter(c=>c.title.toLocaleLowerCase().includes(query)).map(c=>{
  const option=document.createElement('option');option.value=c.chatHash;
  option.textContent=`${c.title} · ${c.unreadCount} unread${c.latestMessageAt?' · '+new Date(c.latestMessageAt).toLocaleString(undefined,{timeZone:'Asia/Bangkok'}):''}`;return option;
 });
 $('proof-chat').replaceChildren(new Option('Choose a conversation',''),...options);
 if(options.some(o=>o.value===selected))$('proof-chat').value=selected;
 $('start-proof').disabled=!$('proof-chat').value||proofBusy;
}
$('load-chats').onclick=async()=>{try{$('load-chats').disabled=true;proofChats=(await request('proof/chats')).chats.sort((a,b)=>(b.latestMessageAt??'').localeCompare(a.latestMessageAt??''));renderChats();}catch(e){error(e);}finally{$('load-chats').disabled=false;}};
$('chat-search').oninput=renderChats;
$('proof-chat').onchange=()=>{$('start-proof').disabled=!$('proof-chat').value||proofBusy;};
function metric(label,value){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=String(value);return [dt,dd];}
async function loadProofs(){
 if($('workspace').hidden)return;
 const {runs}=await request('proof/runs');
 const active=runs.find(r=>['starting','watching'].includes(r.status));proofBusy=!!active;
 const run=runs.find(r=>r.id===currentProofId)??active??runs[0];
 $('proof-chat').disabled=proofBusy;$('start-proof').disabled=proofBusy||!$('proof-chat').value;$('stop-proof').disabled=!active;
 $('proof-history').replaceChildren(...runs.map(r=>{const li=document.createElement('li');li.textContent=`${r.title}: ${r.status}, ${Object.keys(r.newMessages??{}).length} new messages`;return li;}));
 if(!run)return;
 currentProofId=run.id;
 const messages=Object.entries(run.newMessages??{}).map(([hash,m])=>({...m,direction:m.direction??run.classifications?.find(c=>c.messageHash===hash)?.direction??'unknown'}));
 $('proof-status').textContent=run.status==='watching'?`Ready — watching ${run.title}. Ask the sender to send test messages to this exact chat.`:run.status==='starting'?`Starting the observer for ${run.title}. Wait for Ready before sending.`:`${run.title}: ${run.status}.${run.error?' '+run.error:''}`;
 $('proof-metrics').replaceChildren(...[
  ...metric('New message IDs',messages.length),...metric('Incoming messages',messages.filter(m=>m.direction==='incoming').length),...metric('Outgoing messages',messages.filter(m=>m.direction==='outgoing').length),...metric('Text messages with bodies',messages.filter(m=>m.contentType===0&&m.textLength>0).length),
  ...metric('Unread before test',run.unreadBefore??'Waiting'),...metric('Unread now',run.unreadNow??'Waiting'),
  ...metric('Last-seen marker',run.lastSeenBefore&&run.lastSeenNow?(run.lastSeenBefore===run.lastSeenNow?'Unchanged':'Changed — verify with sender'):'Waiting'),
  ...metric('Scope','Selected chat only; hashes and metadata')]);
 $('proof-confirm').hidden=run.status==='starting';
 if(run.confirmation)$('confirmation-status').textContent=`Checks saved at ${new Date(run.confirmation.confirmedAt).toLocaleTimeString()}.`;
}
$('start-proof').onclick=async()=>{try{
 $('start-proof').disabled=true;const r=await request('proof/runs',{chatHash:$('proof-chat').value});currentProofId=r.id;
 $('notification-retained').checked=false;$('sender-unread').checked=false;$('confirmation-status').textContent='';await loadProofs();
}catch(e){error(e);$('start-proof').disabled=false;}};
$('stop-proof').onclick=async()=>{try{const {runs}=await request('proof/runs');const active=runs.find(r=>['starting','watching'].includes(r.status));if(active)await request(`proof/runs/${active.id}/stop`,{});await loadProofs();}catch(e){error(e);}};
$('save-proof-confirm').onclick=async()=>{try{if(!currentProofId)return;await request(`proof/runs/${currentProofId}/confirm`,{notificationRetained:$('notification-retained').checked,senderUnread:$('sender-unread').checked});await loadProofs();}catch(e){error(e);}};
setInterval(()=>loadProofs().catch(error),2000);
refresh().then(loadProofs).catch(error);
