import assert from 'node:assert/strict';
import site from './dist/server/index.js';
const map=new Map();
const BUCKET={
  async get(k){const item=map.get(k);return item?{etag:item.tag,json:async()=>JSON.parse(item.data),body:item.data}:null},
  async put(k,data,opts){
    if(opts?.onlyIf?.etagMatches && map.get(k)?.tag!==opts.onlyIf.etagMatches)return null;
    if(opts?.onlyIf?.etagDoesNotMatch && map.has(k))return null;
    const tag=crypto.randomUUID();
    map.set(k,{tag,data});return {etag:tag};
  }
};
const root='https://test.invalid';
const env={BUCKET,BOOKMASTER_SYNC_KEY:crypto.randomUUID()};
const auth={'oai-authenticated-user-id':'owner'};
const service={'X-BookMaster-Sync':env.BOOKMASTER_SYNC_KEY};
const request=(path,headers={},data)=>site.fetch(new Request(root+path,{headers,method:data?'POST':'GET',body:data?JSON.stringify(data):undefined}),env);
const rev='f'.repeat(64),state={pending:{id:'s'},authorized:false,status:'waiting',plan:[{number:3}]};
const post={...auth,Origin:root,'X-CSRF-Token':'test','Content-Type':'application/json','X-Studio-Revision':rev};
const packet={state,revision:rev,ack:null};
const decision={id:'s',action:'accept',expected_authorized:false,note:''};
assert.equal((await request('/')).status,403);
assert.equal((await request('/sync',auth,packet)).status,403);
assert.equal((await request('/sync',service,packet)).status,200);
assert.match(await (await request('/',auth)).text(),/BookMaster/);
assert.equal((await request('/api/state',auth)).status,200);
assert.equal((await request('/api/knowledge?ticket=wrong',auth)).status,400);
assert.equal((await request('/api/decide',{...post,Origin:'https://other.invalid'},decision)).status,403);
assert.equal((await request('/api/decide',post,{...decision,id:'wrong'})).status,400);
assert.equal((await request('/api/decide',post,decision)).status,200);
assert.equal((await request('/api/decide',post,decision)).status,409);
const response=await (await request('/sync',service,packet)).json();
assert.deepEqual(response.command.body,decision);
assert.equal((await (await request('/sync',service,{...packet,ack:response.command.id})).json()).command,null);
assert.equal((await request('/api/decide',post,{...decision,expected_authorized:true})).status,400);
assert.equal((await request('/api/start',post,{authorized:true,allow_transfer:true,through:3})).status,400);
console.log('Verified owner access, revision, consent, single pending command and acknowledgement.');
