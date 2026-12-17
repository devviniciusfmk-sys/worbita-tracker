import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isIP} from 'node:net';
const hash=v=>createHash('sha256').update(v).digest('hex');
const text=v=>String(v).trim().toLowerCase();
const compact=v=>text(v).normalize('NFD').replace(/\p{M}/gu,'').replace(/[^a-z0-9]/g,'');
// Supply customer fields only with lawful matching data; no fabricated fallback.
export function userData(input={}){
 const out={};
 for(const k of ['em','ph','fn','ln','ct','st','zp','country','external_id']){
  if(input[k]===undefined)continue;
  const values=Array.isArray(input[k])?input[k]:[input[k]];
  const normalized=values.map(v=>k==='em'||k==='external_id'?text(v):k==='ph'?String(v).replace(/\D/g,''):compact(v)).filter(Boolean);
  if(k==='ph'&&normalized.some(v=>!/^\d{8,15}$/.test(v)))throw Error('phone_requires_country_code');
  if(normalized.length)out[k]=normalized.map(hash);
 }
 for(const k of ['client_ip_address','client_user_agent','fbc','fbp'])if(typeof input[k]==='string'&&input[k].trim())out[k]=input[k].trim();
 if(!Object.keys(out).length)throw Error('matching_data_required');
 return out;
}
export function purchaseEvent(order,{sourceUrl,matching,consent=false}={}){
 if(consent!==true)throw Error('consent_required');
 if(order.status!=='approved'||!order.approved_at)throw Error('approved_purchase_required');
 if(!['hotmart','cakto','kirvano','pulsefy'].includes(order.platform)||!order.platform_order_id)throw Error('invalid_order');
 const url=new URL(sourceUrl);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('clean_https_source_required');
 if(order.amount_minor===null||order.amount_minor===undefined||!Number.isSafeInteger(Number(order.amount_minor))||Number(order.amount_minor)<0||!/^[A-Z]{3}$/.test(order.currency))throw Error('invalid_money');
 return {event_name:'Purchase',event_id:`purchase_${order.platform}_${order.platform_order_id}`,event_time:Math.floor(new Date(order.approved_at).getTime()/1000),action_source:'website',event_source_url:url.href,user_data:userData(matching),custom_data:{currency:order.currency,value:Number(order.amount_minor)/100,order_id:order.platform_order_id}};
}
export function validateEvent(e,now=Date.now()){
 if(!e||typeof e!=='object'||Array.isArray(e)||JSON.stringify(e).length>16384)throw Error('invalid_event_shape');
 if(Object.keys(e).some(k=>!['event_name','event_id','event_time','action_source','event_source_url','user_data','custom_data'].includes(k)))throw Error('unexpected_event_field');
 if(e.custom_data&&Object.keys(e.custom_data).some(k=>!['currency','value','order_id','content_ids','content_type'].includes(k)))throw Error('unexpected_custom_field');
 if(e.event_name!=='Purchase'||typeof e.event_id!=='string'||!/^[A-Za-z0-9_#.-]{1,200}$/.test(e.event_id)||e.event_id.startsWith('fixture_purchase_'))throw Error('invalid_event');
 if(!Number.isInteger(e.event_time)||e.event_time>Math.floor(now/1000)||e.event_time<Math.floor(now/1000)-604800)throw Error('event_time_outside_window');
 if(typeof e.event_source_url!=='string'||e.event_source_url.length>2048)throw Error('invalid_source');
 const url=new URL(e.event_source_url);if(url.protocol!=='https:'||url.search||url.hash||url.username||url.password)throw Error('invalid_source');
 if(e.action_source!=='website'||!e.user_data||typeof e.user_data!=='object'||Array.isArray(e.user_data)||!Object.keys(e.user_data).length||e.destination||e.test_event_code)throw Error('invalid_payload');
 const hashKeys=['em','ph','fn','ln','ct','st','zp','country','external_id'];
 for(const [k,v] of Object.entries(e.user_data)){
  if(hashKeys.includes(k)){if(!Array.isArray(v)||!v.length||v.length>10||v.some(x=>typeof x!=='string'||!/^([a-f0-9]{64})$/.test(x)))throw Error('unhashed_matching_data');}
  else if(!['client_ip_address','client_user_agent','fbc','fbp'].includes(k)||typeof v!=='string'||!v||v.length>1024||/[\r\n\x00]/.test(v))throw Error('invalid_matching_field');
 }
 if(e.user_data.client_ip_address&&!isIP(e.user_data.client_ip_address))throw Error('invalid_ip');
 for(const k of ['fbc','fbp'])if(e.user_data[k]&&!/^fb\.[0-9]+\.[0-9]+\.[A-Za-z0-9_-]{1,512}$/.test(e.user_data[k]))throw Error('invalid_cookie');
 if(e.custom_data&&(typeof e.custom_data!=='object'||Array.isArray(e.custom_data)))throw Error('invalid_custom_data');
 if(e.custom_data?.order_id!==undefined&&(typeof e.custom_data.order_id!=='string'||!/^[A-Za-z0-9_#.-]{1,160}$/.test(e.custom_data.order_id)))throw Error('invalid_order_id');
 if(e.custom_data?.content_ids!==undefined&&(!Array.isArray(e.custom_data.content_ids)||e.custom_data.content_ids.length>100||e.custom_data.content_ids.some(x=>typeof x!=='string'||!x||x.length>160)))throw Error('invalid_content_ids');
 if(e.custom_data?.content_type!==undefined&&!['product','product_group'].includes(e.custom_data.content_type))throw Error('invalid_content_type');
 if(e.event_name==='Purchase'&&(!Number.isFinite(e.custom_data?.value)||e.custom_data.value<0||e.custom_data.value>1e9||!/^[A-Z]{3}$/.test(e.custom_data.currency)))throw Error('invalid_money');
}
// resolveSecret may read an OpenBot secret file or a server-side Vault RPC.
// Never send a token to the panel, DB queue, URL or logger.
export function createMetaSender({pixelId,version='v26.0',testEventCode,enabled=false,resolveSecret,fetchImpl=fetch,timeoutMs=8000,now=Date.now}={}){
 if(!/^\d{5,30}$/.test(pixelId||'')||!/^v\d+\.0$/.test(version)||!/^TEST[A-Za-z0-9_-]+$/.test(testEventCode||'')||typeof resolveSecret!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw Error('invalid_meta_test_config');
 const endpoint=`https://graph.facebook.com/${version}/${pixelId}/events`;
 return async event=>{
  if(!enabled)throw Error('meta_transport_disabled');
  validateEvent(event,now());
  const token=await resolveSecret();if(typeof token!=='string'||!token.trim())throw Error('meta_secret_missing');
  // Form-body access_token matches official API example, not the URL.
  const body=new URLSearchParams({access_token:token.trim(),data:JSON.stringify([event]),test_event_code:testEventCode});
  try{
   const response=await fetchImpl(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/x-www-form-urlencoded'},body,signal:AbortSignal.timeout(timeoutMs)});
   let data;try{data=await response.json();}catch{return {state:response.status>=500||response.ok?'retry':'failed',httpStatus:response.status,reason:'invalid_response'};}
   if(response.ok&&data.events_received===1)return {state:'delivered',httpStatus:response.status,events_received:1,fbtrace_id:typeof data.fbtrace_id==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(data.fbtrace_id)?data.fbtrace_id:null};
   return {state:response.status>=500||response.status===429||data.error?.is_transient===true?'retry':'failed',httpStatus:response.status,reason:'meta_rejected',code:Number.isInteger(data.error?.code)?data.error.code:null};
  }catch{return {state:'retry',reason:'transport_error'};}
 };
}
export async function secretFromFile(path){if(!path||!path.startsWith('/'))throw Error('absolute_secret_path_required');return (await readFile(path,'utf8')).trim();}
export async function initMetaQueue(db){await db.exec(await readFile(new URL('../migrations/002_meta_test_queue.sql',import.meta.url),'utf8'));}
export async function enqueueMeta(db,event,{pixelId,testEventCode,now=Date.now()}={}){
 validateEvent(event,now);
 if(!/^\d{5,30}$/.test(pixelId||'')||!/^TEST[A-Za-z0-9_-]+$/.test(testEventCode||''))throw Error('invalid_destination');
 // Destination participates in identity; immutable payload on retry.
 await db.query('insert into tracker_private.meta_test_queue(pixel_id,test_code,event_id,payload) values($1,$2,$3,$4::jsonb) on conflict(pixel_id,test_code,event_id) do nothing',[pixelId,testEventCode,event.event_id,JSON.stringify(event)]);
}
export async function drainMeta(db,sender,{pixelId,testEventCode,eventId,now=Date.now()}={}){
 const rows=(await db.query("select * from tracker_private.meta_test_queue where pixel_id=$1 and test_code=$2 and state in ('pending','retry') and next_attempt_at <= $3 and ($4::text is null or event_id=$4) order by event_id",[pixelId,testEventCode,new Date(now).toISOString(),eventId||null])).rows;
 for(const row of rows)await db.transaction(async tx=>{
  const current=(await tx.query('select * from tracker_private.meta_test_queue where pixel_id=$1 and test_code=$2 and event_id=$3 for update',[pixelId,testEventCode,row.event_id])).rows[0];
  if(!['pending','retry'].includes(current.state)||new Date(current.next_attempt_at)>new Date(now))return;
  let result;try{result=await sender(current.payload);}catch{result={state:'failed',reason:'configuration_or_payload_invalid'};}
  const attempts=current.attempts+1,minutes=[1,5,15,60][Math.min(attempts-1,3)];
  await tx.query('update tracker_private.meta_test_queue set state=$4,attempts=$5,next_attempt_at=$6,response=$7::jsonb where pixel_id=$1 and test_code=$2 and event_id=$3',[pixelId,testEventCode,row.event_id,result.state==='retry'&&attempts>=6?'failed':result.state,attempts,new Date(now+minutes*60000).toISOString(),JSON.stringify(result)]);
 });
}
