import {createHash} from 'node:crypto';
import {authorized,normalize} from '../fase-a/src/normalize.mjs';
import {authorizedPulsefy,normalizePulsefy} from './pulsefy.mjs';
import {processEvent} from '../fase-a/src/store.mjs';
import {approvedTestEvent} from '../fase3/src/meta-approved-test.mjs';
import {createMetaSender} from '../fase3/src/meta-capi.mjs';

export function purchaseEventId(owner, checkoutId, orderId) {
  return 'purchase_' + createHash('sha256').update(JSON.stringify([owner,checkoutId,orderId])).digest('hex');
}

// This harness accepts only the existing fixture order contract.
export async function acceptWebhook(db, checkoutId, headers, raw, {owner,readSecret,now = Date.now}){
  const checkout = (await db.query('select * from worbita_b.checkouts where owner_id=$1 and id=$2',[owner,checkoutId])).rows[0];
  if (!checkout) return {status:401,error:'webhook_nao_autenticado'};
  const integrationId = 'worbita-b:'+owner+':'+checkout.id;
  let secret;
  try { secret = await readSecret(checkout.secret_file); }
  catch { return {status:503,error:'credencial_indisponivel'}; }
  const pulsefy = checkout.platform==='pulsefy';
  const authenticated = pulsefy ? authorizedPulsefy(headers,secret) :
    authorized(checkout.platform,headers,raw,now(),secret);
  if (!authenticated) return {status:401,error:'webhook_nao_autenticado'};
  let events;
  try {
    const notice = JSON.parse(raw);
    events = pulsefy ? normalizePulsefy(notice) : normalize(checkout.platform,notice);
  }
  catch { return {status:400,error:'aviso_ficticio_invalido'}; }
  try {
    const ids = await db.transaction(async tx => {
      const purchases = [];
      for (const event of events) {
        const product = (await tx.query(`select p.*, s.site_key, s.domain, x.test_event_code
          from worbita_b.products p join sites s on s.id=p.site_id and s.owner_id=p.owner_id
          join worbita_b.pixels x on x.id=p.pixel_id and x.owner_id=p.owner_id
          where p.owner_id=$1 and p.checkout_id=$2 and p.platform_product_id=$3`,[owner,checkout.id,event.productId])).rows[0];
        if (!product) throw Error('produto_fora_da_conta');
        if (event.sid && !(await tx.query('select 1 from sessions where id=$1 and site_id=$2',[event.sid,product.site_id])).rows.length) {
          throw Error('sessao_fora_da_lp');
        }
        await processEvent(tx,event,product.site_key,integrationId);
        const order = (await tx.query(`select * from orders where integration_id=$1 and platform=$2 and platform_order_id=$3`,
          [integrationId,checkout.platform,event.orderId])).rows[0];
        if (order.product_id !== event.productId) throw Error('pedido_de_outro_produto');
        if (pulsefy && event.status==='approved' && order.status==='refunded') {
          const refund = await tx.query(`update order_events set refund_minor=$2,review_reason=null
            where order_id=$1 and event='reembolso' and review_reason='approval_missing_review_required'
            returning id`,[order.id,order.amount_minor]);
          if (refund.rows.length) {
            await tx.query('update orders set refunded_minor=amount_minor where id=$1',[order.id]);
          }
        }
        if (event.status !== 'approved' || order.status !== 'approved') continue;
        const eventId = purchaseEventId(owner,checkout.id,event.orderId);
        const prior = (await tx.query('select event_id from worbita_b.purchases where owner_id=$1 and order_id=$2',[owner,order.id])).rows[0];
        if (!prior) {
          const payload = approvedTestEvent({
            order:{platform:order.platform,platform_order_id:order.platform_order_id,status:order.status,
              approved_at:order.approved_at,amount_minor:order.amount_minor,currency:order.currency},
            sourceUrl: product.domain.startsWith('https://') ? product.domain : 'https://'+product.domain, matching:{em:'test@example.com'},consent:true
          },{approvedOrderId:event.orderId,now:now()});
          payload.event_id = eventId;
          await tx.query(`insert into worbita_b.purchases(order_id,owner_id,product_id,pixel_id,test_event_code,event_id,payload,next_attempt_at)
            values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
            [order.id,owner,product.id,product.pixel_id,product.test_event_code,eventId,JSON.stringify(payload),new Date(now()).toISOString()]);
        }
        purchases.push(eventId);
      }
      return purchases;
    });
    return {status:200,ids};
  } catch (error) {
    if (['produto_fora_da_conta','sessao_fora_da_lp','pedido_de_outro_produto'].includes(error.message)) {
      return {status:422,error:error.message};
    }
    return {status:503,error:'processamento_indisponivel'};
  }
}

export async function deliverPurchases(db, {owner,readSecret,fetchImpl,version,now = Date.now}){
  if (typeof fetchImpl !== 'function') throw Error('transport_required');
  const date = new Date(now()).toISOString();
  const queued = (await db.query(`select event_id from worbita_b.purchases
    where owner_id=$1 and state in ('pending','retry') and next_attempt_at <= $2 order by event_id limit 100`,[owner,date])).rows;
  for (const {event_id} of queued) {
    await db.transaction(async tx => {
      const row = (await tx.query(`select q.*, b.token_file from worbita_b.purchases q
        join worbita_b.pixels p on p.owner_id=q.owner_id and p.id=q.pixel_id
        join worbita_b.bms b on b.owner_id=p.owner_id and b.id=p.bm_id
        where q.event_id=$1 and q.state in ('pending','retry') and q.next_attempt_at <= $2 and q.owner_id=$3 for update of q`,[event_id,date,owner])).rows[0];
      if (!row) return;
      let state;
      try {
        const sender = createMetaSender({pixelId:row.pixel_id,testEventCode:row.test_event_code,
          version,resolveSecret:()=>readSecret(row.token_file),enabled:true,fetchImpl,now});
        state = (await sender(row.payload)).state;
      } catch {
        state = 'retry';
      }
      const attempts = row.attempts + 1;
      const delay = [1,5,15,60][Math.min(row.attempts,3)] * 60_000;
      await tx.query(`update worbita_b.purchases set state=$2,attempts=$3,next_attempt_at=$4 where owner_id=$5 and event_id=$1`,
        [event_id,state === 'retry' && attempts >= 6 ? 'failed' : state,attempts,new Date(now()+delay).toISOString(),owner]);
    });
  }
}

export async function receipts(db, owner) {
  return (await db.query(`select q.product_id,q.pixel_id,x.bm_id,o.platform,o.platform_order_id,
    q.event_id,q.state,q.attempts from worbita_b.purchases q join worbita_b.pixels x on x.owner_id=q.owner_id and x.id=q.pixel_id
    join orders o on o.id=q.order_id where q.owner_id=$1 order by q.product_id`,[owner])).rows;
}
