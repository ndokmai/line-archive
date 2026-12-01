import React, {useEffect,useState} from 'react';

type Settings = {enabled:boolean;host:string;port:number;secure:boolean;user:string;from:string;to:string;hasPassword:boolean};
export function EmailSettings({api}:{api:(path:string,body?:Record<string,unknown>)=>Promise<any>}) {
  const [settings,setSettings]=useState<Settings|null>(null);
  const [password,setPassword]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{api('email').then(setSettings).catch(e=>setError(e.message));},[api]);
  const run=async(action:()=>Promise<void>)=>{
    setBusy(true);setError('');setMessage('');
    try{await action();}catch(e){setError(e instanceof Error?e.message:'Request failed.');}
    finally{setBusy(false);}
  };
  return <div className="panel">
    <h2>Maintainer email</h2>
    <p>Get an email when LINE needs to reconnect or collection has a sustained problem.</p>
    {settings&&<form onSubmit={e=>{e.preventDefault();void run(async()=>{
      setSettings(await api('email',{...settings,password}));setPassword('');setMessage('Email settings saved.');
    });}}>
      <label><input type="checkbox" checked={settings.enabled} onChange={e=>setSettings({...settings,enabled:e.target.checked})}/> Enable email alerts</label>
      <label>SMTP host<input placeholder="smtp.example.com" value={settings.host} onChange={e=>setSettings({...settings,host:e.target.value})} required={settings.enabled}/></label>
      <label>Encryption<select value={settings.secure?'tls':'starttls'} onChange={e=>{
        const secure=e.target.value==='tls';setSettings({...settings,secure,port:secure?465:587});
      }}><option value="starttls">STARTTLS</option><option value="tls">TLS</option></select></label>
      <label>Port<input type="number" min={1} max={65535} required value={settings.port||''} onChange={e=>setSettings({...settings,port:Number(e.target.value)})}/></label>
      <label>SMTP username<input autoComplete="off" value={settings.user} onChange={e=>setSettings({...settings,user:e.target.value})}/></label>
      <label>SMTP password or app password<input type="password" autoComplete="new-password" placeholder={settings.hasPassword?'Saved. Leave blank to keep it.':''} value={password} onChange={e=>setPassword(e.target.value)}/></label>
      <label>Sender email<input type="email" required={settings.enabled} value={settings.from} onChange={e=>setSettings({...settings,from:e.target.value})}/></label>
      <label>Maintainer email<input type="email" required={settings.enabled} value={settings.to} onChange={e=>setSettings({...settings,to:e.target.value})}/></label>
      <div className="toolbar">
        <button disabled={busy}>Save email settings</button>
        <button type="button" className="secondary" disabled={busy} onClick={()=>void run(async()=>{await api('email/test',{});setMessage('The SMTP server accepted the test email.');})}>Send test to saved address</button>
      </div>
    </form>}
    {message&&<p role="status">{message}</p>}
    {error&&<p role="alert" className="error">{error}</p>}
  </div>;
}
