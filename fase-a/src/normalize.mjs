import {normalize as base} from '../../fase2/src/normalize.mjs';
export {authorized,hash,MOCK_AUTH} from '../../fase2/src/normalize.mjs';
export function normalize(platform,payload){
 const normalized=base(platform,payload),entries=platform==='cakto'?(Array.isArray(payload.data)?payload.data:[payload.data]):[payload];
 return normalized.map((e,i)=>{
 const p=entries[i],d=platform==='hotmart'?p.data:p;
 const buyer=platform==='hotmart'?d.buyer:platform==='cakto'?d.customer:p.customer;
 // Explicit fixture-only item contract; real item layouts must be homologated in Phase B.
 const items=p._fixture_items;
 let main=null,bump=null,has=null;
 if(items){
  if(!Array.isArray(items)||!items.length)throw Error('items');
  for(const x of items)if(typeof x.is_order_bump!=='boolean'||!Number.isSafeInteger(x.amount_minor)||x.amount_minor<0)throw Error('items');
  main=items.filter(x=>!x.is_order_bump).reduce((n,x)=>n+x.amount_minor,0);
  bump=items.filter(x=>x.is_order_bump).reduce((n,x)=>n+x.amount_minor,0);has=items.some(x=>x.is_order_bump);
  if(main+bump!==e.amountMinor)throw Error('items_total');
 }
 const origin=platform==='hotmart'?d.purchase.origin:platform==='cakto'?p:p.utm;
 return {...e,customerName:typeof buyer?.name==='string'?buyer.name.trim().slice(0,200):null,
 fbclid:typeof origin?.fbclid==='string'?origin.fbclid.slice(0,500):null,
 hasOrderBump:has,mainAmountMinor:main,bumpAmountMinor:bump,
 fullRefund:['refunded','chargeback'].includes(e.status)&&!p._fixture_partial_refund,
 reviewReason:['refunded','chargeback'].includes(e.status)&&!p._fixture_partial_refund?null:e.reviewReason};
 });
}
