import {fixture,signedRequest} from '../../fase2/fixtures/sales.mjs';
import {FIXTURE,adapter} from '../../fase1/local/db.mjs';
import {createHandler} from '../../fase1/supabase/functions/collect/handler.ts';
import {createWebhookHandler} from './handler.mjs';
import {drain} from './store.mjs';
import {randomUUID} from 'node:crypto';
export {signedRequest,FIXTURE};
export const platforms=['hotmart','cakto','kirvano'];
export const refundEvent={hotmart:'PURCHASE_REFUNDED',cakto:'refund',kirvano:'SALE_REFUNDED'};
export const UTM={utm_source:'meta',utm_medium:'paid_social',utm_campaign:'100001',utm_content:'criativo-ficticio',utm_term:'termo-ficticio'};
export function example(platform,{id='FIXTURE-A-'+platform,sid=null,event,owner='a',at='2026-12-07T15:00:00Z',bump=true}={}){
 const p=fixture(platform,{id,sid,event,amount:bump?39.9:29.9,at});
 const d=platform==='hotmart'?p.data:p.data||p;
 if(platform==='hotmart')d.buyer={name:owner==='a'?'Cliente Aurora Fictício':'Cliente Horizonte Fictício'};
 else d.customer={name:owner==='a'?'Cliente Aurora Fictício':'Cliente Horizonte Fictício'};
 const origin=platform==='hotmart'?d.purchase.origin:platform==='cakto'?d:p.utm;
 Object.assign(origin,UTM,{fbclid:'FIXTURE-fbclid-'+owner});
 const entry=platform==='cakto'?p.data:p;
 entry._fixture_items=[{id:'FIXTURE-PRODUCT',is_order_bump:false,amount_minor:2990},...(bump?[{id:'FIXTURE-BUMP',is_order_bump:true,amount_minor:1000}]:[])];
 return p;
}
export async function seed(db){
 if((await db.query('select count(*)::int n from orders')).rows[0].n)return;
 const collector=createHandler(adapter(db),'fictional-phase-a-salt'),wh=createWebhookHandler(db);
 for(const [key,s] of Object.entries(FIXTURE)){
 await db.query('update sites set name=$2 where id=$1',[s.id,key==='a'?'Aurora · fictício':'Horizonte · fictício']);
 for(const [i,platform] of platforms.entries()){
 const sid=randomUUID(),vid=randomUUID(),ts='2026-12-07T15:00:00Z';
 const events=['page_view','cta_click','initiate_checkout'].map(name=>({event_id:randomUUID(),name,ts,url:s.origin+'/oferta',props:{}}));
 const r=await collector(new Request('http://local/collect',{method:'POST',headers:{origin:s.origin,'content-type':'application/json'},body:JSON.stringify({site_key:s.key,vid,sid,consent:true,consent_version:'fixture-a',url:s.origin+'/oferta',utm:UTM,device:'desktop',events})}),'fixture-'+vid);
 if(r.status!==200)throw Error('collect_seed');
 // Collector timestamp window is current; keep the synthetic session date stable for the demo.
 await db.query("update sessions set started_at=$3 where site_id=$1 and id=$2",[s.id,sid,ts]);
 const p=example(platform,{id:'FIXTURE-A-'+key+'-'+platform,sid,owner:key,bump:i!==1});
 const request=signedRequest(platform,p,{site:s.key});
 if((await wh(request.clone())).status!==200||(await wh(request)).status!==200)throw Error('seed_webhook');
 await drain(db);
 if(i===2){const refund=example(platform,{id:'FIXTURE-A-'+key+'-'+platform,sid,owner:key,event:refundEvent[platform],at:'2026-12-07T16:00:00Z'});await wh(signedRequest(platform,refund,{site:s.key}));await drain(db);}
 }
 }
}
