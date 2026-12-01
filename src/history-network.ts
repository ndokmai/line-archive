import type {BrowserContext,Page,Request,Response} from 'playwright-core';

const operations = {
  getrecentmessagesv2:'recent_messages',
  getmessageboxesbyids:'conversation_details',
  getpreviousmessagesv2withrequest:'older_page',
  getpreviousmessagesv2:'older_page',
} as const;

export type HistoryStage = typeof operations[keyof typeof operations];
export interface HistoryNetworkEntry {
  operation?: HistoryStage;
  status?: number;
  failure?: string;
}

const safeFailures = new Set([
  'net::ERR_ABORTED','net::ERR_TIMED_OUT','net::ERR_CONNECTION_RESET',
  'net::ERR_CONNECTION_REFUSED','net::ERR_CONNECTION_CLOSED','net::ERR_NAME_NOT_RESOLVED',
  'net::ERR_INTERNET_DISCONNECTED','net::ERR_BLOCKED_BY_CLIENT','net::ERR_FAILED',
]);

function requestOperation(request:Request,page:Page): HistoryStage | 'unmatched' | undefined {
  try {
    const worker=request.serviceWorker();
    if(worker?!worker.url().startsWith(new URL(page.url()).origin+'/'):request.frame().page()!==page)return;
    const url=new URL(request.url());
    if(url.protocol!=='https:'||!/(^|\.)(line\.me|line-apps\.com|line\.naver\.jp)$/.test(url.hostname))return;
    if(!['xhr','fetch'].includes(request.resourceType()))return;
    const method=url.pathname.replace(/\/+$/,'').split('/').at(-1)?.toLowerCase()??'';
    if(Object.hasOwn(operations,method))return operations[method as keyof typeof operations];
    // Some LINE transports use a shared endpoint. Keep its status as a
    // candidate, without attributing it to a particular history operation.
    return 'unmatched';
  }catch{ /* Requests with no associated extension frame are excluded. */ }
}

export async function observeHistoryNetwork<T>(context:BrowserContext,page:Page,run:()=>Promise<T>){
  const records=new Map<Request,HistoryNetworkEntry>();
  const request=(r:Request)=>{
    if(records.size>=32)return;
    const operation=requestOperation(r,page);
    if(operation)records.set(r,operation==='unmatched'?{}:{operation});
  };
  const response=(r:Response)=>{
    const entry=records.get(r.request());
    if(entry)entry.status=r.status();
  };
  const failed=(r:Request)=>{
    const entry=records.get(r);
    const failure=r.failure()?.errorText;
    if(entry)entry.failure=failure&&safeFailures.has(failure)?failure:'network_request_failed';
  };
  context.on('request',request);
  context.on('response',response);
  context.on('requestfailed',failed);
  try{
    const result=await run();
    const network=[...records.values()].filter(entry=>entry.status!==undefined||entry.failure!==undefined);
    return {result,network:[...new Map(network.map(entry=>[JSON.stringify(entry),entry])).values()]};
  }finally{
    context.off('request',request);
    context.off('response',response);
    context.off('requestfailed',failed);
  }
}
