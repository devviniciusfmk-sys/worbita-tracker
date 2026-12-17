import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
export const MOCK_AUTH=Object.freeze({hotmart:'fictional-hotmart-test-only',cakto:'fictional-cakto-test-only',kirvano:'fictional-kirvano-test-only'});
export const hash=x=>createHash('sha256').update(x).digest('hex');
const same=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
export function authorized(platform,headers,raw,now=Date.now(),secret){
 if(!secret)return false;
 if(platform==='hotmart')return same(headers.get('x-hotmart-hottok'),secret);
 if(platform==='kirvano')return same(headers.get('security-token'),secret);
 if(platform!=='cakto')return false;
 const ts=headers.get('x-cakto-timestamp')||'';
 if(!/^\d{10}$/.test(ts)||Math.abs(now/1000-Number(ts))>300)return false;
 const expected='v1='+createHmac('sha256',secret).update(ts+'.').update(raw).digest('hex');
 return (headers.get('x-cakto-signature')||'').split(',').some(x=>same(x.trim(),expected));
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function sessionId(value){
 if(typeof value!=='string')return null;
 if(uuid.test(value))return value.toLowerCase();
 const m=value.match(/(?:^|\|)sid_([0-9a-f-]{36})(?=$|\|)/i);
 return m&&uuid.test(m[1])?m[1].toLowerCase():null;
}
function money(value){
 if(value===null||value===undefined)return null;
 if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>1e9)throw Error('amount');
 const minor=Math.round(value*100);if(Math.abs(value*100-minor)>1e-5)throw Error('amount_precision');return minor;
}
function date(value,brasil=false){
 if(brasil&&typeof value==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))value=value.replace(' ','T')+'-03:00';
 if(value===null||value===undefined||value==='')throw Error('date');
 if(typeof value==='string'&&!/(Z|[+-]\d{2}:\d{2})$/.test(value))throw Error('timezone');
 const d=new Date(value);if(!Number.isFinite(d.getTime()))throw Error('date');return d.toISOString();
}
const text=x=>typeof x==='string'?x.slice(0,200):x==null?null:String(x).slice(0,200);
function utm(data){return Object.fromEntries(['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].filter(k=>typeof data?.[k]==='string').map(k=>[k,data[k].slice(0,200)]));}
const maps={
 hotmart:{PURCHASE_APPROVED:'approved',PURCHASE_COMPLETE:'approved',PURCHASE_REFUNDED:'refunded',PURCHASE_CHARGEBACK:'chargeback',PURCHASE_CANCELED:'canceled',PURCHASE_PROTEST:'chargeback',PURCHASE_BILLET_PRINTED:'pending',PURCHASE_DELAYED:'pending',PURCHASE_EXPIRED:'pending'},
 cakto:{purchase_approved:'approved',refund:'refunded',chargeback:'chargeback',purchase_refused:'pending',pix_gerado:'pending',boleto_gerado:'pending'},
 kirvano:{SALE_APPROVED:'approved',SUBSCRIPTION_RENEWED:'approved',SALE_REFUNDED:'refunded',SALE_CHARGEBACK:'chargeback',SALE_MED:'chargeback',SALE_REFUSED:'pending',PIX_GENERATED:'pending',BANK_SLIP_GENERATED:'pending'}
};
export function normalize(platform,payload){
 if(!payload||typeof payload!=='object'||!maps[platform])throw Error('envelope');
 const status=maps[platform][payload.event];if(!status)return [];
 const entries=platform==='cakto'?(Array.isArray(payload.data)?payload.data:[payload.data]):[payload];
 if(!entries.length||entries.length>20)throw Error('batch');
 return entries.map(entry=>{
  let orderId,amount,currency,product,payment,sid,at,notification,origin;
  if(platform==='hotmart'){
   const d=entry.data,p=d?.purchase;if(entry.version!=='2.0.0'||!p)throw Error('hotmart_version');
   orderId=p.transaction;amount=p.full_price?.value??p.price?.value;currency=p.full_price?.currency_value??p.price?.currency_value;
   product=d.product;payment=p.payment?.type;sid=sessionId(p.origin?.sck);origin=p.origin;
   at=date(status==='approved'?(p.approved_date??entry.creation_date):entry.creation_date);
   notification=text(entry.id);if(!notification)throw Error('notification_id');
  }else if(platform==='cakto'){
   if(!entry||typeof entry!=='object')throw Error('cakto_data');
   orderId=entry.id;amount=entry.amount;currency=entry.currency;product=entry.product;payment=entry.paymentMethod;
   sid=sessionId(entry.sck);origin=entry;
   at=date(status==='approved'?entry.paidAt:status==='refunded'?entry.refundedAt:status==='chargeback'?entry.chargedbackAt:entry.createdAt);
   notification=hash(JSON.stringify([orderId,payload.event,at]));
  }else{
   const charge=entry.plan?.charge_number;
   if(entry.type==='RECURRING'&&(!Number.isInteger(charge)||charge<1))throw Error('charge_number');
   orderId=entry.sale_id+(charge?'#'+charge:'');amount=entry.fiscal?.total_value;currency=entry.currency;
   product=entry.products?.find(x=>!x.is_order_bump);payment=entry.payment_method;sid=sessionId(entry.utm?.src);origin=entry.utm;
   at=date(status==='approved'?(entry.payment?.finished_at??entry.created_at):entry.created_at,true);
   notification=hash(JSON.stringify([orderId,payload.event]));
  }
  // This executable is exclusively a fixture harness; real transaction identifiers are refused.
  if(typeof orderId!=='string'||!orderId.startsWith('FIXTURE-')||orderId.length>160)throw Error('fictional_orders_only');
  if(!/^[A-Z]{3}$/.test(currency||''))throw Error('currency');
  if(status==='approved'&&money(amount)===null)throw Error('approval_amount');
  let refundMinor=null,reviewReason=null;
  const terminal=['refunded','chargeback','canceled'].includes(status);
  // Explicit synthetic extension. No claim that these fields exist in platform webhooks.
  if(entry._fixture_partial_refund){
   const f=entry._fixture_partial_refund;
   if(status!=='refunded'||typeof f.id!=='string'||!f.id.startsWith('FIXTURE-'))throw Error('fixture_refund');
   refundMinor=money(f.amount);if(!refundMinor)throw Error('fixture_refund_amount');
   notification='fixture-partial:'+f.id;
  }else if(terminal)reviewReason='refund_amount_or_identity_unverified';
  return {platform,orderId,status,event:payload.event,amountMinor:money(amount),currency,
   productId:text(product?.id),productName:text(product?.name),paymentMethod:text(payment),
   sid,utm:utm(origin),at,notification,refundMinor,reviewReason};
 });
}
