import React, {useEffect,useState} from 'react';

interface ChatReport {
  chatId: string;
  stopReason: string;
  pages: number;
  diagnostic?: {stage: string; outcome: string; code?: number | string; httpStatus?: number; network?: {operation?: string; status?: number; failure?: string}[]};
}

interface JobEvent {
  id: string;
  trigger?: string | null;
  mode: string;
  status: string;
  updatedAt: string;
  from: string;
  to: string;
  pagesProcessed: number;
  inserted: number;
  duplicates: number;
  chatIds: string[];
  chatReports: ChatReport[];
  error?: string | null;
}

interface GapEvent {
  id: string;
  startedAt: string;
  endedAt?: string | null;
  reason: string;
  recoveryState?: string;
}

interface OperationalEvent {
  id: number;
  code: string;
  source: string;
  message: string;
  detail: string;
  firstAt: string;
  lastAt: string;
  occurrences: number;
  issue: boolean;
}

const stages: Record<string,string> = {
  conversation_details: 'Conversation details',
  recent_messages: 'Recent messages',
  older_page: 'Older page',
};
const stops: Record<string,string> = {
  line_request_failed: 'LINE request failed',
  requested_range_reached: 'Requested date range reached',
  available_history_end: 'LINE returned no more history',
  no_anchor: 'No starting message available',
  repeated_page: 'LINE returned a repeated page',
  page_limit: 'Paging limit reached',
  cache_only: 'Cache processed',
  error: 'Job stopped with an error',
};

export function EventLog({api, jobs, gaps, chats, formatDate}: {
  api: (path:string) => Promise<{events:OperationalEvent[]}>;
  jobs: JobEvent[];
  gaps: GapEvent[];
  chats: {id:string; title:string}[];
  formatDate: (value: string) => string;
}) {
  const [issuesOnly,setIssuesOnly]=useState(true);
  const [operations,setOperations]=useState<OperationalEvent[]>([]);
  const [loadError,setLoadError]=useState('');
  useEffect(()=>{
    let active=true;
    const refresh=async()=>{
      try{
        const response=await api('events');
        if(active){setOperations(response.events);setLoadError('');}
      }catch{
        if(active)setLoadError('Operational events could not be loaded. Check the server connection and sign in again if needed.');
      }
    };
    void refresh();
    const timer=setInterval(()=>void refresh(),4000);
    return ()=>{active=false;clearInterval(timer);};
  },[api]);

  const titleById=new Map(chats.map(chat=>[chat.id,chat.title]));
  const events=[
    ...operations.map(operation=>({
      kind:'operation' as const, at:operation.lastAt, operation, issue:operation.issue,
    })),
    ...jobs.filter(Boolean).map(job=>({
      kind:'job' as const, at:job.updatedAt, job,
      issue:['failed','partial','interrupted'].includes(job.status),
    })),
    ...gaps.map(gap=>({
      kind:'gap' as const, at:gap.endedAt??gap.startedAt, gap,
      issue:gap.recoveryState!=='catch_up_completed',
    })),
  ].filter(event=>!issuesOnly||event.issue).sort((a,b)=>b.at.localeCompare(a.at));

  return <>
    <p className="intro">Server events, history jobs, and collection interruptions. Times are shown in Bangkok.</p>
    <div className="toolbar">
      <label className="check"><input type="checkbox" checked={issuesOnly} onChange={e=>setIssuesOnly(e.target.checked)}/> Show issues only</label>
      <span className="muted">Latest 200 server events, 50 history jobs, and up to 100 interruptions</span>
    </div>
    {loadError&&<p role="alert" className="error">{loadError}</p>}
    {events.length===0&&!loadError&&<div className="panel"><p>{issuesOnly?'No issues in recent records.':'No events recorded yet.'}</p></div>}
    {events.map(event=>{
      if(event.kind==='operation'){
        const {operation}=event;
        return <article className="panel" key={`operation:${operation.id}`}>
          <div className="section-heading"><strong>{operation.source}</strong><time dateTime={event.at}>{formatDate(event.at)}</time></div>
          <p>{operation.message}</p>
          <small><code>{operation.code}</code>{operation.detail&&` · ${operation.detail}`}{operation.occurrences>1&&` · ${operation.occurrences} occurrences since ${formatDate(operation.firstAt)}`}</small>
        </article>;
      }
      if(event.kind==='gap'){
        const {gap}=event;
        return <article className="panel" key={`gap:${gap.id}`}>
          <div className="section-heading"><strong>Collection interruption</strong><time dateTime={event.at}>{formatDate(event.at)}</time></div>
          <p>{gap.reason}</p>
          <small>{formatDate(gap.startedAt)} → {gap.endedAt?formatDate(gap.endedAt):'Ongoing'} · {gap.recoveryState==='catch_up_completed'?'Catch-up completed, recovery unverified':'Coverage unresolved'}</small>
        </article>;
      }
      const {job}=event;
      const label=job.trigger==='automatic'?'Automatic catch-up':job.mode==='cache'?'Cache import':'History fetch';
      const attempted=new Set(job.chatReports.map(report=>report.chatId));
      return <article className="panel" key={`job:${job.id}`}>
        <div className="section-heading"><strong>{label} · {job.status}</strong><time dateTime={event.at}>{formatDate(event.at)}</time></div>
        {job.error&&<p className="error">{job.error}</p>}
        <p>{job.pagesProcessed} pages · {job.inserted} added · {job.duplicates} duplicates</p>
        <details open={event.issue}>
          <summary>Run details</summary>
          <p>{formatDate(job.from)} → {formatDate(job.to)}</p>
          <p>Run ID <code>{job.id}</code></p>
          <ul className="import-stops">
            {job.chatReports.map(report=><li key={report.chatId}>
              <strong>{titleById.get(report.chatId)??'Conversation'}</strong> · {stops[report.stopReason]??report.stopReason.replaceAll('_',' ')} · {report.pages} pages
              {report.diagnostic&&<div>
                {stages[report.diagnostic.stage]??report.diagnostic.stage} · {report.diagnostic.outcome}
                {report.diagnostic.code!==undefined&&` · LINE code ${report.diagnostic.code}`}
                {report.diagnostic.httpStatus!==undefined&&` · HTTP ${report.diagnostic.httpStatus}`}
                {report.diagnostic.network!==undefined&&<div className="muted">
                  {report.diagnostic.network.length===0?'No matching HTTP response or network failure was observed.':
                    report.diagnostic.network.map(entry=>`${entry.operation?(stages[entry.operation]??entry.operation):'Unmatched LINE request'}: ${entry.status===undefined?'no HTTP response':`HTTP ${entry.status}`}${entry.failure?` (${entry.failure})`:''}`).join(' · ')}
                </div>}
              </div>}
            </li>)}
            {job.chatIds.filter(id=>!attempted.has(id)).map(id=><li key={id}><strong>{titleById.get(id)??'Conversation'}</strong> · No per-chat result</li>)}
          </ul>
          {job.trigger==null&&<small>Trigger unavailable for this older report.</small>}
        </details>
      </article>;
    })}
  </>;
}
