import assert from 'node:assert/strict';
import {writeFile,mkdir} from 'node:fs/promises';
import {fixture,signedRequest,SID,VID} from '../fixtures/sales.mjs';
import {FIXTURE} from '../../fase1/local/db.mjs';
const base=process.env.TRACKER_URL||'http://127.0.0.1:18861';
const port=Number(new URL(base).port);
FIXTURE.a.origin='http://127.0.0.1:'+(port+1);FIXTURE.b.origin='http://127.0.0.1:'+(port+2);
for(const site of Object.values(FIXTURE)){
 const r=await fetch(base+'/collect',{method:'POST',headers:{origin:site.origin,'content-type':'application/json'},body:JSON.stringify({site_key:site.key,vid:VID,sid:SID,consent:true,consent_version:'fixture-http',url:site.origin+'/',utm:{utm_source:'fictional-http-'+site.key,utm_campaign:'fixture-http'},events:[{event_id:crypto.randomUUID(),name:'page_view',ts:new Date().toISOString(),url:site.origin+'/'}]})});assert.equal(r.status,200);
}
const sends=[];
for(const platform of ['hotmart','cakto','kirvano']){
 const site=platform==='cakto'?FIXTURE.b:FIXTURE.a;
 const payload=fixture(platform,{id:'FIXTURE-HTTP-'+platform});
 for(let i=0;i<2;i++){
  const req=signedRequest(platform,payload,{site:site.key});const r=await fetch(base+new URL(req.url).pathname+new URL(req.url).search,{method:'POST',headers:req.headers,body:await req.text()});assert.equal(r.status,200);sends.push({platform,status:r.status,...await r.json()});
 }
 for(const [id,amount] of [['one',3],['two',4]])for(let i=0;i<2;i++){
  const p=fixture(platform,{id:'FIXTURE-HTTP-'+platform,event:platform==='hotmart'?'PURCHASE_REFUNDED':platform==='cakto'?'refund':'SALE_REFUNDED',partial:{id:'FIXTURE-HTTP-'+platform+'-'+id,amount}});
  const req=signedRequest(platform,p,{site:site.key});const r=await fetch(base+new URL(req.url).pathname+new URL(req.url).search,{method:'POST',headers:req.headers,body:await req.text()});assert.equal(r.status,200);
 }
}
let proof;
for(let i=0;i<40;i++){
 proof=await fetch(base+'/__evidence').then(r=>{assert.equal(r.status,200);return r.json();});
 if(proof.sales.orders.filter(o=>o.platform_order_id.startsWith('FIXTURE-HTTP-')&&Number(o.refunded_minor)===700).length===3)break;
 await new Promise(r=>setTimeout(r,100));
}
const orders=proof.sales.orders.filter(o=>o.platform_order_id.startsWith('FIXTURE-HTTP-'));
assert.equal(orders.length,3);
for(const o of orders){assert.equal(o.session_id,SID);assert.equal(o.site_id,o.platform==='cakto'?FIXTURE.b.id:FIXTURE.a.id);assert.equal(o.utm.utm_campaign,'fixture-http');assert.equal(Number(o.amount_minor),2990);assert.equal(Number(o.refunded_minor),700);assert.equal(o.status,'approved');}
assert.equal(proof.isolation.mismatches,0);
assert.equal(proof.sales.notifications.filter(e=>e.notification_key.startsWith('fixture-partial:FIXTURE-HTTP-')).length,6);
const out=process.env.HTTP_EVIDENCE||new URL('../evidence/http.json',import.meta.url).pathname;await mkdir(new URL('./', 'file://'+out),{recursive:true});await writeFile(out,JSON.stringify({verifiedAt:new Date().toISOString(),fictional:true,sends,orders,proof},null,2)+'\n');
console.log('HTTP PASS: 3 compras, 3 reenvios, 6 estornos parciais e 6 reenvios; 3 pedidos e 6 estornos únicos; duas LPs sem cruzamento.');
