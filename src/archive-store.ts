import { eventDescriptions, infoEvent, safeFailureCode, type EventCode } from './operational-events.js';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { RuntimeChat, RuntimeMessage } from './runtime-source.js';
export class ArchiveStore {
 constructor(readonly db:DatabaseSync){
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS archive_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS archive_chats(account_id TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,kind TEXT NOT NULL,unread_count INTEGER NOT NULL DEFAULT 0,latest_message_ms INTEGER,selected INTEGER NOT NULL DEFAULT 0,selected_from INTEGER,PRIMARY KEY(account_id,id));
  CREATE TABLE IF NOT EXISTS archive_messages(account_id TEXT NOT NULL,chat_id TEXT NOT NULL,id TEXT NOT NULL,sender_id TEXT NOT NULL,sender_name TEXT,direction TEXT NOT NULL,type TEXT NOT NULL,text TEXT,created_ms INTEGER NOT NULL,captured_at TEXT NOT NULL,attachments_json TEXT NOT NULL,platform_content_type INTEGER NOT NULL,source TEXT NOT NULL,PRIMARY KEY(account_id,chat_id,id));
  CREATE INDEX IF NOT EXISTS archive_message_time ON archive_messages(account_id,created_ms DESC,chat_id DESC,id DESC);
  CREATE TABLE IF NOT EXISTS archive_checkpoints(account_id TEXT NOT NULL,chat_id TEXT NOT NULL,last_capture_at TEXT NOT NULL,newest_ms INTEGER NOT NULL,PRIMARY KEY(account_id,chat_id));
  CREATE TABLE IF NOT EXISTS archive_gaps(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,started_at TEXT NOT NULL,ended_at TEXT,reason TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS archive_jobs(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,status TEXT NOT NULL,from_ms INTEGER NOT NULL,to_ms INTEGER NOT NULL,chat_ids_json TEXT NOT NULL,processed_chats INTEGER NOT NULL DEFAULT 0,inserted INTEGER NOT NULL DEFAULT 0,duplicates INTEGER NOT NULL DEFAULT 0,earliest_ms INTEGER,latest_ms INTEGER,cancel_requested INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,error TEXT);
  CREATE TABLE IF NOT EXISTS operational_events(
    id INTEGER PRIMARY KEY, code TEXT NOT NULL, detail TEXT NOT NULL, bucket INTEGER NOT NULL,
    first_at TEXT NOT NULL, last_at TEXT NOT NULL, occurrences INTEGER NOT NULL DEFAULT 1,
    UNIQUE(code,detail,bucket)
  );
  CREATE TABLE IF NOT EXISTS archive_tokens(id TEXT PRIMARY KEY,label TEXT NOT NULL,hash TEXT UNIQUE NOT NULL,created_at TEXT NOT NULL,last_used_at TEXT,revoked_at TEXT);
  `);
  if(!(db.prepare('PRAGMA table_info(archive_gaps)').all() as any[]).some(c=>c.name==='chat_ids_json'))db.exec('ALTER TABLE archive_gaps ADD COLUMN chat_ids_json TEXT');
  if(!(db.prepare('PRAGMA table_info(archive_chats)').all() as any[]).some(c=>c.name==='history_ready'))db.exec('ALTER TABLE archive_chats ADD COLUMN history_ready INTEGER NOT NULL DEFAULT 1');
  const columns=new Set((db.prepare('PRAGMA table_info(archive_jobs)').all() as any[]).map(c=>c.name));
  for(const [name,definition] of [['mode',"TEXT NOT NULL DEFAULT 'cache'"],['trigger','TEXT'],['pages_processed','INTEGER NOT NULL DEFAULT 0'],['chat_reports_json',"TEXT NOT NULL DEFAULT '[]'"]])if(!columns.has(name))db.exec(`ALTER TABLE archive_jobs ADD COLUMN ${name} ${definition}`);
  db.prepare("UPDATE archive_jobs SET status='interrupted',error='Service restarted. Already committed messages were preserved; run the import again.',updated_at=? WHERE status IN ('queued','running')").run(new Date().toISOString());
 }
 recordEvent(code:EventCode,error?:unknown,now=Date.now()) {
  const detail=safeFailureCode(error);
  const at=new Date(now).toISOString();
  try {
   this.db.prepare(`INSERT INTO operational_events(code,detail,bucket,first_at,last_at)
     VALUES(?,?,?,?,?) ON CONFLICT(code,detail,bucket)
     DO UPDATE SET last_at=excluded.last_at,occurrences=operational_events.occurrences+1`)
    .run(code,detail,Math.floor(now/60000),at,at);
   this.db.exec(`DELETE FROM operational_events WHERE id <=
     (SELECT id FROM operational_events ORDER BY id DESC LIMIT 1 OFFSET 200)`);
  }catch{
   // SQLite can itself be the failure. Keep a credential-free fallback in stderr.
   console.error(`Event log write failed: ${code}${detail?' ('+detail+')':''}`);
  }
 }
 operationalEvents(){
  const rows=this.db.prepare('SELECT id,code,detail,first_at,last_at,occurrences FROM operational_events ORDER BY last_at DESC,id DESC LIMIT 200').all() as unknown as {id:number;code:EventCode;detail:string;first_at:string;last_at:string;occurrences:number}[];
  return rows.filter(row=>Object.hasOwn(eventDescriptions,row.code)).map(row=>{
   const [source,message]=eventDescriptions[row.code];
   return {id:row.id,code:row.code,source,message,detail:row.detail,firstAt:row.first_at,lastAt:row.last_at,occurrences:row.occurrences,issue:!infoEvent(row.code)};
  });
 }
 meta(key:string){return (this.db.prepare('SELECT value FROM archive_meta WHERE key=?').get(key) as any)?.value as string|undefined;}
 setMeta(key:string,value:string){this.db.prepare('INSERT INTO archive_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);}
 get account(){return this.meta('account_id');}
 bind(accountId:string,name:string){if(this.account&&this.account!==accountId)return false;this.setMeta('account_id',accountId);this.setMeta('account_name',name);return true;}
 private transaction<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const r=fn();this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 refreshChats(chats:RuntimeChat[]){const account=this.account;if(!account)return;this.transaction(()=>{const stmt=this.db.prepare('INSERT INTO archive_chats(account_id,id,title,kind,unread_count,latest_message_ms,history_ready) VALUES(?,?,?,?,?,?,?) ON CONFLICT(account_id,id) DO UPDATE SET title=excluded.title,kind=excluded.kind,unread_count=excluded.unread_count,latest_message_ms=excluded.latest_message_ms,history_ready=excluded.history_ready');for(const c of chats){const existing=c.titleKnown===false?this.db.prepare('SELECT title FROM archive_chats WHERE account_id=? AND id=?').get(account,c.id) as any:undefined;stmt.run(account,c.id,existing?.title??c.title,c.kind,c.unreadCount,c.latestMessageAt,c.historyReady===false?0:1);}});}
 chats(){if(!this.account)return [];return (this.db.prepare('SELECT c.*, (SELECT count(*) FROM archive_messages m WHERE m.account_id=c.account_id AND m.chat_id=c.id) AS message_count FROM archive_chats c WHERE account_id=? ORDER BY latest_message_ms DESC,title').all(this.account) as any[]).map(c=>({id:c.id,title:c.title,kind:c.kind,unreadCount:c.history_ready?c.unread_count:null,historyReady:!!c.history_ready,latestMessageAt:c.latest_message_ms?new Date(c.latest_message_ms).toISOString():null,selected:!!c.selected,selectedFrom:c.selected_from?new Date(c.selected_from).toISOString():null,messageCount:c.message_count}));}
 selected(){if(!this.account)return [];return this.db.prepare('SELECT id,selected_from FROM archive_chats WHERE account_id=? AND selected=1').all(this.account) as {id:string;selected_from:number}[];}
 select(ids:string[]){const account=this.account;if(!account)throw new Error('Connect LINE first.');const known=new Set(this.chats().map(c=>c.id));if(ids.some(id=>!known.has(id)))throw new Error('A selected chat is unavailable.');const chosen=new Set(ids);this.transaction(()=>{for(const c of this.chats())this.db.prepare('UPDATE archive_chats SET selected=?,selected_from=? WHERE account_id=? AND id=?').run(chosen.has(c.id)?1:0,chosen.has(c.id)?(c.selected?Date.parse(c.selectedFrom!):Date.now()):null,account,c.id);});}
 ingest(messages:RuntimeMessage[],mode:'live'|'history',range?:{from:number;to:number}){
  const account=this.account;if(!account)throw new Error('No account configured.');
  const selected=new Map(this.selected().map(c=>[c.id,c.selected_from]));
  const now=new Date().toISOString();
  return this.transaction(()=>{
   let inserted=0,duplicates=0,earliest:number|null=null,latest:number|null=null;
   const existing=this.db.prepare('SELECT text FROM archive_messages WHERE account_id=? AND chat_id=? AND id=?');
   const put=this.db.prepare(`INSERT INTO archive_messages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,chat_id,id) DO UPDATE SET sender_name=COALESCE(excluded.sender_name,archive_messages.sender_name),text=COALESCE(excluded.text,archive_messages.text),attachments_json=excluded.attachments_json,type=excluded.type`);
   const checkpoint=this.db.prepare('INSERT INTO archive_checkpoints VALUES(?,?,?,?) ON CONFLICT(account_id,chat_id) DO UPDATE SET last_capture_at=excluded.last_capture_at,newest_ms=max(archive_checkpoints.newest_ms,excluded.newest_ms)');
   for(const m of messages){
    const since=selected.get(m.chatId);if(since===undefined||mode==='live'&&m.createdMs<since||range&&(m.createdMs<range.from||m.createdMs>range.to))continue;
    const found=existing.get(account,m.chatId,m.id);if(found)duplicates++;else inserted++;
    put.run(account,m.chatId,m.id,m.senderId,m.senderName,m.direction,m.type,m.text,m.createdMs,now,JSON.stringify(m.attachments),m.platformContentType,mode);
    checkpoint.run(account,m.chatId,now,m.createdMs);earliest=earliest===null?m.createdMs:Math.min(earliest,m.createdMs);latest=latest===null?m.createdMs:Math.max(latest,m.createdMs);
   }
   return {inserted,duplicates,earliest,latest};
  });
 }
 openGap(reason:string,startedAt?:string){if(!this.account)return;if(this.db.prepare('SELECT id FROM archive_gaps WHERE account_id=? AND ended_at IS NULL').get(this.account))return;this.db.prepare('INSERT INTO archive_gaps(id,account_id,started_at,ended_at,reason,chat_ids_json) VALUES(?,?,?,?,?,?)').run(randomUUID(),this.account,startedAt??new Date().toISOString(),null,reason,JSON.stringify(this.selected().map(c=>c.id)));}
 closeGap(){if(this.account)this.db.prepare('UPDATE archive_gaps SET ended_at=? WHERE account_id=? AND ended_at IS NULL').run(new Date().toISOString(),this.account);}
 automaticHistoryStart(chat:{id:string;selected_from:number}):number {
  const through=Date.parse(this.meta(`catch_up_through:${chat.id}`)??'');
  if(!Number.isFinite(through))return chat.selected_from;
  return Math.max(chat.selected_from,Math.min(through-300000,this.recoveryFloor(through,chat.id)));
 }
 /** Extend paging backwards if a completed run overlapped a collector gap. */
 recoveryFloor(through: number, chatId: string): number {
  const cutoff=new Date(through).toISOString();
  const gaps=this.db.prepare(`SELECT started_at,chat_ids_json FROM archive_gaps
    WHERE account_id=? AND started_at<? AND (ended_at IS NULL OR ended_at>?)
    ORDER BY started_at`).all(this.account??'',cutoff,cutoff) as {started_at:string;chat_ids_json:string|null}[];
  const gap=gaps.find(row=>row.chat_ids_json===null||JSON.parse(row.chat_ids_json).includes(chatId));
  return gap ? Date.parse(gap.started_at) : through;
 }
 coverage(from=0,to=Date.now()){
  const rows=this.account?this.db.prepare('SELECT id,started_at AS startedAt,ended_at AS endedAt,reason,chat_ids_json FROM archive_gaps WHERE account_id=? AND started_at<=? AND (ended_at IS NULL OR ended_at>=?) ORDER BY started_at DESC LIMIT 101').all(this.account,new Date(to).toISOString(),new Date(from).toISOString()) as any[]:[];
  // Query durable reports rather than the latest-50 UI list. Completing a page
  // walk is evidence of an attempt, never evidence that every message exists.
  const jobs=this.account?this.db.prepare("SELECT id,from_ms,to_ms,chat_ids_json,chat_reports_json,updated_at FROM archive_jobs WHERE account_id=? AND mode='line' AND status='completed' ORDER BY updated_at DESC").all(this.account) as any[]:[];
  const parsed=jobs.map(j=>({...j,chatIds:JSON.parse(j.chat_ids_json),reports:JSON.parse(j.chat_reports_json)}));
  const gaps=rows.slice(0,100).map(row=>{
   const {chat_ids_json,...gap}=row;
   const recorded=chat_ids_json!==null;
   const chatIds:string[]=recorded?JSON.parse(chat_ids_json):this.selected().map(c=>c.id);
   const checks=chatIds.map(chatId=>{
    const job=gap.endedAt?parsed.find(j=>j.from_ms<=Date.parse(gap.startedAt)&&j.to_ms>=Date.parse(gap.endedAt)&&j.chatIds.includes(chatId)&&j.reports.some((r:any)=>r.chatId===chatId&&(!r.from||r.from<=gap.startedAt)&&['requested_range_reached','available_history_end'].includes(r.stopReason))):undefined;
    return {chatId,jobId:job?.id??null,completedAt:job?.updated_at??null};
   });
   const completed=checks.length>0&&checks.every(c=>c.jobId);
   return {...gap,recoveryState:completed?'catch_up_completed':'unresolved',scopeBasis:recorded?'recorded_at_gap_start':'current_selection_unverified',chatIds,catchUpChecks:checks,confirmedMissingMessages:null,note:completed?'LINE history paging completed for this interval and chat scope. Missing messages are not confirmed; full recovery remains unverified.':'No completed LINE history walk covers this entire interval for every chat in scope. This is uncertain coverage, not confirmed message loss.'};
  });
  return {complete:false,scope:'selected_chats_only',offlineRecovery:'unverified',historySource:'Live cache and LINE history paging',gaps,gapsTruncated:rows.length>100,summary:{reportedGapCount:gaps.length,unresolvedGapCount:gaps.filter(g=>g.recoveryState==='unresolved').length,catchUpCompletedGapCount:gaps.filter(g=>g.recoveryState==='catch_up_completed').length,confirmedMissingMessageCount:null},limitations:['Only selected chats are collected.','Recorded interruptions indicate uncertain coverage, not confirmed missing messages.','Completed catch-up indicates a history paging attempt, not guaranteed recovery.','An empty result does not prove no messages were sent.']};
 }

 stats(){const account=this.account??'';const r=this.db.prepare('SELECT count(*) AS count,max(captured_at) AS lastCapturedAt FROM archive_messages WHERE account_id=?').get(account) as any;return {messageCount:r.count,lastCapturedAt:r.lastCapturedAt};}
 messages(options:{chatId?:string;q?:string;from?:number;to?:number;limit:number;cursor?:[number,string,string]}){
  if(!this.account)return {messages:[],nextCursor:null,coverage:this.coverage()};
  const conditions=['m.account_id=?'],params:(string|number)[]=[this.account];
  if(options.chatId){conditions.push('m.chat_id=?');params.push(options.chatId);}
  if(options.q){conditions.push('instr(lower(COALESCE(m.text,\'\')),lower(?))>0');params.push(options.q);}
  if(options.from!==undefined){conditions.push('m.created_ms>=?');params.push(options.from);}
  if(options.to!==undefined){conditions.push('m.created_ms<=?');params.push(options.to);}
  if(options.cursor){conditions.push('(m.created_ms,m.chat_id,m.id)<(?,?,?)');params.push(...options.cursor);}
  const rows=this.db.prepare(`SELECT m.*,c.title AS chat_title FROM archive_messages m LEFT JOIN archive_chats c ON c.account_id=m.account_id AND c.id=m.chat_id WHERE ${conditions.join(' AND ')} ORDER BY m.created_ms DESC,m.chat_id DESC,m.id DESC LIMIT ?`).all(...params,options.limit+1) as any[];
  const hasMore=rows.length>options.limit;const shown=rows.slice(0,options.limit),last=shown.at(-1);
  return {messages:shown.map(m=>({id:m.id,chatId:m.chat_id,chatTitle:m.chat_title,sender:{id:m.sender_id,name:m.sender_name},direction:m.direction,type:m.type,text:m.text,createdAt:new Date(m.created_ms).toISOString(),capturedAt:m.captured_at,attachments:JSON.parse(m.attachments_json),platformContentType:m.platform_content_type,source:m.source})),nextCursor:hasMore&&last?Buffer.from(JSON.stringify([last.created_ms,last.chat_id,last.id])).toString('base64url'):null,coverage:this.coverage(options.from,options.to)};
 }
 createJob(days:number,chatIds:string[],mode:'cache'|'line'='cache',range?:{from:number;to:number},trigger:'automatic'|'manual'='manual'){if(!this.account)throw new Error('Connect LINE first.');const id=randomUUID(),now=new Date(),to=range?.to??now.getTime(),from=range?.from??to-days*86400000;this.db.prepare('INSERT INTO archive_jobs(id,account_id,status,from_ms,to_ms,chat_ids_json,created_at,updated_at,mode,trigger) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,this.account,'queued',from,to,JSON.stringify(chatIds),now.toISOString(),now.toISOString(),mode,trigger);return id;}
 job(id:string){const r=this.db.prepare('SELECT * FROM archive_jobs WHERE account_id=? AND id=?').get(this.account??'',id) as any;return r?{id:r.id,status:r.status,mode:r.mode,trigger:r.trigger,pagesProcessed:r.pages_processed,chatReports:JSON.parse(r.chat_reports_json),from:new Date(r.from_ms).toISOString(),to:new Date(r.to_ms).toISOString(),chatIds:JSON.parse(r.chat_ids_json),processedChats:r.processed_chats,totalChats:JSON.parse(r.chat_ids_json).length,inserted:r.inserted,duplicates:r.duplicates,earliestAt:r.earliest_ms?new Date(r.earliest_ms).toISOString():null,latestAt:r.latest_ms?new Date(r.latest_ms).toISOString():null,cancelRequested:!!r.cancel_requested,createdAt:r.created_at,updatedAt:r.updated_at,error:r.error,coverage:{complete:false,requestedRangeComplete:false,availableRecordCount:r.inserted+r.duplicates,source:r.mode==='line'?'LINE history pages':'passively available runtime cache',note:r.mode==='line'?'Requested older pages from LINE. Server retention limits and unavailable messages may leave gaps.':'Imported only what LINE already cached; older pages were not requested.'}}:null;}
 jobs(){return (this.db.prepare('SELECT id FROM archive_jobs WHERE account_id=? ORDER BY created_at DESC LIMIT 50').all(this.account??'') as any[]).map(r=>this.job(r.id));}
 updateJob(id:string,status:string,progress?:{processed:number;inserted:number;duplicates:number;earliest:number|null;latest:number|null;pages?:number;chatReports?:any[]},error?:string){if(progress)this.db.prepare('UPDATE archive_jobs SET status=?,processed_chats=?,inserted=?,duplicates=?,earliest_ms=?,latest_ms=?,updated_at=?,error=?,pages_processed=?,chat_reports_json=? WHERE id=?').run(status,progress.processed,progress.inserted,progress.duplicates,progress.earliest,progress.latest,new Date().toISOString(),error??null,progress.pages??0,JSON.stringify(progress.chatReports??[]),id);else this.db.prepare('UPDATE archive_jobs SET status=?,updated_at=?,error=? WHERE id=?').run(status,new Date().toISOString(),error??null,id);}
 cancelJob(id:string){this.db.prepare("UPDATE archive_jobs SET cancel_requested=1,updated_at=? WHERE account_id=? AND id=? AND status IN ('queued','running')").run(new Date().toISOString(),this.account??'',id);}
 tokens(){return this.db.prepare('SELECT id,label,created_at AS createdAt,last_used_at AS lastUsedAt,revoked_at AS revokedAt FROM archive_tokens ORDER BY created_at DESC').all();}
}
