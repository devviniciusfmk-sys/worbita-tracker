import {authorized,normalize,hash} from './normalize.mjs';
import {fixtureIntegration} from '../../fase2/src/integrations.mjs';
import {enqueue} from './store.mjs';
const json=(status,data)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
export function createWebhookHandler(db,{resolveIntegration}={}){return async req=>{
 const url=new URL(req.url),platform=url.pathname.match(/^\/wh-(hotmart|cakto|kirvano)$/)?.[1];
 if(!platform)return json(404,{error:'not_found'});
 if(req.method!=='POST')return json(405,{error:'method'});
 if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))return json(415,{error:'json_required'});
 // Bound the stream, including chunked bodies, before parsing or authentication.
 let raw=Buffer.alloc(0);
 if(req.body){const reader=req.body.getReader();while(true){const {value,done}=await reader.read();if(done)break;raw=Buffer.concat([raw,Buffer.from(value)]);if(raw.length>65536){await reader.cancel();return json(413,{error:'body_limit'});}}}
 let integration;
 try{integration=await (resolveIntegration||fixtureIntegration)(platform,req.headers.get('x-tracker-integration'));}catch{return json(401,{error:'unauthorized'});}
 if(!integration||typeof integration.id!=='string'||typeof integration.secret!=='string'||!integration.secret||!Array.isArray(integration.products)||!authorized(platform,req.headers,raw,Date.now(),integration.secret))return json(401,{error:'unauthorized'});
 let events;
 let payload;
 try{payload=JSON.parse(raw.toString('utf8'));events=normalize(platform,payload);}catch{return json(400,{error:'invalid_fictional_payload'});}
 if(!events.length)return json(200,{accepted:true,ignored:true});
 const requested=url.searchParams.get('site'),key=integration.siteKey;
 if(requested&&requested!==key)return json(400,{error:'integration_site_scope'});
 if(key){
 const site=(await db.query('select owner_id from sites where site_key=$1',[key])).rows[0];
 if(!site||site.owner_id!==integration.owner||payload._fixture_account!==integration.account||events.some(e=>!integration.products.includes(e.productId)))return json(403,{error:'integration_scope'});
 for(const event of events)if(event.sid){
 const sessions=(await db.query('select s.site_key from sessions x join sites s on s.id=x.site_id where x.id=$1',[event.sid])).rows;
 if(!sessions.some(s=>s.site_key===key))return json(403,{error:'session_scope'});
 }
 }
 if(key&&!(await db.query('select id from sites where site_key=$1',[key])).rows.length)return json(400,{error:'site_key'});
 try{
  const delivery=hash(JSON.stringify([integration.id,events]));
  return json(200,await enqueue(db,platform,delivery,events,key,integration.id));
 }catch{return json(503,{error:'durable_inbox_unavailable'});}
};}
