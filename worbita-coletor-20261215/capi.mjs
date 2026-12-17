import {metaIdentifiers} from './meta-identifiers.mjs';
// Purchase pela API de Conversões do Meta a partir do webhook da Cakto.
// DESLIGADO por padrão: só envia com CAPI_ENABLED=1. Desligado, a venda fica registrada em capi_outbox com state='desligado' e nunca é enviada depois.
// Sem dado pessoal em claro: e-mail, telefone e país só entram em SHA-256, calculados em memória. Nada de cartão ou endereço.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
const PIXEL=process.env.CAPI_PIXEL_ID||'SEU_PIXEL_ID';
const GRAPH=process.env.CAPI_GRAPH_VERSION||'v21.0';
export const CAPI_ON=()=>process.env.CAPI_ENABLED==='1';
const sha=x=>createHash('sha256').update(String(x)).digest('hex');
const DDI={MX:'52',BR:'55',US:'1',CA:'1',CO:'57',AR:'54',CL:'56',PE:'51',EC:'593',ES:'34',PT:'351',GT:'502',UY:'598',PY:'595',BO:'591',CR:'506',PA:'507',DO:'1',VE:'58'};
export const CAPI_SCHEMA=`
create table if not exists public.capi_outbox (
 event_id text primary key, order_id text not null, state text not null, attempts integer not null default 0,
 next_at timestamptz not null default now(), payload jsonb not null, response jsonb, last_error text,
 created_at timestamptz not null default now(), sent_at timestamptz);
create unique index if not exists capi_outbox_order on public.capi_outbox(order_id);
create index if not exists capi_outbox_due on public.capi_outbox(state,next_at);`;
let token=null;
async function loadToken(){
 if(token)return token;
 const files=[process.env.CAPI_TOKEN_FILE,process.env.CREDENTIALS_DIRECTORY&&join(process.env.CREDENTIALS_DIRECTORY,'meta_token')].filter(Boolean);
 for(const f of files){try{const v=(await readFile(f,'utf8')).trim();if(v){token=v;return v;}}catch{}}
 return null;
}
// A Cakto só pode compartilhar o ID exato do pagamento com o pixel.
export function eventIdOf(d){
 const id=d.payment_id??d.paymentId??d.payment?.id;
 return typeof id==='string' && /^[A-Za-z0-9_-]{1,120}$/.test(id) ? id : null;
}
const email=e=>{const v=String(e||'').trim().toLowerCase();return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)?v:null;};
function phone(p,cc,country){
 let v=String(p||'').replace(/\D/g,'').replace(/^0+/,'');if(v.length<7)return null;
 let ddi=String(cc||'').replace(/\D/g,'')||DDI[String(cc||'').toUpperCase()]||DDI[country]||'';
 if(ddi&&!v.startsWith(ddi)&&v.length<=10)v=ddi+v;
 return v.length>=8&&v.length<=15?v:null;
}
function secs(v){if(!v)return null;const s=typeof v==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)?v.replace(' ','T')+'-03:00':v;const t=new Date(s).getTime();return Number.isFinite(t)?Math.floor(t/1000):null;}
const num=v=>{const n=typeof v==='string'?Number(v.replace(',','.')):v;return typeof n==='number'&&Number.isFinite(n)?n:null;};
// Monta o evento. sess = {started_at, utm, country} da visita ligada por sck/fbclid (pode ser null).
export function buildPurchase(d,sess){
 const country=(/^[A-Z]{2}$/i.test(String(d.countryCode||d.customer?.country||''))?String(d.countryCode||d.customer.country):sess?.country||'').toUpperCase()||null;
 const ud={};
 const em=email(d.customer?.email);if(em)ud.em=[sha(em)];
 const ph=phone(d.customer?.phone,d.customer?.phoneCountry||d.customer?.ddi,country);if(ph)ud.ph=[sha(ph)];
 if(country)ud.country=[sha(country.toLowerCase())];
 const {fbc,fbp}=metaIdentifiers(sess);
 if(fbc)ud.fbc=fbc;
 else{
  const fbclid=sess?.utm?.fbclid;
  const ts=new Date(sess?.started_at).getTime();
  if(typeof fbclid==='string' && /^[\w-]{1,200}$/.test(fbclid) && ts>0)ud.fbc=`fb.1.${ts}.${fbclid}`;
 }
 if(fbp)ud.fbp=fbp;
 const value=num(d.amount), currency=String(d.currency??'').toUpperCase(), event_time=secs(d.paidAt);
 if(value===null || value<0 || !/^[A-Z]{3}$/.test(currency) || !event_time)return null;
 const cd={value,currency,order_id:String(d.id)};
 if(d.product?.id){cd.content_ids=[String(d.product.id)];cd.content_type='product';}
 const ev={event_name:'Purchase',event_time,action_source:'website',user_data:ud,custom_data:cd};
 if(sess?.landing_url){
  const url=new URL(sess.landing_url);
  if(url.protocol==='https:')ev.event_source_url=url.origin+url.pathname;
 }
 return ev;
}
// Chamado pelo receptor do webhook em venda aprovada real. Idempotente: o mesmo pagamento/pedido entra uma vez só.
export async function enqueuePurchase(db,d,sess){
 const eid=eventIdOf(d);const ev=buildPurchase(d,sess);
 if(!ev)return {capi:'dados_pagamento_incompletos'};
 const state=!eid?'sem_payment_id':CAPI_ON()?'pending':'desligado';
 if(eid)ev.event_id=eid;
 const r=await db.query(`insert into capi_outbox(event_id,order_id,state,payload) values($1,$2,$3,$4::jsonb) on conflict do nothing`,[eid||'pedido:'+d.id,String(d.id),state,JSON.stringify(ev)]);
 return {capi:r.affectedRows?state:'ja_registrado'};
}
export async function sendEvents(events,testCode){
 const tk=await loadToken();if(!tk)throw Object.assign(new Error('token_ausente'),{retry:true});
 const body={data:events};if(testCode)body.test_event_code=testCode;body.access_token=tk;
 const res=await fetch(`https://graph.facebook.com/${GRAPH}/${PIXEL}/events`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 const json=await res.json().catch(()=>({}));
 if(!res.ok)throw Object.assign(new Error('graph_'+res.status),{retry:res.status>=500||res.status===429||json?.error?.is_transient===true,json});
 return json;
}
async function tick(db){
 const due=(await db.query(`select event_id,payload,attempts from capi_outbox where state='pending' and next_at<=now() and payload ? 'event_id' order by next_at limit 10`)).rows;
 for(const row of due){
  try{const json=await sendEvents([row.payload]);
   if(json.events_received!==1)throw new Error('meta_sem_confirmacao');
   await db.query(`update capi_outbox set state='sent',attempts=attempts+1,sent_at=now(),response=$2::jsonb,last_error=null where event_id=$1`,[row.event_id,JSON.stringify({events_received:json.events_received,fbtrace_id:json.fbtrace_id})]);
   console.log('capi_enviado',row.event_id,json.events_received);
  }catch(e){
   const n=row.attempts+1;const old=Date.now()/1000-row.payload.event_time>6.5*86400;
   const st=!e.retry||n>=8||old?'failed':'pending';
   await db.query(`update capi_outbox set state=$2,attempts=$3,next_at=now()+($4||' seconds')::interval,last_error=$5,response=$6::jsonb where event_id=$1`,
    [row.event_id,st,n,String(Math.min(60*2**n,6*3600)),String(e.message).slice(0,200),JSON.stringify(e.json?.error?{code:e.json.error.code,subcode:e.json.error.error_subcode,fbtrace_id:e.json.error.fbtrace_id}:null)]);
   console.error('capi_erro',row.event_id,e.message,st);
  }
 }
}
export function startCapiWorker(db){
 if(!CAPI_ON()){console.log('CAPI desligado (CAPI_ENABLED!=1): vendas ficam em capi_outbox como desligado');return;}
 let busy=false;setInterval(async()=>{if(busy)return;busy=true;try{await tick(db);}catch(e){console.error('capi_tick',e?.message);}finally{busy=false;}},30000).unref();
 console.log('CAPI ligado: pixel',PIXEL);
}
