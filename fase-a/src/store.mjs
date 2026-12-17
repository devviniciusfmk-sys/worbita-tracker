import {readFile} from 'node:fs/promises';
import {initDB} from '../../fase1/local/db.mjs';
export async function openDB(path){
 const db=await initDB(path);
 if(!(await db.query("select to_regclass('public.orders') as t")).rows[0].t)
  await db.exec(await readFile(new URL('../../fase2/migrations/001_sales.sql',import.meta.url),'utf8'));
 await db.exec('alter table tracker_private.sales_inbox enable row level security');
 await db.exec(`alter table orders add column if not exists customer_name text;
 alter table orders add column if not exists fbclid text;
 alter table orders add column if not exists has_order_bump boolean;
 alter table orders add column if not exists main_amount_minor bigint;
 alter table orders add column if not exists bump_amount_minor bigint;
 create table if not exists public.ad_spend_daily(site_id uuid not null references sites(id),date date not null,campaign_id text not null,campaign_name text not null,currency text not null,spend_minor bigint not null check(spend_minor>=0),primary key(site_id,date,campaign_id,currency));
 alter table ad_spend_daily enable row level security;
 drop policy if exists owner_read on ad_spend_daily;
 create policy owner_read on ad_spend_daily for select to authenticated using (exists(select 1 from sites s where s.id=site_id and s.owner_id=auth.uid()));
 grant select on ad_spend_daily to authenticated;`);
 await db.transaction(async tx=>{
 await tx.exec(`alter table orders add column if not exists integration_id text;
 alter table order_events add column if not exists integration_id text;
 alter table tracker_private.sales_inbox add column if not exists integration_id text;
 update orders set integration_id=platform||case site_id when '11111111-1111-4111-8111-111111111111'::uuid then '-a' when '22222222-2222-4222-8222-222222222222'::uuid then '-b' end where integration_id is null;
 update order_events e set integration_id=o.integration_id from orders o where e.order_id=o.id and e.integration_id is null;
 update tracker_private.sales_inbox set integration_id=case site_key when 'local_site_alpha_2026' then platform||'-a' when 'local_site_beta_2026' then platform||'-b' else 'unbound' end where integration_id is null;
 alter table orders alter column integration_id set not null;
 alter table order_events alter column integration_id set not null;
 alter table tracker_private.sales_inbox alter column integration_id set not null;
 alter table orders drop constraint if exists orders_platform_platform_order_id_key;
 alter table order_events drop constraint if exists order_events_platform_notification_key_key;
 create unique index if not exists orders_integration_order_key on orders(integration_id,platform,platform_order_id);
 create unique index if not exists events_integration_notification_key on order_events(integration_id,platform,notification_key);`);
 });
 return db;
}
async function matchSession(tx,event,key){
 let site=null;
 if(key){site=(await tx.query('select id from sites where site_key=$1',[key])).rows[0]?.id;if(!site)throw Error('site_key');}
 if(!event.sid)return {site:site||null,sid:null,utm:event.utm,attribution:'checkout_declared'};
 const rows=(await tx.query('select site_id,id,utm from sessions where id=$1 and ($2::uuid is null or site_id=$2)',[event.sid,site])).rows;
 if(!key)return {site:null,sid:null,utm:event.utm,attribution:rows.length>1?'ambiguous_sid':'unmatched_sid'};
 if(rows.length!==1)return {site:site||null,sid:null,utm:event.utm,attribution:rows.length>1?'ambiguous_sid':'unmatched_sid'};
 return {site:rows[0].site_id,sid:rows[0].id,utm:rows[0].utm,attribution:'session_id'};
}
export async function enqueue(db,platform,key,events,siteKey,integrationId){
 // Fixture-only normalized inbox; customer name is synthetic. No secrets are stored.
 const r=await db.query('insert into tracker_private.sales_inbox(platform,delivery_key,normalized,site_key,integration_id) values($1,$2,$3::jsonb,$4,$5) on conflict(platform,delivery_key) do nothing returning id',[platform,key,JSON.stringify(events),siteKey||null,integrationId]);
 return {accepted:true,duplicate:r.rows.length===0,deliveryKey:key};
}
export async function processEvent(tx,event,siteKey,integrationId){
 const m=await matchSession(tx,event,siteKey);
 await tx.query(`insert into orders(platform,platform_order_id,site_id,session_id,status,amount_minor,currency,product_id,product_name,payment_method,utm,attribution,approved_at,integration_id)
  values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14) on conflict(integration_id,platform,platform_order_id) do nothing`,
 [event.platform,event.orderId,m.site,m.sid,event.status,event.status==='approved'?event.amountMinor:null,event.currency,event.productId,event.productName,event.paymentMethod,JSON.stringify({...event.utm,...m.utm}),m.attribution,event.status==='approved'?event.at:null,integrationId]);
 const o=(await tx.query('select * from orders where platform=$1 and platform_order_id=$2 and integration_id=$3 for update',[event.platform,event.orderId,integrationId])).rows[0];
 if(o.site_id&&m.site&&o.site_id!==m.site)throw Error('site_conflict');
 if(o.session_id&&m.sid&&o.session_id!==m.sid)throw Error('session_conflict');
 const prior=(await tx.query('select order_id from order_events where platform=$1 and notification_key=$2 and integration_id=$3',[event.platform,event.notification,integrationId])).rows[0];
 if(prior&&prior.order_id!==o.id)throw Error('notification_conflict');
 if(prior)return;
 if(event.fullRefund){if(o.amount_minor===null)event.reviewReason='approval_missing_review_required';else {event.refundMinor=Math.max(0,Number(o.amount_minor)-Number(o.refunded_minor));event.reviewReason=null;}}
 if(event.status==='approved'&&o.amount_minor!==null&&Number(o.amount_minor)!==event.amountMinor)throw Error('amount_conflict');
 if(o.currency!==event.currency)throw Error('currency_conflict');
 let review=event.reviewReason;
 if(event.refundMinor!==null&&(o.amount_minor===null||Number(o.refunded_minor)+event.refundMinor>Number(o.amount_minor)))review='refund_exceeds_known_approval';
 const inserted=await tx.query('insert into order_events(order_id,platform,notification_key,event,refund_minor,occurred_at,review_reason,integration_id) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict(integration_id,platform,notification_key) do nothing returning id',[o.id,event.platform,event.notification,event.event,event.refundMinor,event.at,review,integrationId]);
 if(!inserted.rows.length)return;
 const terminal=['refunded','chargeback','canceled'].includes(o.status);
 const status=review==='refund_exceeds_known_approval'?o.status:terminal?o.status:event.status==='pending'&&o.status==='approved'?'approved':event.status;
 const refund=event.refundMinor!==null&&!review?event.refundMinor:0;
 const partial=refund>0&&Number(o.refunded_minor)+refund<Number(o.amount_minor);
 if(!o.site_id&&m.site)await tx.query('update orders set site_id=$2,session_id=$3,utm=$4::jsonb,attribution=$5 where id=$1',[o.id,m.site,m.sid,JSON.stringify({...event.utm,...m.utm}),m.attribution]);
 else if(!o.session_id&&m.sid)await tx.query('update orders set session_id=$2,utm=$3::jsonb,attribution=$4 where id=$1',[o.id,m.sid,JSON.stringify({...event.utm,...m.utm}),m.attribution]);
 await tx.query(`update orders set status=$2,amount_minor=case when $3='approved' then coalesce(amount_minor,$4) else amount_minor end,
  approved_at=case when $3='approved' then coalesce(approved_at,$5) else approved_at end,
  refunded_minor=refunded_minor+$6,updated_at=now() where id=$1`,[o.id,partial&&!terminal?'approved':status,event.status,event.amountMinor,event.at,refund]);
 if(event.status==='approved')await tx.query(`update orders set customer_name=coalesce(customer_name,$2),fbclid=coalesce(fbclid,$3),has_order_bump=coalesce(has_order_bump,$4),main_amount_minor=coalesce(main_amount_minor,$5),bump_amount_minor=coalesce(bump_amount_minor,$6) where id=$1`,[o.id,event.customerName,m.utm.fbclid||event.fbclid,event.hasOrderBump,event.mainAmountMinor,event.bumpAmountMinor]);
 if(m.sid&&event.status==='approved')await tx.query('update sessions set converted=true where site_id=$1 and id=$2',[m.site,m.sid]);
}
export async function drain(db){
 const pending=(await db.query("select id from tracker_private.sales_inbox where status='pending' order by id limit 100")).rows;
 for(const {id} of pending){
  try{await db.transaction(async tx=>{
   const row=(await tx.query('select * from tracker_private.sales_inbox where id=$1 for update',[id])).rows[0];
   if(row.status!=='pending')return;
   if(!row.site_key){await tx.query("update tracker_private.sales_inbox set status='failed',error='unbound_integration_review_required' where id=$1",[id]);return;}
   for(const event of row.normalized)await processEvent(tx,event,row.site_key,row.integration_id);
   await tx.query("update tracker_private.sales_inbox set status='processed',error=null where id=$1",[id]);
  });}catch{
   await db.query("update tracker_private.sales_inbox set status='failed',error='processing_failed_review_required' where id=$1",[id]);
  }
 }
}
export async function salesEvidence(db){return {
 at:new Date().toISOString(),fictional:true,
 orders:(await db.query('select platform,platform_order_id,site_id,session_id,status,amount_minor,refunded_minor,currency,utm,attribution,approved_at from orders order by platform,platform_order_id')).rows,
 notifications:(await db.query('select platform,event,notification_key,refund_minor,review_reason from order_events order by id')).rows,
 inbox:(await db.query('select platform,status,count(*)::int total from tracker_private.sales_inbox group by 1,2 order by 1,2')).rows
};}
