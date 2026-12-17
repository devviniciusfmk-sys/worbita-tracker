import {FIXTURE} from '../../fase1/local/db.mjs';
export async function seed(db){
 if((await db.query('select count(*)::int n from orders')).rows[0].n)return;
 const order=async(id,site,value,currency='BRL',at='2026-12-06T12:00:00-03:00')=>(await db.query(`insert into orders(platform,platform_order_id,site_id,status,amount_minor,currency,attribution,approved_at) values('hotmart',$1,$2,'approved',$3,$4,'checkout_declared',$5) returning id`,['FIXTURE-'+id,site,value,currency,at])).rows[0].id;
 await order('brl-100',FIXTURE.a.id,10000);await order('unknown-50',null,5000);
 await order('usd-20',FIXTURE.b.id,2000,'USD');
 const old=await order('prior-100',FIXTURE.a.id,10000,'BRL','2026-12-05T12:00:00-03:00');
 for(const [id,value] of [['partial-30',3000],['partial-20',2000]])await db.query(`insert into order_events(order_id,platform,notification_key,event,refund_minor,occurred_at) values($1,'hotmart',$2,'refund',$3,'2026-12-06T12:30:00-03:00') on conflict(platform,notification_key) do nothing`,[old,id,value]);
 await db.query('update orders set refunded_minor=5000 where id=$1',[old]);
}
