import {safeFailureCode} from './operational-events.js';
import {configureMaintainerAlerts, smtpTransport, type ArchiveIssue} from './maintainer-alerts.js';
import {mountMcp} from './mcp.js';
import {CatchUp} from './catch-up.js';
import {parseBoundary} from './message-query.js';
import express from 'express';
import argon2 from 'argon2';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { WebSocketServer } from 'ws';
import {HistoryPagingError} from './history-pager.js';
import { ArchiveStore } from './archive-store.js';
import { Collector, HistoryRunner } from './collector.js';
import { RuntimeSource } from './runtime-source.js';
import { randomUUID } from 'node:crypto';
import { secret, digest, equal, localOrigin, parsePublicOrigin, allowedOrigin as validateOrigin } from './security.js';
import { listProofChats } from './proof-chats.js';
import { ProofRuns } from './proof-runs.js';
import { inspectStorage } from './probe.js';
const port = Number(process.env.PORT ?? 8787);
const vncPort = Number(process.env.LINE_ARCHIVE_VNC_PORT ?? 5900);
const publicUrl = parsePublicOrigin(process.env.LINE_ARCHIVE_PUBLIC_ORIGIN);
const isPublicHost = (host: string | undefined) => publicUrl !== undefined && host === publicUrl.host;
const secureCookie = (host: string | undefined) => isPublicHost(host) ? '; Secure' : '';
const allowedOrigin = (origin: string | undefined, host: string | undefined) => validateOrigin(origin, host, port, publicUrl);
const dir = process.env.DATA_DIR ?? './data';
mkdirSync(dir, {recursive:true,mode:0o700});
const db = new DatabaseSync(`${dir}/archive.sqlite`);
db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS admin (id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires INTEGER NOT NULL);`);
const archive=new ArchiveStore(db);
archive.recordEvent('service_started');
const runtime=new RuntimeSource(process.env.CDP_URL??'http://127.0.0.1:9222');
const collector=new Collector(archive,runtime);
const imports=new HistoryRunner(archive,runtime);
const catchUp=new CatchUp(archive,imports,()=>collector.state==='ready'&&!refreshingChats);
let catchUpError = false;
function requestCatchUp(){
  try {
    const result=catchUp.request();
    catchUpError=false;
    return result;
  }catch(error){
    catchUpError=true;
    archive.recordEvent('catch_up_start_failed',error);
    console.error('Automatic LINE catch-up could not start.');
    return {state:'error'};
  }
}
const catchUpTimer=setInterval(requestCatchUp,60_000);
catchUpTimer.unref();
type EmailSettings = {enabled:boolean;smtp:string;from:string;to:string};
function emailSettings(): EmailSettings {
  const saved=archive.meta('email_settings');
  if(saved)return JSON.parse(saved);
  const {LINE_ARCHIVE_SMTP_URL:smtp='',LINE_ARCHIVE_ALERT_FROM:from='',LINE_ARCHIVE_ALERT_TO:to=''}=process.env;
  return {enabled:Boolean(smtp&&from&&to),smtp,from,to};
}
function emailView() {
  const settings=emailSettings();
  const url=settings.smtp?URL.parse(settings.smtp):null;
  return {enabled:settings.enabled,from:settings.from,to:settings.to,host:url?.hostname??'',port:Number(url?.port||(url?.protocol==='smtps:'?465:587)),secure:url?.protocol==='smtps:',user:decodeURIComponent(url?.username??''),hasPassword:Boolean(url?.password)};
}
function createAlerts() {
  const {enabled,smtp,from,to}=emailSettings();
  if(enabled)return configureMaintainerAlerts(
    () => archive.meta('maintainer_alert_delivered'),
    issue => archive.setMeta('maintainer_alert_delivered',issue??''),
    {LINE_ARCHIVE_SMTP_URL:smtp,LINE_ARCHIVE_ALERT_FROM:from,LINE_ARCHIVE_ALERT_TO:to},
    (code,error)=>archive.recordEvent(code,error),
  );
}
let maintainerAlerts:ReturnType<typeof createAlerts>;
function reloadAlerts(){
  try{maintainerAlerts=createAlerts();}
  catch(error){archive.recordEvent('smtp_configuration_failed',error);maintainerAlerts=undefined;}
}
reloadAlerts();
{
  const check = () => {
    let issue: ArchiveIssue | null = null;
    try {
      const state = collector.state;
      if (state === 'login_required' || state === 'account_changed' || state === 'unsupported' || state === 'storage_error') issue = state;
      else if (state !== 'ready') issue = 'collector_offline';
      else if (archive.meta('paused') !== 'true' && archive.selected().length) {
        const jobIssue = archive.meta('catch_up_issue');
        if (catchUpError) issue = 'catch_up_error';
        else if (jobIssue === 'failed') issue = 'catch_up_failed';
        else if (jobIssue === 'partial') issue = 'catch_up_partial';
        else if (collector.invalidRecords || collector.missingSelectedChatCount) issue = 'collector_incomplete';
      }
    } catch { issue = 'storage_error'; }
    void maintainerAlerts?.check(issue);
  };
  setInterval(check, 30_000).unref();
  check();
}
const app = express();
app.disable('x-powered-by');
app.use((req,res,next)=>{
  if (!localOrigin(req.headers.host,port) && !isPublicHost(req.headers.host)) return void res.sendStatus(403);
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}${publicUrl ? ` wss://${publicUrl.host}` : ''}; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'`}); next();
});
app.use(express.json({limit:'32kb'}));
function session(req: {headers:{cookie?:string}}) {
 const cookie = req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('session='))?.slice(8);
 if (!cookie) return undefined;
 return db.prepare('SELECT * FROM sessions WHERE id=? AND expires>?').get(digest(cookie),Date.now()) as {id:string;csrf:string;expires:number}|undefined;
}
app.get('/health',(_req,res)=>res.json({alive:true}));
app.get('/api/v1/auth', (req,res)=>{
 const s=session(req); res.json({setupRequired:!db.prepare('SELECT id FROM admin').get(),authenticated:!!s,...(s?{csrf:s.csrf}:{})});
});
let attempts: number[]=[];
app.post('/api/v1/auth',async(req,res)=>{
 if(!allowedOrigin(req.headers.origin,req.headers.host)){archive.recordEvent('dashboard_access_rejected');return void res.sendStatus(403);}
 attempts=attempts.filter(t=>t>Date.now()-60000);
 if(attempts.length>=5) return void res.status(429).json({error:'Please wait a minute before trying again.'});
 attempts.push(Date.now());
 const {password,remember,setup}=req.body ?? {};
 if(typeof password!=='string'||password.length<12||password.length>256) return void res.status(400).json({error:'Use a password of 12–256 characters.'});
 const admin=db.prepare('SELECT hash FROM admin').get() as {hash:string}|undefined;
 if(!admin){
   if(isPublicHost(req.headers.host)) return void res.status(403).json({error:'Create your admin password through the local dashboard or SSH tunnel first.'});
   if(setup!==true) return void res.sendStatus(409);
   const hash=await argon2.hash(password,{type:argon2.argon2id});
   // Recheck after asynchronous hashing to prevent concurrent first-user creation.
   if(db.prepare('SELECT id FROM admin').get()) return void res.sendStatus(409);
   db.prepare('INSERT INTO admin VALUES(1,?)').run(hash);
 } else if(setup===true || !await argon2.verify(admin.hash,password)){
   archive.recordEvent('dashboard_access_rejected');return void res.status(401).json({error:'Incorrect password.'});
 }
 const old=session(req); if(old) db.prepare('DELETE FROM sessions WHERE id=?').run(old.id);
 const token=secret(), csrf=secret(), seconds=remember===true?2592000:43200;
 db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
 db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),csrf,Date.now()+seconds*1000);
 res.setHeader('Set-Cookie',`session=${token}; HttpOnly; SameSite=Strict; Path=/${secureCookie(req.headers.host)}${remember===true?`; Max-Age=${seconds}`:''}`);
 res.json({csrf});
});
mountMcp(app,archive,()=>collector.status(),requestCatchUp,req=>{
 const bearer=req.headers.authorization;
 if(!bearer?.startsWith('Bearer '))return false;
 const row=db.prepare('SELECT id FROM archive_tokens WHERE hash=? AND revoked_at IS NULL').get(digest(bearer.slice(7))) as {id:string}|undefined;
 if(!row)return false;
 db.prepare('UPDATE archive_tokens SET last_used_at=? WHERE id=?').run(new Date().toISOString(),row.id);return true;
},req=>!req.headers.origin||allowedOrigin(req.headers.origin,req.headers.host));
app.use('/api', (req,res,next)=>{
 const bearer=req.headers.authorization;
 if(bearer){
  const token=bearer.startsWith('Bearer ')?bearer.slice(7):'';
  const row=db.prepare('SELECT id FROM archive_tokens WHERE hash=? AND revoked_at IS NULL').get(digest(token)) as {id:string}|undefined;
  if(!row)return void res.sendStatus(401);
  if(req.method!=='GET'||!/^\/v1\/(status|chats|messages|history-jobs(?:\/[a-f0-9-]{36})?)$/.test(req.path))return void res.sendStatus(403);
  db.prepare('UPDATE archive_tokens SET last_used_at=? WHERE id=?').run(new Date().toISOString(),row.id);
  res.locals.readOnlyToken=true;next();return;
 }
 const s=session(req); if(!s) return void res.sendStatus(401);
 if(req.method!=='GET'&&(!allowedOrigin(req.headers.origin,req.headers.host)||!equal(String(req.headers['x-csrf-token']??''),s.csrf))) return void res.sendStatus(403);
 next();
});
app.post('/api/v1/logout',(req,res)=>{db.prepare('DELETE FROM sessions WHERE id=?').run(session(req)!.id);res.setHeader('Set-Cookie',`session=; HttpOnly; SameSite=Strict; Path=/${secureCookie(req.headers.host)}; Max-Age=0`);res.sendStatus(204);});
app.post('/api/v1/revoke-sessions',(_req,res)=>{db.prepare('DELETE FROM sessions').run();res.sendStatus(204);});
let probing=false;
app.post('/api/v1/inspect',async(_req,res)=>{
 if(probing) return void res.status(409).json({error:'Inspection already running.'});
 probing=true;
 try {res.json(await inspectStorage(process.env.CDP_URL??'http://127.0.0.1:9222'));}
 catch {res.status(503).json({error:'Cannot inspect extension storage. Check that Chromium and the actual LINE extension page are open.'});}
 finally {probing=false;}
});
const cdpUrl=process.env.CDP_URL??'http://127.0.0.1:9222';
const proofs=new ProofRuns(dir,cdpUrl);
app.get('/api/v1/proof/chats',async(_req,res)=>{
 try{res.json({chats:await listProofChats(cdpUrl)});}catch{res.status(503).json({error:'LINE is unavailable. Open the browser view and reconnect LINE.'});}
});
app.get('/api/v1/proof/runs',(_req,res)=>res.json({runs:proofs.list()}));
app.post('/api/v1/proof/runs',async(req,res)=>{
 const {chatHash}=req.body??{};
 if(typeof chatHash!=='string'||!/^[a-f0-9]{64}$/.test(chatHash))return void res.status(400).json({error:'Select a chat first.'});
 try{const chats=await listProofChats(cdpUrl);const chat=chats.find(c=>c.chatHash===chatHash);if(!chat)return void res.status(404).json({error:'This chat is no longer available.'});res.status(202).json(proofs.start(chatHash,chat.title));}
 catch(e){res.status(409).json({error:e instanceof Error&&e.message.startsWith('A test')?e.message:'Cannot start the test. Reconnect LINE and try again.'});}
});
app.post('/api/v1/proof/runs/:id/stop',(req,res)=>{
 if(!/^[0-9a-f-]{36}$/.test(req.params.id))return void res.sendStatus(400);
 if(!proofs.read(req.params.id))return void res.sendStatus(404);
 proofs.stop(req.params.id);res.sendStatus(202);
});
app.post('/api/v1/proof/runs/:id/confirm',(req,res)=>{
 if(!/^[0-9a-f-]{36}$/.test(req.params.id))return void res.sendStatus(400);
 const {notificationRetained,senderUnread}=req.body??{};
 if(typeof notificationRetained!=='boolean'||typeof senderUnread!=='boolean')return void res.sendStatus(400);
 res.sendStatus(proofs.confirm(req.params.id,notificationRetained,senderUnread)?204:404);
});

app.get('/api/v1/status',(_req,res)=>res.json(collector.status()));
app.get('/api/v1/chats',(_req,res)=>res.json({chats:archive.chats().filter(c=>!res.locals.readOnlyToken||c.selected||c.messageCount>0)}));
let refreshingChats=false;
app.post('/api/v1/chats/refresh',async(_req,res)=>{
 if(refreshingChats||archive.jobs().some(j=>j&&['queued','running'].includes(j.status)))return void res.status(409).json({error:'Wait for the current refresh or import to finish.'});
 refreshingChats=true;
 try{res.json({chats:await collector.refreshChats()});}catch(error){archive.recordEvent('directory_refresh_failed',error);res.status(409).json({error:error instanceof HistoryPagingError?error.message:'Reconnect LINE before refreshing chats.'});}finally{refreshingChats=false;}
});
app.post('/api/v1/chats/selection',(req,res)=>{
 const ids=req.body?.chatIds;
 if(!Array.isArray(ids)||ids.length>500||ids.some(id=>typeof id!=='string'||id.length>256))return void res.status(400).json({error:'Choose valid chats.'});
 try{collector.select([...new Set(ids)]);res.json({chats:archive.chats()});}catch{res.status(409).json({error:'Reconnect LINE and choose available chats.'});}
});
app.post('/api/v1/collection',(req,res)=>{
 if(typeof req.body?.paused!=='boolean')return void res.sendStatus(400);
 try{collector.pause(req.body.paused);res.json(collector.status());}catch{res.status(409).json({error:'Reconnect LINE before resuming.'});}
});
app.get('/api/v1/messages',(req,res)=>{
 try{
  const str=(k:string)=>{const v=req.query[k];if(v===undefined)return undefined;if(typeof v!=='string'||v.length>2048)throw new Error();return v;};
  const chatId=str('chatId'),q=str('q'),fromRaw=str('from'),toRaw=str('to'),cursorRaw=str('cursor');
  const from=parseBoundary(fromRaw),to=parseBoundary(toRaw),limit=Number(str('limit')??50);
  if(from!==undefined&&(!Number.isFinite(from)||from<0)||to!==undefined&&(!Number.isFinite(to)||to<0)||from!==undefined&&to!==undefined&&from>to||!Number.isInteger(limit)||limit<1||limit>100)throw new Error();
  let cursor:[number,string,string]|undefined;
  if(cursorRaw){const c=JSON.parse(Buffer.from(cursorRaw,'base64url').toString());if(!Array.isArray(c)||c.length!==3||!Number.isSafeInteger(c[0])||c[0]<0||typeof c[1]!=='string'||typeof c[2]!=='string'||c[1].length>256||c[2].length>256)throw new Error();cursor=c as [number,string,string];}
  const syncRaw=str('sync');if(syncRaw!==undefined&&!['true','false'].includes(syncRaw))throw new Error();
  const sync=syncRaw==='false'?{state:'skipped'}:requestCatchUp();
  res.json({...archive.messages({chatId,q,from,to,limit,cursor}),sync});
 }catch(error){
  if(safeFailureCode(error)){
   archive.recordEvent('api_request_failed',error);
   return void res.status(500).json({error:'Archive temporarily unavailable. Check Event log.'});
  }
  res.status(400).json({error:'Invalid filter or pagination cursor.'});
 }
});
app.get('/api/v1/events',(_req,res)=>res.json({events:archive.operationalEvents()}));
app.get('/api/v1/history-jobs',(_req,res)=>res.json({jobs:archive.jobs()}));
app.get('/api/v1/history-jobs/:id',(req,res)=>{const job=archive.job(req.params.id);res.status(job?200:404).json(job??{error:'Import not found.'});});
app.post('/api/v1/history-jobs',(req,res)=>{
 if(refreshingChats)return void res.status(409).json({error:'Wait for chat refresh to finish.'});
 const mode=req.body?.mode??'line';if(!['line','cache'].includes(mode))return void res.status(400).json({error:'Choose LINE history or cache import.'});
 const days=req.body?.days,selected=archive.selected().map(c=>c.id),ids=req.body?.chatIds??selected;
 if(!Number.isInteger(days)||days<1||days>36500||!Array.isArray(ids)||!ids.length||ids.length>500||ids.some(id=>typeof id!=='string'||!selected.includes(id)))return void res.status(400).json({error:'Choose selected chats and a positive whole number of days (up to 36500).'});
 if(collector.state!=='ready')return void res.status(409).json({error:'Reconnect LINE before fetching history.'});
 if(archive.jobs().some(j=>j&&['queued','running'].includes(j.status)))return void res.status(409).json({error:'An import is already running.'});
 const id=archive.createJob(days,[...new Set(ids)],mode);imports.enqueue();res.status(202).json(archive.job(id));
});
app.post('/api/v1/history-jobs/:id/cancel',(req,res)=>{if(!archive.job(req.params.id))return void res.sendStatus(404);archive.cancelJob(req.params.id);res.json(archive.job(req.params.id));});
app.get('/api/v1/email',(_req,res)=>res.json(emailView()));
app.post('/api/v1/email',(req,res)=>{
  const {enabled,host,port,secure,user,password,from,to}=req.body??{};
  const address=(value:unknown)=>typeof value==='string'&&value.length<=254&&/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value);
  if(typeof enabled!=='boolean')return void res.sendStatus(400);
  const previous=emailSettings();
  if(!enabled&&!host){
    archive.setMeta('email_settings',JSON.stringify({...previous,enabled:false}));
    maintainerAlerts=undefined;
    return void res.json(emailView());
  }
  if(typeof host!=='string'||host.length>253||!/^[a-z0-9][a-z0-9.-]*$/i.test(host)||
     !Number.isInteger(port)||port<1||port>65535||typeof secure!=='boolean'||
     typeof user!=='string'||user.length>512||typeof password!=='string'||password.length>2048||
     !address(from)||!address(to)){
    return void res.status(400).json({error:'Enter an SMTP host, valid port, sender and recipient.'});
  }
  const url=new URL(`${secure?'smtps':'smtp'}://${host}:${port}`);
  const old=previous.smtp?URL.parse(previous.smtp):null;
  const sameLogin=old?.hostname===url.hostname&&Number(old.port||(old.protocol==='smtps:'?465:587))===port&&old.protocol===url.protocol&&decodeURIComponent(old.username)===user;
  const secret=password||(sameLogin?decodeURIComponent(old.password):'');
  if(Boolean(user)!==Boolean(secret))return void res.status(400).json({error:'Provide both an SMTP username and password, or leave both blank for an unauthenticated relay.'});
  url.username=encodeURIComponent(user);
  url.password=encodeURIComponent(secret);
  const smtp=url.toString();
  archive.setMeta('email_settings',JSON.stringify({enabled,smtp,from,to}));
  reloadAlerts();
  res.json(emailView());
});
let lastEmailTest=0;
app.post('/api/v1/email/test',async(_req,res)=>{
  const {smtp,from,to}=emailSettings();
  if(!smtp||!from||!to)return void res.status(400).json({error:'Save your SMTP settings first.'});
  if(Date.now()-lastEmailTest<30_000)return void res.status(429).json({error:'Wait 30 seconds before sending another test.'});
  lastEmailTest=Date.now();
  try {
    const result=await smtpTransport(smtp).sendMail({from,to,subject:'[LINE Archive] Test email',text:'Your LINE Archive maintainer email settings are working.'});
    if(!result.accepted.length)throw new Error();
    archive.recordEvent('smtp_test_sent');
    res.json({sent:true});
  }catch(error){
    archive.recordEvent('smtp_test_failed',error);
    res.status(502).json({error:'The SMTP server did not accept the test email. Check your host, port, encryption and credentials.'});
  }
});
app.get('/api/v1/tokens',(_req,res)=>res.json({tokens:archive.tokens()}));
app.post('/api/v1/tokens',(req,res)=>{
 const label=req.body?.label;if(typeof label!=='string'||!label.trim()||label.length>100)return void res.status(400).json({error:'Give this token a short name.'});
 const id=randomUUID(),token=`line_archive_${secret()}`;
 db.prepare('INSERT INTO archive_tokens(id,label,hash,created_at) VALUES(?,?,?,?)').run(id,label.trim(),digest(token),new Date().toISOString());res.status(201).json({id,token});
});
app.post('/api/v1/tokens/:id/revoke',(req,res)=>{const r=db.prepare('UPDATE archive_tokens SET revoked_at=? WHERE id=?').run(new Date().toISOString(),req.params.id);res.sendStatus(r.changes?204:404);});
app.post('/api/v1/password',async(req,res)=>{
 const {currentPassword,newPassword}=req.body??{};if(typeof currentPassword!=='string'||typeof newPassword!=='string'||newPassword.length<12||newPassword.length>256)return void res.status(400).json({error:'Use a new password of 12–256 characters.'});
 const row=db.prepare('SELECT hash FROM admin WHERE id=1').get() as {hash:string};
 if(!await argon2.verify(row.hash,currentPassword))return void res.status(401).json({error:'Current password is incorrect.'});
 const next=await argon2.hash(newPassword,{type:argon2.argon2id});db.prepare('UPDATE admin SET hash=? WHERE id=1').run(next);db.prepare('DELETE FROM sessions').run();res.sendStatus(204);
});
app.post('/api/v1/archive/delete',(req,res)=>{
 if(req.body?.confirm!=='DELETE')return void res.status(400).json({error:'Type DELETE to erase the archive.'});
 if(archive.jobs().some(j=>j&&['queued','running'].includes(j.status)))return void res.status(409).json({error:'Stop active imports before deleting messages.'});
 db.exec('BEGIN IMMEDIATE');try{db.prepare('DELETE FROM archive_messages WHERE account_id=?').run(archive.account??'');db.prepare('DELETE FROM archive_checkpoints WHERE account_id=?').run(archive.account??'');db.prepare('UPDATE archive_chats SET selected_from=? WHERE account_id=? AND selected=1').run(Date.now(),archive.account??'');db.exec('COMMIT');res.sendStatus(204);}catch{db.exec('ROLLBACK');res.sendStatus(500);}
});
app.use('/novnc', (req,res,next)=>session(req)?next():res.sendStatus(401),express.static('public/vendor'));
app.use(express.static('public'));
app.use((err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{archive.recordEvent('api_request_failed',err);res.status(500).json({error:'Request failed.'});});
const server=createServer(app), wss=new WebSocketServer({noServer:true,maxPayload:1024*1024});
server.on('upgrade',(req,socket,head)=>{
 const s=session(req);
 const url=new URL(req.url??'/', 'http://localhost');
 if(url.pathname!=='/browser'||!s||!allowedOrigin(req.headers.origin,req.headers.host)||!equal(url.searchParams.get('csrf')??'',s.csrf)) {if(url.pathname==='/browser')archive.recordEvent('browser_access_rejected');socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();return;}
 wss.handleUpgrade(req,socket,head,ws=>{
   const tcp=connect(vncPort,'127.0.0.1');
   const expiry=setInterval(()=>{if(!db.prepare('SELECT id FROM sessions WHERE id=? AND expires>?').get(s.id,Date.now()))ws.close(1008);},1000);
   tcp.on('data',data=>{if(ws.readyState===ws.OPEN){if(ws.bufferedAmount>4*1024*1024)ws.close(1009);else ws.send(data);}});
   ws.on('message',data=>{if(tcp.writable&&!tcp.write(Buffer.from(data as Buffer)))ws.pause();});
   tcp.on('drain',()=>ws.resume());
   tcp.on('error',error=>{archive.recordEvent('browser_bridge_failed',error);ws.close();});tcp.on('close',()=>ws.close());
   ws.on('error',error=>{archive.recordEvent('browser_socket_failed',error);tcp.destroy();});ws.on('close',()=>{clearInterval(expiry);tcp.destroy();});
 });
});
server.listen(port,process.env.BIND_HOST??'127.0.0.1',()=>console.log('Local LINE Archive listening on its configured port.'));

process.once('SIGTERM',()=>{void Promise.race([runtime.close(),new Promise(resolve=>setTimeout(resolve,1500))]).finally(()=>{server.close();db.close();process.exit(0);});});
