import {readFile} from 'node:fs/promises';
import {initDB} from '../../fase1/local/db.mjs';
export async function openDB(path){
 const db=await initDB(path);
 if(!(await db.query("select to_regclass('public.orders') as t")).rows[0].t)
  await db.exec(await readFile(new URL('../migrations/001_sales.sql',import.meta.url),'utf8'));
 await db.exec('alter table tracker_private.sales_inbox enable row level security');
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
export async function enqueue(db,platform,key,events,siteKey){
 // Durable normalized inbox is committed before HTTP 200. Secrets and buyer data never enter it.
 const r=await db.query('insert into tracker_private.sales_inbox(platform,delivery_key,normalized,site_key) values($1,$2,$3::jsonb,$4) on conflict(platform,delivery_key) do nothing returning id',[platform,key,JSON.stringify(events),siteKey||null]);
 return {accepted:true,duplicate:r.rows.length===0};
}
async function processEvent(tx,event,siteKey){
 const m=await matchSession(tx,event,siteKey);
 await tx.query(`insert into orders(platform,platform_order_id,site_id,session_id,status,amount_minor,currency,product_id,product_name,payment_method,utm,attribution,approved_at)
  values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) on conflict(platform,platform_order_id) do nothing`,
 [event.platform,event.orderId,m.site,m.sid,event.status,event.status==='approved'?event.amountMinor:null,event.currency,event.productId,event.productName,event.paymentMethod,JSON.stringify(m.utm),m.attribution,event.status==='approved'?event.at:null]);
 const o=(await tx.query('select * from orders where platform=$1 and platform_order_id=$2 for update',[event.platform,event.orderId])).rows[0];
 if(o.site_id&&m.site&&o.site_id!==m.site)throw Error('site_conflict');
 if(o.session_id&&m.sid&&o.session_id!==m.sid)throw Error('session_conflict');
 const prior=(await tx.query('select order_id from order_events where platform=$1 and notification_key=$2',[event.platform,event.notification])).rows[0];
 if(prior&&prior.order_id!==o.id)throw Error('notification_conflict');
 if(event.status==='approved'&&o.amount_minor!==null&&Number(o.amount_minor)!==event.amountMinor)throw Error('amount_conflict');
 if(o.currency!==event.currency)throw Error('currency_conflict');
 let review=event.reviewReason;
 if(event.refundMinor!==null&&(o.amount_minor===null||Number(o.refunded_minor)+event.refundMinor>Number(o.amount_minor)))review='refund_exceeds_known_approval';
 const inserted=await tx.query('insert into order_events(order_id,platform,notification_key,event,refund_minor,occurred_at,review_reason) values($1,$2,$3,$4,$5,$6,$7) on conflict(platform,notification_key) do nothing returning id',[o.id,event.platform,event.notification,event.event,event.refundMinor,event.at,review]);
 if(!inserted.rows.length)return;
 const terminal=['refunded','chargeback','canceled'].includes(o.status);
 const status=review==='refund_exceeds_known_approval'?o.status:terminal?o.status:event.status==='pending'&&o.status==='approved'?'approved':event.status;
 const refund=event.refundMinor!==null&&!review?event.refundMinor:0;
 const partial=refund>0&&Number(o.refunded_minor)+refund<Number(o.amount_minor);
 if(!o.site_id&&m.site)await tx.query('update orders set site_id=$2,session_id=$3,utm=$4::jsonb,attribution=$5 where id=$1',[o.id,m.site,m.sid,JSON.stringify(m.utm),m.attribution]);
 else if(!o.session_id&&m.sid)await tx.query('update orders set session_id=$2,utm=$3::jsonb,attribution=$4 where id=$1',[o.id,m.sid,JSON.stringify(m.utm),m.attribution]);
 await tx.query(`update orders set status=$2,amount_minor=case when $3='approved' then coalesce(amount_minor,$4) else amount_minor end,
  approved_at=case when $3='approved' then coalesce(approved_at,$5) else approved_at end,
  refunded_minor=refunded_minor+$6,updated_at=now() where id=$1`,[o.id,partial&&!terminal?'approved':status,event.status,event.amountMinor,event.at,refund]);
 if(m.sid&&event.status==='approved')await tx.query('update sessions set converted=true where site_id=$1 and id=$2',[m.site,m.sid]);
}
export async function drain(db){
 const pending=(await db.query("select id from tracker_private.sales_inbox where status='pending' order by id limit 100")).rows;
 for(const {id} of pending){
  try{await db.transaction(async tx=>{
   const row=(await tx.query('select * from tracker_private.sales_inbox where id=$1 for update',[id])).rows[0];
   if(row.status!=='pending')return;
   if(!row.site_key){await tx.query("update tracker_private.sales_inbox set status='failed',error='unbound_integration_review_required' where id=$1",[id]);return;}
   for(const event of row.normalized)await processEvent(tx,event,row.site_key);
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
