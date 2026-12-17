// Receptor de PRODUÇÃO do webhook da Cakto -> tabelas sales / sale_events no banco do coletor.
// Autenticação: campo "secret" no corpo (formato da Cakto) OU cabeçalhos x-cakto-timestamp + x-cakto-signature (HMAC),
// ambos conferidos contra o segredo em $CREDENTIALS_DIRECTORY/cakto_secret.
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {enqueuePurchase} from './capi.mjs';
const KNOWN={ // produtos principais conhecidos (qualquer outro produto da conta também é aceito)
 '00000000-0000-4000-8000-0000000000a1':{site:'a1c2e3f4-0001-4a00-8a00-000000000001',label:'Landing A'},
 '00000000-0000-4000-8000-0000000000b1':{site:'a1c2e3f4-0002-4a00-8a00-000000000002',label:'Landing B'}};
const OFFERS={'offer_a':'a1c2e3f4-0001-4a00-8a00-000000000001','offer_b':'a1c2e3f4-0002-4a00-8a00-000000000002'};
const STATUS={purchase_approved:'approved',refund:'refunded',chargeback:'chargeback',purchase_refused:'refused',pix_gerado:'pending',boleto_gerado:'pending',picpay_gerado:'pending',openfinance_nubank_gerado:'pending',checkout_abandonment:'abandoned',subscription_canceled:'canceled',subscription_renewed:'approved'};
const UTM=['utm_source','utm_medium','utm_campaign','utm_content','utm_term','utm_id','src','sck','fbclid'];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=x=>createHash('sha256').update(String(x)).digest('hex');
const same=(a,b)=>{const x=Buffer.from(String(a??'')),y=Buffer.from(String(b??''));return x.length>0&&x.length===y.length&&timingSafeEqual(x,y);};
const t=(x,n=200)=>x==null||x===''?null:String(x).slice(0,n);
export const SCHEMA=`
create table if not exists public.sales (
 order_id text primary key, ref_id text, parent_order text, offer_type text,
 product_id text, product_name text, offer_id text, offer_name text,
 site_id uuid, session_id uuid, visitor_id uuid, attribution text,
 status text not null, amount numeric, base_amount numeric, currency text, payment_method text,
 utm jsonb not null default '{}', fbc text, customer_email_hash text,
 paid_at timestamptz, refunded_at timestamptz, chargeback_at timestamptz, created_at timestamptz,
 first_received timestamptz not null default now(), updated_at timestamptz not null default now(),
 payload jsonb not null);
create table if not exists public.sale_events (
 id bigint generated always as identity primary key, order_id text not null, event text not null,
 status text not null, received_at timestamptz not null default now(), payload_hash text not null,
 unique(order_id,event,payload_hash));
alter table public.sales add column if not exists teste boolean not null default false;
update public.sales set teste=true where not teste and (order_id like 'TESTE-%' or (utm->>'utm_source'='test' and utm->>'utm_medium'='webhook') or product_name ~* '^produto\\s*teste$');
update public.sales set payload=payload-'card'-'boleto'-'pix'-'picpay'-'address'-'shipping' where payload ?| array['card','boleto','pix','picpay','address','shipping'];
update public.sales set payload=jsonb_set(payload,'{subscription}',(payload->'subscription')-'customer') where payload->'subscription' ? 'customer';
create index if not exists sales_campaign on public.sales((utm->>'utm_campaign'),(utm->>'utm_content'));`;
export async function loadSecret(){
 const dir=process.env.CREDENTIALS_DIRECTORY;if(!dir)return '';
 try{return (await readFile(join(dir,'cakto_secret'),'utf8')).trim();}catch{return '';}
}
export function authorized(secret,body,headers,raw){
 if(!secret||secret.length<16)return false;
 if(body&&typeof body.secret==='string'&&same(body.secret,secret))return true;
 const ts=String(headers['x-cakto-timestamp']||'');
 if(/^\d{10}$/.test(ts)&&Math.abs(Date.now()/1000-Number(ts))<=300){
  const exp='v1='+createHmac('sha256',secret).update(ts+'.').update(raw).digest('hex');
  return String(headers['x-cakto-signature']||'').split(',').some(x=>same(x.trim(),exp));
 }
 return false;
}
function utmFrom(d){
 const out={};const put=(k,v)=>{if(UTM.includes(k)&&v!=null&&v!==''&&!out[k])out[k]=String(v).slice(0,200);};
 for(const k of UTM)put(k,d[k]);
 for(const box of [d.utm,d.utms,d.tracking,d.trackingParameters,d.metadata])if(box&&typeof box==='object')for(const k of UTM)put(k,box[k]);
 for(const u of [d.checkoutUrl,d.checkout_url,d.url])try{const q=new URL(u).searchParams;for(const k of UTM)put(k,q.get(k));}catch{}
 if(!out.fbclid&&typeof d.fbc==='string'){const m=d.fbc.match(/^fb\.\d+\.\d+\.(.+)$/);if(m)out.fbclid=m[1].slice(0,200);}
 return out;
}
function when(v){if(!v)return null;const s=typeof v==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)?v.replace(' ','T')+'-03:00':v;const d=new Date(s);return Number.isFinite(d.getTime())?d.toISOString():null;}
const num=v=>{const n=typeof v==='string'?Number(v.replace(',','.')):v;return typeof n==='number'&&Number.isFinite(n)?n:null;};
export function shape(x,d=0){if(d>4)return '…';if(Array.isArray(x))return x.length?[shape(x[0],d+1)]:[];if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).slice(0,80).map(k=>[k,shape(x[k],d+1)]));return x===null?'null':typeof x;}
const TESTKEYS=['test','is_test','isTest','sandbox','testMode'];
// O teste do painel da Cakto não traz flag: vem com utm_source=test, utm_medium=webhook e produto "ProdutoTeste".
export function isTest(body,d){return [body,d].some(o=>o&&TESTKEYS.some(k=>o[k]===true||o[k]==='true'))||(d?.utm_source==='test'&&d?.utm_medium==='webhook')||/^produto\s*teste$/i.test(String(d?.product?.name||''));}
// O recibo pode trazer endereço de rede em campos de integrações aninhadas.
function removeIpFields(object) {
 for (const [key,value] of Object.entries(object)) {
  const name=key.replace(/[^a-z0-9]/gi,'').toLowerCase();
  if (/^(?:(?:client|customer|buyer|user|remote|source|forwarded)?ip(?:address|v4|v6)?|xrealip|xforwardedfor)$/.test(name)) delete object[key];
  else if (value&&typeof value==='object') removeIpFields(value);
 }
}
export async function handleCakto(db,secret,raw,headers){
 let body;try{body=JSON.parse(raw.toString('utf8'));}catch{return [400,{error:'json'}];}
 console.log('cakto_formato',JSON.stringify({headers:Object.keys(headers).filter(h=>h.startsWith('x-')),event:typeof body?.event==='string'?body.event.slice(0,60):null,shape:shape(body)}));
 if(!authorized(secret,body,headers,raw))return [401,{error:'nao_autorizado'}];
 const event=t(body.event,80);const status=STATUS[event]||'other';
 const list=Array.isArray(body.data)?body.data:[body.data];
 if(!list.length||list.length>50||list.some(d=>!d||typeof d!=='object'))return [400,{error:'data'}];
 const out=[];
 for(const d of list){
  const orderId=t(d.id,120);if(!orderId)return [400,{error:'order_id'}];
  const safe=structuredClone(d);const email=d.customer?.email;delete safe.customer;delete safe.secret;delete safe.card;delete safe.boleto;delete safe.pix;delete safe.picpay;delete safe.address;delete safe.shipping;if(safe.subscription)delete safe.subscription.customer;
  const payloadHash=sha(JSON.stringify([event,safe]));
  removeIpFields(safe);
  const utm=utmFrom(d);const productId=t(d.product?.id,80),offerId=t(d.offer?.id,80);
  const known=KNOWN[productId];
  let site=known?.site||OFFERS[offerId]||OFFERS[t(d.product?.short_id,40)]||null;
  // Liga à visita: 1) sck com o id de sessão do t.js; 2) fbclid igual ao da sessão (mais recente).
  let sid=null,vid=null,attribution='utm_do_checkout';
  const sck=utm.sck||'';const m=sck.match(/(?:^|\|)(?:sid_)?([0-9a-f-]{36})(?=$|\|)/i);
  if(m&&UUID.test(m[1])){const r=(await db.query('select site_id,id,visitor_id from sessions where id=$1 and ($2::uuid is null or site_id=$2) limit 1',[m[1].toLowerCase(),site])).rows[0];if(r){sid=r.id;vid=r.visitor_id;site=site||r.site_id;attribution='sessao_sck';}}
  if(!sid&&utm.fbclid){const r=(await db.query("select site_id,id,visitor_id from sessions where utm->>'fbclid'=$1 and ($2::uuid is null or site_id=$2) order by started_at desc limit 1",[utm.fbclid,site])).rows[0];if(r){sid=r.id;vid=r.visitor_id;site=site||r.site_id;attribution='sessao_fbclid';}}
  if(!Object.keys(utm).length&&!sid)attribution='sem_utm';
  const row=[orderId,t(d.refId,120),t(d.parent_order,120),t(d.offer_type,40),productId,t(d.product?.name),offerId,t(d.offer?.name),site,sid,vid,attribution,
   status,num(d.amount),num(d.baseAmount),t(d.currency||'BRL',3),t(d.paymentMethod||d.paymentMethodName,40),JSON.stringify(utm),t(d.fbc,300),email?sha(String(email).trim().toLowerCase()):null,
   when(d.paidAt),when(d.refundedAt),when(d.chargedbackAt),when(d.createdAt),JSON.stringify(safe),isTest(body,d)||orderId.startsWith('TESTE-')];
  // Estado só "regride" de reembolso/chargeback por outro evento terminal; pendente não sobrescreve aprovado.
  await db.query(`insert into sales(order_id,ref_id,parent_order,offer_type,product_id,product_name,offer_id,offer_name,site_id,session_id,visitor_id,attribution,
   status,amount,base_amount,currency,payment_method,utm,fbc,customer_email_hash,paid_at,refunded_at,chargeback_at,created_at,payload,teste)
   values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20,$21,$22,$23,$24,$25::jsonb,$26)
   on conflict(order_id) do update set
    status=case when sales.status in ('refunded','chargeback') and excluded.status not in ('refunded','chargeback') then sales.status
                when sales.status='approved' and excluded.status in ('pending','refused','abandoned','other') then sales.status else excluded.status end,
    amount=coalesce(excluded.amount,sales.amount),paid_at=coalesce(sales.paid_at,excluded.paid_at),
    refunded_at=coalesce(excluded.refunded_at,sales.refunded_at),chargeback_at=coalesce(excluded.chargeback_at,sales.chargeback_at),
    utm=case when excluded.utm='{}'::jsonb then sales.utm else sales.utm||excluded.utm end,
    site_id=coalesce(sales.site_id,excluded.site_id),session_id=coalesce(sales.session_id,excluded.session_id),visitor_id=coalesce(sales.visitor_id,excluded.visitor_id),
    attribution=case when sales.session_id is not null then sales.attribution else excluded.attribution end,
    payload=excluded.payload,teste=sales.teste or excluded.teste,updated_at=now()`,row);
  const ins=await db.query('insert into sale_events(order_id,event,status,payload_hash) values($1,$2,$3,$4) on conflict do nothing',[orderId,event||'?',status,payloadHash]);
  if(sid&&status==='approved'&&!row[25])await db.query('update sessions set converted=true where id=$1',[sid]);
  const teste=isTest(body,d)||orderId.startsWith('TESTE-');let capi=null;
  // CAPI: só Purchase de venda aprovada real. Reembolso/chargeback: só registrados em sales/sale_events, sem evento negativo.
  if(event==='purchase_approved'&&!teste&&known&&!d.parent_order&&d.offer_type!=='order_bump'){try{const sess=sid?(await db.query('select started_at,utm,country,landing_url,meta_fbc as fbc,meta_fbp as fbp from sessions where id=$1 and site_id=$2 limit 1',[sid,site])).rows[0]:null;capi=(await enqueuePurchase(db,d,sess)).capi;}catch(e){capi='erro';console.error('capi_enqueue',e?.message);}}
  out.push({capi,pedido:orderId,status,teste:isTest(body,d)||orderId.startsWith('TESTE-'),atribuicao:attribution,produto:known?.label||t(d.product?.name,80),duplicado:ins.affectedRows===0});
 }
 return [200,{ok:true,evento:event,registros:out}];
}
export const REPORT={
 por_campanha:`select coalesce(utm->>'utm_campaign','(sem campanha)') campanha,coalesce(utm->>'utm_content','(sem criativo)') criativo,
  count(*) filter(where status='approved')::int aprovadas,coalesce(sum(amount) filter(where status='approved'),0)::float receita_aprovada,
  count(*) filter(where status in ('refunded','chargeback'))::int reembolsos_chargebacks,coalesce(sum(amount) filter(where status in ('refunded','chargeback')),0)::float valor_estornado
  from sales where not teste group by 1,2 order by receita_aprovada desc,aprovadas desc`,
 por_produto:`select coalesce(product_name,product_id) produto,coalesce(offer_type,'?') tipo,status,count(*)::int pedidos,coalesce(sum(amount),0)::float valor from sales where not teste group by 1,2,3 order by 1,2,3`,
 ultimas:`select order_id,status,product_name,offer_type,amount,payment_method,attribution,utm,paid_at,refunded_at,chargeback_at,updated_at from sales where not teste order by updated_at desc limit 20`};
