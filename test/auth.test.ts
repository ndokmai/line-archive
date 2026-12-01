import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
test('first-run auth, CSRF, private routes, revocation and persistence',async()=>{
 const data=await mkdtemp(join(tmpdir(),'line-auth-'));
 let child:ReturnType<typeof spawn>|undefined;
 async function start(){
  child=spawn(process.execPath,['--import','tsx','src/server.ts'],{env:{...process.env,DATA_DIR:data,BIND_HOST:'127.0.0.1',PORT:'18787',LINE_ARCHIVE_PUBLIC_ORIGIN:'https://line.example.test',CDP_URL:'http://127.0.0.1:1'},stdio:'pipe'});
  let ready=false;child.stdout?.on('data',()=>{ready=true;});
  let logs='';child.stderr?.on('data',d=>logs+=d.toString());
  for(let i=0;i<100;i++){
   if(child.exitCode!==null)throw new Error(logs);
   try{if(ready && (await fetch('http://127.0.0.1:18787/health')).ok)return;}catch{}
   await new Promise(r=>setTimeout(r,50));
  }throw new Error('Server startup timeout');
 }
 async function stop(){if(child&&child.exitCode===null){const done=once(child,'exit');child.kill();await done;}}
 const origin='http://127.0.0.1:18787';
 // Send the proxy's Host explicitly. Fetch replaces Host with the URL authority.
 function proxyRequest(url:string,method:string,headers:Record<string,string>,body?:string):Promise<Response>{
  return new Promise((resolve,reject)=>{
   const req=httpRequest(url,{method,headers},res=>{
    const chunks:Buffer[]=[];
    res.on('data',chunk=>chunks.push(chunk));
    res.on('error',reject);
    res.on('end',()=>{
     const headers=new Headers();
     for(const [name,value] of Object.entries(res.headers))if(value!==undefined)headers.set(name,Array.isArray(value)?value.join(', '):value);
     resolve(new Response(res.statusCode===204?null:Buffer.concat(chunks),{status:res.statusCode,headers}));
    });
   });
   req.on('error',reject);req.end(body);
  });
 }
 const api=(path:string,body?:unknown,headers:Record<string,string>={})=>{
  const url=`${origin}/api/v1/${path}`;
  const method=body===undefined?'GET':'POST';
  const requestHeaders={'Content-Type':'application/json',...headers};
  const json=body===undefined?undefined:JSON.stringify(body);
  return headers.Host?proxyRequest(url,method,requestHeaders,json):fetch(url,{method,headers:requestHeaders,body:json});
 };
 try{
  await start();
  assert.equal((await api('auth').then(r=>r.json())).setupRequired,true);
  assert.equal((await api('inspect',{})).status,401);
  assert.equal((await api('proof/chats')).status,401);
  assert.equal((await api('messages')).status,401);
  assert.equal((await api('proof/runs',{})).status,401);
  assert.equal((await fetch(`${origin}/novnc/novnc.js`)).status,401);
  assert.equal((await api('auth',{password:'test-password-long',setup:true})).status,403);
  const publicHost='line.example.test',publicOrigin='https://line.example.test';
  const remoteHeaders={Host:publicHost,Origin:publicOrigin};
  const remoteSetup=await api('auth',{password:'test-password-long',setup:true},remoteHeaders);
  assert.equal(remoteSetup.status,403);
  assert.match((await remoteSetup.json()).error,/local dashboard or SSH tunnel/);
  const untrusted=await proxyRequest(`${origin}/health`,'GET',{Host:'untrusted.example.test','X-Forwarded-Host':publicHost});
  assert.equal(untrusted.status,403);
  const login=await api('auth',{password:'test-password-long',setup:true,remember:true},{Origin:origin});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie')!.split(';')[0];
  assert.match(login.headers.get('set-cookie')!,/HttpOnly/);
  const {csrf}=await login.json();
  const remoteLogin=await api('auth',{password:'test-password-long'},remoteHeaders);
  assert.equal(remoteLogin.status,200);
  assert.match(remoteLogin.headers.get('set-cookie')!,/; Secure(?:;|$)/);
  assert.match(remoteLogin.headers.get('content-security-policy')!,/wss:\/\/line\.example\.test/);
  assert.doesNotMatch(login.headers.get('set-cookie')!,/; Secure/);
  const remoteSession=remoteLogin.headers.get('set-cookie')!.split(';')[0];
  const remoteCsrf=(await remoteLogin.json()).csrf;
  const remoteLogoutHeaders={...remoteHeaders,Cookie:remoteSession,'X-CSRF-Token':remoteCsrf};
  assert.equal((await api('logout',{}, {...remoteLogoutHeaders,Origin:origin})).status,403);
  const remoteLogout=await api('logout',{},remoteLogoutHeaders);
  assert.equal(remoteLogout.status,204);
  assert.match(remoteLogout.headers.get('set-cookie')!,/; Secure;/);
  assert.equal((await api('proof/runs',{}, {Cookie:cookie,Origin:origin})).status,403);
  assert.equal((await api('proof/runs',{chatHash:'bad'}, {Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf})).status,400);
  assert.equal((await api('proof/runs',undefined,{Cookie:cookie})).status,200);
  assert.equal((await fetch(`${origin}/novnc/novnc.js`,{headers:{Cookie:cookie}})).status,200);
  assert.equal((await api('logout',{}, {Cookie:cookie,Origin:origin})).status,403);
  assert.equal((await api('logout',{}, {Cookie:cookie,Origin:'https://evil.example','X-CSRF-Token':csrf})).status,403);
  const tokenResponse=await api('tokens',{label:'Integration test'},{Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf});
  assert.equal(tokenResponse.status,201);const token=await tokenResponse.json();
  assert.equal((await api('events')).status,401);
  assert.equal((await api('events',undefined,{Authorization:`Bearer ${token.token}`})).status,403);
  const logged=await api('events',undefined,{Cookie:cookie}).then(r=>r.json());
  assert.ok(logged.events.some((event:any)=>event.code==='service_started'));
  assert.ok(logged.events.some((event:any)=>event.code==='dashboard_access_rejected'));
  assert.equal((await api('messages',undefined,{Authorization:`Bearer ${token.token}`})).status,200);
  const mcp=(method:string,params:unknown={},headers:Record<string,string>={Authorization:`Bearer ${token.token}`})=>fetch(`${origin}/mcp`,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  assert.equal((await mcp('tools/list',{},{})).status,401);
  assert.equal((await mcp('tools/list',{}, {Cookie:cookie})).status,401);
  assert.equal((await mcp('tools/list',{}, {Authorization:`Bearer ${token.token}`,Origin:'https://evil.example'})).status,403);
  const initialized=await mcp('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1'}}).then(r=>r.json());
  assert.equal(initialized.result.serverInfo.name,'line-archive');
  const tools=await mcp('tools/list').then(r=>r.json());assert.equal(tools.result.tools.length,4);
  assert.ok(!tools.result.tools.some((t:any)=>t.name==='connection_setup'));
  const queried=await mcp('tools/call',{name:'fetch_messages',arguments:{from:'2026-11-25T09:00:00+07:00',to:'2026-11-25T10:00:00+07:00',sync:false}}).then(r=>r.json());
  assert.deepEqual(JSON.parse(queried.result.content[0].text).messages,[]);
  const invalid=await mcp('tools/call',{name:'fetch_messages',arguments:{from:'bad'}}).then(r=>r.json());assert.equal(invalid.result.isError,true);
  const concurrent=await Promise.all([mcp('tools/call',{name:'archive_status',arguments:{}}),mcp('tools/call',{name:'list_chats',arguments:{}})]);
  assert.ok(concurrent.every(r=>r.status===200));

  assert.equal((await api('proof/runs',undefined,{Authorization:`Bearer ${token.token}`})).status,403);
  assert.equal((await api('collection',{paused:true},{Authorization:`Bearer ${token.token}`})).status,403);
  const email={enabled:false,host:'smtp.example.test',port:587,secure:false,user:'test',password:'secret%literal',from:'archive@example.test',to:'maintainer@example.test'};
  assert.equal((await api('email')).status,401);
  assert.equal((await api('email',undefined,{Authorization:`Bearer ${token.token}`})).status,403);
  assert.equal((await api('email',email,{Cookie:cookie,Origin:origin})).status,403);
  const emailHeaders={Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf};
  const savedEmail=await api('email',email,emailHeaders);
  assert.equal(savedEmail.status,200);
  const emailView=await savedEmail.json();
  assert.equal(emailView.hasPassword,true);
  assert.ok(!('password'in emailView)&&!('smtp'in emailView));
  assert.equal((await api('email',{...email,password:''},emailHeaders)).status,200);
  const listed=await api('tokens',undefined,{Cookie:cookie}).then(r=>r.json());
  assert.ok(listed.tokens.every((t:any)=>!('token'in t)&&!('hash'in t)));
  assert.equal((await api(`tokens/${token.id}/revoke`,{}, {Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf})).status,204);
  assert.equal((await api('messages',undefined,{Authorization:`Bearer ${token.token}`})).status,401);
  assert.equal((await mcp('tools/list')).status,401);
  assert.equal((await api('messages?cursor=bad',undefined,{Cookie:cookie})).status,400);
  assert.equal((await api('auth',undefined,{Cookie:cookie}).then(r=>r.json())).authenticated,true);
  await stop();await start();
  assert.equal((await api('auth',undefined,{Cookie:cookie}).then(r=>r.json())).authenticated,true);
  assert.equal((await api('revoke-sessions',{}, {Cookie:cookie,Origin:origin,'X-CSRF-Token':csrf})).status,204);
  assert.equal((await api('auth',undefined,{Cookie:cookie}).then(r=>r.json())).authenticated,false);
  assert.equal((await api('auth').then(r=>r.json())).setupRequired,false);
 }finally{await stop();await rm(data,{recursive:true,force:true});}
});
