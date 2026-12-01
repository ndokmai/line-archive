import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export class ProofRuns {
 private active?:{id:string;child:ChildProcess};
 private folder:string;
 constructor(dataDir:string,private cdpUrl:string){
  this.folder=join(dataDir,'proof-runs');mkdirSync(this.folder,{recursive:true,mode:0o700});
  for(const id of this.ids()){
   const r=this.read(id);if(r&&['starting','watching'].includes(r.status))this.write(id,{...r,status:'interrupted',finishedAt:new Date().toISOString(),error:'The service restarted. Start a new test; no completeness is assumed across the gap.'});
  }
 }
 private path(id:string){if(!/^[0-9a-f-]{36}$/.test(id))throw new Error('Invalid proof ID.');return join(this.folder,`${id}.json`);}
 private ids(){return readdirSync(this.folder).filter(n=>/^[0-9a-f-]{36}\.json$/.test(n)).map(n=>n.slice(0,-5));}
 private write(id:string,value:unknown){const path=this.path(id);writeFileSync(`${path}.tmp`,JSON.stringify(value),{mode:0o600});renameSync(`${path}.tmp`,path);}
 read(id:string):any{
  const file=this.path(id);if(!existsSync(file))return null;
  try{const r=JSON.parse(readFileSync(file,'utf8'));const confirmation=join(this.folder,`${id}.confirmation.json`);return {...r,id,...(existsSync(confirmation)?{confirmation:JSON.parse(readFileSync(confirmation,'utf8'))}:{})};}catch{return null;}
 }
 list(){return this.ids().map(id=>this.read(id)).filter(Boolean).sort((a,b)=>b.startedAt.localeCompare(a.startedAt)).slice(0,30);}
 start(chatHash:string,title:string){
  if(this.active)throw new Error('A test is already running. Stop it before choosing another chat.');
  const id=randomUUID(),path=this.path(id);
  this.write(id,{id,title,chatHash,status:'starting',startedAt:new Date().toISOString(),newMessages:{},gatePassed:false});
  const child=spawn(process.execPath,['scripts/watch-burst.mjs'],{env:{...process.env,CDP_URL:this.cdpUrl,PROOF_CHAT_HASH:chatHash,PROOF_OUTPUT_PATH:path,PROOF_TITLE:title},stdio:'ignore'});
  this.active={id,child};
  const finish=(failed:boolean)=>{
   const r=this.read(id);if(r&&['starting','watching'].includes(r.status))this.write(id,{...r,status:failed?'failed':'stopped',finishedAt:new Date().toISOString(),...(failed?{error:'The observer disconnected or could not start. This run does not prove capture completeness.'}:{})});
   if(this.active?.id===id)this.active=undefined;
  };
  child.on('error',()=>finish(true));child.on('exit',code=>finish(code!==0));
  return this.read(id);
 }
 stop(id:string){if(this.active?.id===id){this.active.child.kill('SIGTERM');return true;}return false;}
 confirm(id:string,notificationRetained:boolean,senderUnread:boolean){
  if(!this.read(id))return false;
  writeFileSync(join(this.folder,`${id}.confirmation.json`),JSON.stringify({notificationRetained,senderUnread,confirmedAt:new Date().toISOString()}),{mode:0o600});return true;
 }
}
