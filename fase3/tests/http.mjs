import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {fixture,signedRequest,SID,VID} from '../../fase2/fixtures/sales.mjs';
import {FIXTURE} from '../../fase1/local/db.mjs';
const port=Number(process.env.TRACKER_PORT||18961);
const base='http://127.0.0.1:'+port,json={'Content-Type':'application/json',Origin:base};
assert.equal((await fetch(base+'/api/dashboard')).status,401);
assert.equal((await fetch(base+'/api/evidence')).status,401);
assert.equal((await fetch(base+'/login',{method:'POST',headers:{...json,Origin:'http://unrelated.invalid'},body:JSON.stringify({user:'fixture',password:'fixture-only'})})).status,403);
assert.equal((await fetch(base+'/login',{method:'POST',headers:json,body:JSON.stringify({user:'fixture',password:'wrong'})})).status,401);
const r=await fetch(base+'/login',{method:'POST',headers:json,body:JSON.stringify({user:'fixture',password:'fixture-only'})});assert.equal(r.status,200);
const cookie=r.headers.get('set-cookie').split(';')[0],auth={Cookie:cookie};assert(r.headers.get('set-cookie').includes('HttpOnly'));assert(r.headers.get('set-cookie').includes('SameSite=Strict'));
const q='/api/dashboard?from=2026-12-06&to=2026-12-06';
if(!process.env.RESTART_CHECK){
 for(const [i,site] of Object.values(FIXTURE).entries()){
  const origin='http://127.0.0.1:'+(port+1+i);
  assert.equal((await fetch(base+'/collect',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify({site_key:site.key,sid:SID,vid:VID,consent:true,consent_version:'fixture-f3-http',url:origin,utm:{utm_source:'fixture-http-'+site.key,utm_campaign:'fixture-f3'},events:[{event_id:crypto.randomUUID(),name:'page_view',ts:new Date().toISOString(),url:origin}]})})).status,200);
 }
 for(const p of ['hotmart','cakto','kirvano']){
  const site=p==='cakto'?FIXTURE.b:FIXTURE.a;
  const bodies=[fixture(p,{id:'FIXTURE-HTTP-'+p})];
  for(const [id,amount] of [['one',3],['two',4]])bodies.push(fixture(p,{id:'FIXTURE-HTTP-'+p,event:p==='hotmart'?'PURCHASE_REFUNDED':p==='cakto'?'refund':'SALE_REFUNDED',partial:{id:'FIXTURE-HTTP-'+p+'-'+id,amount}}));
  for(const body of bodies)for(let i=0;i<2;i++){const req=signedRequest(p,body,{site:site.key});const u=new URL(req.url);assert.equal((await fetch(base+u.pathname+u.search,{method:'POST',headers:req.headers,body:await req.text()})).status,200);}
 }
}
let proof;
for(let i=0;i<50;i++){
 proof=await fetch(base+'/api/evidence',{headers:auth}).then(r=>r.json());if(proof.simulation.receipts.length===3&&proof.sales.orders.every(o=>Number(o.refunded_minor)===700))break;await new Promise(r=>setTimeout(r,100));
}
assert.equal(proof.sales.orders.length,3);assert.equal(proof.simulation.receipts.length,3);assert.equal(proof.simulation.outbox.length,3);for(const o of proof.sales.orders){assert.equal(Number(o.refunded_minor),700);assert.equal(o.session_id,SID);}
const summary=await fetch(base+q,{headers:auth}).then(r=>r.json());assert.equal(summary.orders.length,3);assert.equal(summary.money[0].grossMinor,8970);assert.equal(summary.money[0].refundMinor,2100);assert.equal(summary.money[0].netFlowMinor,6870);
for(const [site,count] of [[FIXTURE.a.id,2],[FIXTURE.b.id,1],['unknown',0]])assert.equal((await fetch(base+q+'&site='+site,{headers:auth}).then(r=>r.json())).orders.length,count);
assert.equal((await fetch(base+'/api/dashboard?from=2026-12-07&to=2026-12-06',{headers:auth})).status,400);
const empty=await fetch(base+'/api/dashboard?from=2030-01-01&to=2030-01-01',{headers:auth}).then(r=>r.json());assert.equal(empty.orders.length,0);
assert.equal((await fetch(base+'/logout',{method:'POST',headers:{...auth,Origin:base}})).status,200);assert.equal((await fetch(base+'/api/dashboard',{headers:auth})).status,401);
await writeFile(new URL('../evidence/'+(process.env.RESTART_CHECK?'restart':'http')+'.json',import.meta.url),JSON.stringify({at:new Date().toISOString(),fictional:true,checks:{anonymousDenied:true,wrongLoginDenied:true,crossOriginDenied:true,logoutRevoked:true,invalidPeriodDenied:true,emptyPeriod:true,siteIsolation:true,restart:!!process.env.RESTART_CHECK},proof,summary},null,2));
console.log('PASS: login, isolamento, 3 vendas/3 Purchase simulados, 6 estornos únicos, reentregas, filtros e logout.');
