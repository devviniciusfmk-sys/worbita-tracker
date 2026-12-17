import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openPhase3,snapshot,interval,queuePurchases,deliver,simulatedEvidence,purchaseId} from '../src/model.mjs';
import {FIXTURE} from '../../fase1/local/db.mjs';import {seed} from '../fixtures/seed.mjs';
import {fixture,signedRequest} from '../../fase2/fixtures/sales.mjs';import {createWebhookHandler} from '../../fase2/src/handler.mjs';import {drain} from '../../fase2/src/store.mjs';
const dir=await mkdtemp(join(tmpdir(),'rastreador-fase3-'));let db=await openPhase3(dir);await seed(db);
const day={from:'2026-12-06',to:'2026-12-06'};const money=(s,c='BRL')=>s.money.find(m=>m.currency===c);
await test('BI 1: aprovação repetida não duplica e desconhecido entra somente em Todos/desconhecido',async()=>{
 const wh=createWebhookHandler(db),p=fixture('hotmart',{id:'FIXTURE-brl-100',sid:null,amount:100,at:'2026-12-06T15:00:00Z'});
 await wh(signedRequest('hotmart',p,{site:FIXTURE.a.key}));await wh(signedRequest('hotmart',p,{site:FIXTURE.a.key}));await drain(db);
 const s=await snapshot(db,day);assert.equal(money(s).approvedOrders,2);assert.equal(money(s).grossMinor,15000);
 assert.equal((await snapshot(db,{...day,site:'unknown'})).orders.length,1);assert.equal((await snapshot(db,{...day,site:FIXTURE.a.id})).orders.length,1);
});
await test('BI 2: dois estornos distintos, retry único e fluxo negativo sem aprovação no mesmo recorte',async()=>{
 const prior=(await db.query("select id from orders where platform_order_id='FIXTURE-prior-100'")).rows[0].id;
 await db.query("insert into order_events(order_id,platform,notification_key,event,refund_minor,occurred_at) values($1,'hotmart','partial-30','refund',3000,'2026-12-06T12:30:00-03:00') on conflict(platform,notification_key) do nothing",[prior]);
 const s=await snapshot(db,day);assert.equal(money(s).refundMinor,5000);assert.equal(money(s).netFlowMinor,10000);
 const next=await snapshot(db,{from:'2026-12-05',to:'2026-12-05'});assert.equal(money(next).grossMinor,10000);
 const all=await snapshot(db,{from:'2026-12-05',to:'2026-12-06'});assert.equal(money(all).cohortNetMinor,20000);
 // Separate currency/site cohort with only a prior approval and today's refund.
 await db.query("update orders set site_id=$1 where platform_order_id='FIXTURE-prior-100'",[FIXTURE.b.id]);
 const b=await snapshot(db,{...day,site:FIXTURE.b.id});assert.equal(money(b).approvedOrders,0);assert.equal(money(b).netFlowMinor,-5000);
});
await test('BI 3: moedas separadas; bump já no total não somado de novo',async()=>{const s=await snapshot(db,day);assert.equal(money(s).grossMinor,15000);assert.equal(money(s,'USD').grossMinor,2000);assert.equal(s.money.length,2)});
await test('BI 4: virada de Brasília, datas inválidas e offset histórico fora do escopo',async()=>{
 assert.deepEqual(interval('2026-12-06','2026-12-06'),['2026-12-06T03:00:00.000Z','2026-12-07T03:00:00.000Z']);
 for(const [a,b] of [['2026-02-30','2026-03-01'],['2026-12-07','2026-12-06'],['2018-12-01','2018-12-02']])assert.throws(()=>interval(a,b));
 for(const [id,at] of [['before','2026-12-06T02:59:59Z'],['after','2026-12-06T03:00:00Z'],['end','2026-12-07T03:00:00Z']])await db.query("insert into orders(platform,platform_order_id,status,amount_minor,currency,attribution,approved_at) values('cakto',$1,'approved',100,'BRL','checkout_declared',$2)",['FIXTURE-'+id,at]);
 const ids=(await snapshot(db,day)).orders.map(o=>o.platform_order_id);assert(!ids.includes('FIXTURE-before'));assert(ids.includes('FIXTURE-after'));assert(!ids.includes('FIXTURE-end'));
});
await test('BI 5: valor ausente mantém bruto/líquido incompletos e período vazio explícito',async()=>{
 await db.query("insert into orders(platform,platform_order_id,status,currency,attribution,approved_at) values('kirvano','FIXTURE-missing','approved','EUR','checkout_declared','2026-12-06T15:00:00Z')");
 const m=money(await snapshot(db,day),'EUR');assert.equal(m.missingValues,1);assert.equal(m.grossMinor,null);assert.equal(m.netFlowMinor,null);
 assert.deepEqual((await snapshot(db,{from:'2026-11-01',to:'2026-11-01'})).money,[]);
});
await test('BI 6: presença distinta, fora de 45s e heartbeat futuro excluídos; sessões não viram visitas',async()=>{
 const heartbeats = ['-10 seconds', '-46 seconds', '60 seconds'];
 for (const [index, heartbeat] of heartbeats.entries()) {
  const id = '55555555-5555-4555-8555-' + String(index + 1).padStart(12, '0');
  await db.query('insert into visitors(site_id,id,consent_version) values($1,$2,$3)', [FIXTURE.a.id, id, 'fixture']);
  await db.query('insert into sessions(site_id,id,visitor_id,landing_url,started_at) values($1,$2,$2,$3,$4)',
   [FIXTURE.a.id, id, 'http://fictional/', day.from + 'T15:00:00Z']);
  await db.query("insert into presence(site_id,session_id,path,last_seen) values($1,$2,'/',now()+($3::text)::interval)",
   [FIXTURE.a.id, id, heartbeat]);
 }
 const s=await snapshot(db,day);assert.equal(s.onlineNow,1);assert.equal(s.sessions,3);
});
await test('BI 7: conversão indisponível, origem desconhecida preservada e site inválido recusado',async()=>{const s=await snapshot(db,day);assert.match(s.definitions.conversion,/Indisponível/);assert.equal(s.orders.find(o=>o.platform_order_id==='FIXTURE-unknown-50').utm.utm_source,undefined);await assert.rejects(snapshot(db,{...day,site:'wrong'}),/invalid_site/)});
await test('BI 8: outbox estável, retry sem novo evento e persistência após reinício',async()=>{
 await queuePurchases(db);await deliver(db);const before=await simulatedEvidence(db);await deliver(db,{retryAll:true});const twice=await simulatedEvidence(db);
 assert.equal(twice.receipts.length,before.receipts.length);assert(twice.receipts.every(r=>r.deliveries===2));assert(twice.outbox.every(r=>r.attempts===2));
 const stable=twice.outbox.map(r=>r.event_id);assert.equal(stable[0].startsWith('fixture_purchase_'),true);assert.notEqual(purchaseId('hotmart','FIXTURE-a'),purchaseId('cakto','FIXTURE-a'));
 await db.close();db=await openPhase3(dir);await queuePurchases(db);await deliver(db,{retryAll:true});const restarted=await simulatedEvidence(db);assert.deepEqual(restarted.outbox.map(r=>r.event_id),stable);assert(restarted.receipts.every(r=>r.deliveries===3));assert.equal(restarted.metaVerified,false);
 await mkdir(new URL('../evidence/',import.meta.url),{recursive:true});await writeFile(new URL('../evidence/simulation.json',import.meta.url),JSON.stringify(restarted,null,2)+'\n');await writeFile(new URL('../evidence/dashboard.json',import.meta.url),JSON.stringify(await snapshot(db,day),null,2)+'\n');
});
await db.close();
