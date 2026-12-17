import {pageViewsDaily} from './visuals.mjs';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {openDB,drain} from '../../fase2/src/store.mjs';
export async function openPhase3(path){
 const db=await openDB(path);
 await db.exec(`create table if not exists tracker_private.purchase_outbox(
 event_id text primary key, order_id uuid not null unique references orders(id), payload jsonb not null,
 state text not null default 'pending', attempts integer not null default 0);
 create table if not exists tracker_private.simulated_receipts(
 event_id text primary key references tracker_private.purchase_outbox(event_id), payload jsonb not null,
 received_at timestamptz not null default now(), deliveries integer not null default 1);`);
 await db.exec(await readFile(new URL('../migrations/003_private_rls.sql',import.meta.url),'utf8'));
 await db.exec('alter table tracker_private.purchase_outbox enable row level security; alter table tracker_private.simulated_receipts enable row level security;');
 return db;
}
export function purchaseId(platform,transaction){return 'fixture_purchase_'+createHash('sha256').update(JSON.stringify([platform,transaction])).digest('hex');}
export async function queuePurchases(db){
 await drain(db);
 const rows=(await db.query('select * from orders where approved_at is not null and amount_minor is not null')).rows;
 for(const o of rows){
  if(!o.platform_order_id.startsWith('FIXTURE-'))throw Error('fictional_orders_only');
  const event_id=purchaseId(o.platform,o.platform_order_id);
  const payload={event_name:'Purchase',event_id,event_time:Math.floor(new Date(o.approved_at).getTime()/1000),action_source:'website',user_data:{external_id:[createHash('sha256').update('fictional-only:'+o.platform+':'+o.platform_order_id).digest('hex')]},custom_data:{currency:o.currency,value:Number(o.amount_minor)/100,order_id:o.platform_order_id},test_event_code:'FIXTURE_ONLY_NOT_META',destination:'local-simulator'};
  await db.query('insert into tracker_private.purchase_outbox(event_id,order_id,payload) values($1,$2,$3::jsonb) on conflict(order_id) do nothing',[event_id,o.id,JSON.stringify(payload)]);
 }
}
// Only a local SQL simulator. No URL, token, fetch or production transport is accepted.
export async function deliver(db,{retryAll=false}={}){
 const rows=(await db.query(`select event_id,payload from tracker_private.purchase_outbox ${retryAll?'':"where state='pending'"}`)).rows;
 for(const r of rows)await db.transaction(async tx=>{
  await tx.query(`insert into tracker_private.simulated_receipts(event_id,payload) values($1,$2::jsonb)
   on conflict(event_id) do update set deliveries=tracker_private.simulated_receipts.deliveries+1`,[r.event_id,JSON.stringify(r.payload)]);
  await tx.query("update tracker_private.purchase_outbox set state='delivered',attempts=attempts+1 where event_id=$1",[r.event_id]);
 });
}
export async function simulatedEvidence(db){return {fictional:true,destination:'local-simulator',metaVerified:false,outbox:(await db.query('select * from tracker_private.purchase_outbox order by event_id')).rows,receipts:(await db.query('select * from tracker_private.simulated_receipts order by event_id')).rows};}
export function interval(from,to){
 const valid=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
 if(!valid(from)||!valid(to)||from>to||from<'2020-01-01'||to>'2099-12-31')throw Error('invalid_period');
 const start=new Date(from+'T00:00:00-03:00'),end=new Date(to+'T00:00:00-03:00');end.setUTCDate(end.getUTCDate()+1);
 return [start.toISOString(),end.toISOString()];
}
export async function snapshot(db,{site='all',from,to}={}){
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 from ||= today;to ||= today;
 const [start,end]=interval(from,to);
 const sites=(await db.query('select id,name,domain from sites order by id')).rows;
 if(site!=='all'&&site!=='unknown'&&!sites.some(s=>s.id===site))throw Error('invalid_site');
 const match=o=>site==='all'||(site==='unknown'?!o.site_id:o.site_id===site);
 const all=(await db.query('select * from orders order by approved_at desc nulls last,platform_order_id')).rows.filter(match);
 const orders=all.filter(o=>o.approved_at&&new Date(o.approved_at)>=new Date(start)&&new Date(o.approved_at)<new Date(end));
 const refunds=(await db.query(`select o.site_id,o.currency,e.refund_minor,e.occurred_at from order_events e join orders o on o.id=e.order_id where e.refund_minor is not null and e.review_reason is null and e.occurred_at >= $1 and e.occurred_at < $2`,[start,end])).rows.filter(match);
 const currencies=[...new Set([...orders.map(o=>o.currency),...refunds.map(o=>o.currency)])].sort();
 const cutoff=new Date(Math.min(new Date(end).getTime(),Date.now())).toISOString();
 const cohortRefunds=(await db.query('select order_id,refund_minor from order_events where refund_minor is not null and review_reason is null and occurred_at < $1',[cutoff])).rows;
 const money=currencies.map(currency=>{
 const approved=orders.filter(o=>o.currency===currency);const gross=approved.reduce((n,o)=>n+(o.amount_minor===null?0:Number(o.amount_minor)),0),refunded=refunds.filter(o=>o.currency===currency).reduce((n,o)=>n+Number(o.refund_minor),0);
 const missingValues=approved.filter(o=>o.amount_minor===null).length;
 const cohortIds=new Set(approved.map(o=>o.id));const cohortRefundMinor=cohortRefunds.filter(e=>cohortIds.has(e.order_id)).reduce((n,e)=>n+Number(e.refund_minor),0);
 return {currency,approvedOrders:approved.length,grossMinor:missingValues?null:gross,knownGrossMinor:gross,refundMinor:refunded,netFlowMinor:missingValues?null:gross-refunded,cohortNetMinor:missingValues?null:gross-cohortRefundMinor,cohortRefundMinor,missingValues};});
 const sessions=(await db.query('select site_id,id,utm,started_at from sessions where started_at >= $1 and started_at < $2',[start,end])).rows.filter(match);
 const presence=(await db.query("select site_id,session_id,path,last_seen from presence where last_seen >= now()-interval '45 seconds' and last_seen <= now() order by site_id")).rows.filter(match);
 const sim=await simulatedEvidence(db);
 const ids=new Set(all.map(o=>o.id));
 return {pageViewsDaily:await pageViewsDaily(db,{site,start,end}),fictional:true,cutoff,timezone:'America/Sao_Paulo',from,to,range:{start,end},updatedAt:new Date().toISOString(),site,sites,orders,money,sessions: sessions.length,onlineNow:presence.length,presence,unassociatedOrders:orders.filter(o=>!o.session_id).length,simulatedPurchases:sim.outbox.filter(o=>ids.has(o.order_id)),definitions:{orders:'Primeira aprovação no período; plataforma + transação. Estorno posterior não apaga aprovação.',money:'Bruto aprovado e restituições ocorridas no período; líquido por fluxo. Sem taxas. Moedas separadas.',online:'Agora, sem filtro de período: sessões com presença nos últimos 45 segundos, relógio do servidor.',conversion:'Indisponível nesta preparação: janela de atribuição ainda não aprovada.'}};
}
