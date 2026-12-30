// Access stays owner-only in ChatGPT Sites. The Site never handles provider keys.
const assets=/*APP_ASSETS*/{};
const types={
  html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',
  svg:'image/svg+xml',jpg:'image/jpeg',png:'image/png',ttf:'font/ttf',json:'application/json; charset=utf-8',
  pdf:'application/pdf',epub:'application/epub+zip'
};
const headers={
  'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer', 'Cross-Origin-Resource-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':types.json}});
const fail=(status,error)=>json({error},status);
const filePattern=/^(?:cover\.jpg|(?:opener|continuation)\.png|fonts\/(?:Cinzel|EB-Garamond|EB-Garamond-Italic|Great-Vibes)\.ttf|Export\/(?:PDF\/PDF_V[1-9]\d*(?:-Phone)?\.pdf|EPub\/EPub_V[1-9]\d*\.epub))$/;
const knowledge=/^knowledge\/(?:[a-f0-9]{64}|current)\.json$/;
const fresh=record=>Date.now()-record.updated<45000;
async function load(bucket){
  const row=await bucket.get('studio.json');
  return row ? {etag:row.etag,body:await row.json()} : {etag:null,body:{}};
}
async function commit(bucket,etag,body){
  return bucket.put('studio.json',JSON.stringify(body),{onlyIf:etag?{etagMatches:etag}:{etagDoesNotMatch:'*'}});
}
async function serve(bucket,name){
  const file=await bucket.get('files/'+name);
  if (!file) return fail(404,'File has not synced.');
  const mime=types[name.split('.').pop()];
  const h={...headers,'Content-Type':mime};
  if(name.startsWith('Export/')) h['Content-Disposition']='attachment; filename="'+name.split('/').pop()+'"';
  if(!name.startsWith('Export/') && !knowledge.test(name)) h['Cache-Control']='private, max-age=900';
  return new Response(file.body,{headers:h});
}
async function sync(request,env,path){
  const key=request.headers.get('X-BookMaster-Sync');
  if(!env.BOOKMASTER_SYNC_KEY || !key || key!==env.BOOKMASTER_SYNC_KEY || request.method!=='POST' ||
     request.headers.has('Origin')) return fail(403,'Private sync only.');
  const bucket=env.BUCKET;
  if(path==='/sync/verify'){
    const {body}=await load(bucket);
    const listing=await bucket.list({prefix:'files/',limit:1000});
    return json({ok:true,status:body.state?.status,phase:body.state?.pending?.phase||body.state?.phase,
      exports:body.state?.exports?.map(item=>item.version),updated:body.updated,queued:!!body.command,
      files:listing.objects.map(obj=>({name:obj.key.slice(6),bytes:obj.size}))});
  }
  if(path.startsWith('/sync/file/')){
    const name=path.slice('/sync/file/'.length);
    if(!filePattern.test(name) && !knowledge.test(name)) return fail(404,'Unavailable.');
    const length=Number(request.headers.get('Content-Length'));
    if(!length || length>36000000) return fail(413,'Unsupported asset size.');
    await bucket.put('files/'+name,request.body);
    return json({ok:true});
  }
  if(path!=='/sync')return fail(404,'Unavailable.');
  const data=await request.json();
  if(!/^[a-f0-9]{64}$/.test(data.revision)||!data.state?.plan) return fail(400,'Missing checkpoint.');
  for(let i=0;i<4;i++){
    const {etag,body}=await load(bucket);
    let command=body.command||null;
    let message=body.message||'';
    if(command && command.id===data.ack){
      message=data.error?'That request was not applied. Review the current step.':'';
      command=null;
    }
    if(command && command.revision!==data.revision){
      message='The checkpoint changed. Check History before trying again.';
      command=null;
    }
    if(command && Date.now()-command.created>90000 && (command.body.authorized || command.body.expected_authorized)){
      message='Live permission expired. Review the current session.';
      command=null;
    }
    const next={state:data.state,revision:data.revision,command,message,updated:Date.now()};
    // Idle heartbeats never need a fresh copy of the large Library.
    if(!data.ack && body.revision===next.revision && !body.command && Date.now()-body.updated<19000)
      return json({ok:true,command:null});
    if(await commit(bucket,etag,next))return json({ok:true,command});
  }
  return fail(409,'Sync busy.');
}
function check(path,data,record){
  const s=record.state;
  if(!data||typeof data!=='object'||Array.isArray(data))return false;
  const keys=(...names)=>Object.keys(data).sort().join(',')===names.sort().join(',');
  if(path==='/api/pause')return keys() && s.authorized;
  if(path==='/api/decide')return keys('id','action','note','expected_authorized') &&
    s.status==='waiting' && !!s.pending && data.id===s.pending.id && data.expected_authorized===s.authorized &&
    ['accept','dismiss','extend'].includes(data.action) && typeof data.note==='string' && data.note.length<=400 &&
    !/\x00|\bsk-[a-zA-Z0-9_-]{20,}/.test(data.note);
  if(path==='/api/start')return keys('through','allow_transfer','authorized') &&
    s.status!=='running' && Number.isInteger(data.through) && data.through>=(s.pending?.page || 3) &&
    s.plan.some(p=>p.number===data.through) && typeof data.authorized==='boolean' &&
    data.authorized===data.allow_transfer && (!data.authorized || s.ready);
  return false;
}
async function handle(request,env){
  const url=new URL(request.url),path=url.pathname;
  if(path==='/sync'||path.startsWith('/sync/'))return sync(request,env,path);
  if(!request.headers.get('oai-authenticated-user-id'))return fail(403,'Sign in to your private Site.');
  const bucket=env.BUCKET;
  if(request.method==='GET'){
    const name=path==='/'?'index.html':path.slice(1);
    if(Object.hasOwn(assets,name))return new Response(assets[name].replace('__CSRF__',crypto.randomUUID()),
      {headers:{...headers,'Content-Type':types[name.split('.').pop()]}});
    if(filePattern.test(name))return serve(bucket,name);
    if(path==='/api/state'){
      const {body}=await load(bucket);
      if(!body.state)return fail(503,'Waiting for the first sync from Codex.');
      return json({...body.state,bridge:{connected:fresh(body),updated:body.updated,revision:body.revision,
        queued:body.command?.body?.action||body.command?.path?.split('/').pop()||'',error:body.message}});
    }
    if(path==='/api/knowledge'){
      const id=url.searchParams.get('ticket');
      if(!/^(?:current|[a-f0-9]{64})$/.test(id))return fail(400,'Invalid record.');
      const {body}=await load(bucket);
      if(id!=='current' && id!==body.state?.pending?.id)return fail(409,'Refresh your page.');
      return serve(bucket,'knowledge/'+id+'.json');
    }
    return fail(404,'Unavailable.');
  }
  // Reject cross-site writes, stale tabs and any second action while one is queued.
  if(request.method!=='POST'||request.headers.get('Origin')!==url.origin ||
     !request.headers.get('X-CSRF-Token') || !request.headers.get('Content-Type')?.startsWith('application/json') ||
     Number(request.headers.get('Content-Length'))>5000)return fail(403,'Use the private dashboard.');
  const {etag,body}=await load(bucket);
  if(!body.state || request.headers.get('X-Studio-Revision')!==body.revision || body.command)
    return fail(409,'Another action or update is pending. Refresh Studio.');
  const data=await request.json();
  if(!check(path,data,body))return fail(400,'Check the current page and decision.');
  if(!fresh(body) && path!=='/api/pause' && (path!=='/api/decide'||body.state.authorized))
    return fail(409,'Resume this Codex workspace before starting new work.');
  const command={id:crypto.randomUUID(),path,body:data,revision:body.revision,created:Date.now()};
  if(!await commit(bucket,etag,{...body,command,message:''}))return fail(409,'The checkpoint changed. Refresh Studio.');
  return json({ok:true});
}
export default {async fetch(request,env){
  try{return await handle(request,env)}
  catch{return fail(503,'Studio is reconnecting. Check History before repeating an action.')}
}};
