import {createHmac} from 'node:crypto';
import {fixtureIntegration} from '../src/integrations.mjs';
import {FIXTURE} from '../../fase1/local/db.mjs';
import {MOCK_AUTH} from '../src/normalize.mjs';
export const SID='33333333-3333-4333-8333-333333333333';
export const VID='44444444-4444-4444-8444-444444444444';
export function fixture(platform,{id='FIXTURE-'+platform,sid=SID,event,amount=29.9,at='2026-12-06T20:00:00Z',partial}={}){
 const p=platform==='hotmart'?{version:'2.0.0',id:id+'-'+(event||'approved'),event:event||'PURCHASE_APPROVED',creation_date:at,data:{product:{id:'FIXTURE-PRODUCT',name:'Produto sintético'},purchase:{transaction:id,approved_date:at,full_price:{value:amount,currency_value:'BRL'},payment:{type:'PIX'},origin:{sck:sid,utm_source:'checkout-fictional'}}}}:
 platform==='cakto'?{event:event||'purchase_approved',data:{id,amount,currency:'BRL',product:{id:'FIXTURE-PRODUCT',name:'Produto sintético'},paymentMethod:'pix',sck:sid,paidAt:at,refundedAt:at,createdAt:at,utm_source:'checkout-fictional'}}:
 {event:event||'SALE_APPROVED',sale_id:id,type:'ONE_TIME',currency:'BRL',fiscal:{total_value:amount},products:[{id:'FIXTURE-PRODUCT',name:'Produto sintético',is_order_bump:false}],payment_method:'PIX',utm:{src:sid,utm_source:'checkout-fictional'},created_at:at,payment:{finished_at:at}};
 if(partial)(platform==='cakto'?p.data:p)._fixture_partial_refund=partial;
 p._fixture_account='FIXTURE-ACCOUNT';return p;
}
export function signedRequest(platform,payload,{site,auth=true,timestamp=String(Math.floor(Date.now()/1000))}={}){
 const raw=JSON.stringify(payload),headers={'content-type':'application/json'};
 const name=Object.entries(FIXTURE).find(([,s])=>s.key===site)?.[0];
 const integration=fixtureIntegration(platform,name?platform+'-'+name:null),secret=integration.secret;
 if(name)headers['x-tracker-integration']=integration.id;
 if(auth){if(platform==='hotmart')headers['x-hotmart-hottok']=secret;
 else if(platform==='kirvano')headers['security-token']=secret;
 else {headers['x-cakto-timestamp']=timestamp;headers['x-cakto-signature']='v1='+createHmac('sha256',secret).update(timestamp+'.'+raw).digest('hex');}}
 return new Request('http://127.0.0.1:18761/wh-'+platform+(site?'?site='+site:''),{method:'POST',headers,body:raw});
}
