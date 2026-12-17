import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openDB,snapshot,asOwner} from '../src/model.mjs';import {createWebhookHandler} from '../src/handler.mjs';import {drain} from '../src/store.mjs';
import {FIXTURE,platforms,example,signedRequest,refundEvent,UTM} from '../src/fixtures.mjs';
import {spendMetrics,parseInsight,insightsRequest,dailyMetrics} from '../src/spend.mjs';
const path=await mkdtemp(join(tmpdir(),'rastreador-fase-a-tests-'));let db=await openDB(path);let wh=createWebhookHandler(db);
for(const platform of platforms){
 const id='FIXTURE-TEST-'+platform;
 await test(platform+': compra, todos os campos e idempotência',async()=>{
 const p=example(platform,{id}),r=signedRequest(platform,p,{site:FIXTURE.a.key});
 assert.equal((await wh(r.clone())).status,200);assert.equal((await wh(r)).status,200);await drain(db);
 const rows=(await db.query('select * from orders where platform_order_id=$1',[id])).rows;assert.equal(rows.length,1);const o=rows[0];
 assert.equal(o.customer_name,'Cliente Aurora Fictício');assert.deepEqual(o.utm,UTM);assert.equal(o.fbclid,'FIXTURE-fbclid-a');assert.equal(o.has_order_bump,true);assert.equal(Number(o.main_amount_minor),2990);assert.equal(Number(o.bump_amount_minor),1000);assert.equal(Number(o.amount_minor),3990);
 assert.equal((await db.query('select * from order_events where order_id=$1',[o.id])).rows.length,1);
 });
 await test(platform+': reembolso total e retry abatem receita uma única vez',async()=>{
 const p=example(platform,{id,event:refundEvent[platform],at:'2026-12-07T17:00:00Z'}),r=signedRequest(platform,p,{site:FIXTURE.a.key});
 await wh(r.clone());await wh(r);await drain(db);
 const o=(await db.query('select * from orders where platform_order_id=$1',[id])).rows[0];assert.equal(o.status,'refunded');assert.equal(Number(o.refunded_minor),3990);
 const total=await snapshot(db,FIXTURE.a.owner);assert.equal(total.money[0].cohortNetMinor,0);assert.equal(total.money[0].netFlowMinor,0);
 // A late repeat approval must not revive the refunded sale.
 await wh(signedRequest(platform,example(platform,{id}),{site:FIXTURE.a.key}));await drain(db);
 assert.equal((await db.query('select status from orders where platform_order_id=$1',[id])).rows[0].status,'refunded');
 });
}
await test('2 contas: RLS isola sites, vendas, notificações e gastos; filtros não atravessam dono',async()=>{
 const p=example('hotmart',{id:'FIXTURE-OWNER-B',owner:'b',bump:false});await wh(signedRequest('hotmart',p,{site:FIXTURE.b.key}));await drain(db);
 await db.query("insert into ad_spend_daily values($1,'2026-12-07','100001','Campanha Fictícia','BRL',1000)",[FIXTURE.b.id]);
 const a=await snapshot(db,FIXTURE.a.owner),b=await snapshot(db,FIXTURE.b.owner);
 assert.deepEqual(a.sites.map(s=>s.id),[FIXTURE.a.id]);assert.deepEqual(b.sites.map(s=>s.id),[FIXTURE.b.id]);assert.equal(a.orders.length,3);assert.equal(b.orders.length,1);assert.equal(b.orders[0].has_order_bump,false);assert.equal(Number(b.orders[0].bump_amount_minor),0);
 await assert.rejects(snapshot(db,FIXTURE.a.owner,{site:FIXTURE.b.id}),/site_forbidden/);
 await asOwner(db,FIXTURE.a.owner,async tx=>{assert.equal((await tx.query('select * from ad_spend_daily')).rows.length,0);assert.equal((await tx.query('select * from order_events')).rows.length,6);});
 await asOwner(db,FIXTURE.b.owner,async tx=>{assert.equal((await tx.query('select * from ad_spend_daily')).rows.length,1);assert.equal((await tx.query('select * from order_events')).rows.length,1);});
 assert.equal(a.spend.label,'aguardando conexão');assert.equal(a.spend.spendMinor,null);assert.equal(a.spend.cpaMinor,null);assert.equal(a.spend.roas,null);assert.deepEqual(a.spend.rows,[]);
 await writeFile(new URL('../evidence/two-accounts.json',import.meta.url),JSON.stringify({fictional:true,a,b},null,2));
});
await test('gastos: centavos, CPA, ROAS, zero denominador e vínculo exato campanha/dia/moeda',()=>{
 assert.deepEqual(spendMetrics(10000,4,30000),{spendMinor:10000,cpaMinor:2500,roas:3});assert.equal(spendMetrics(0,0,0).roas,null);assert.equal(spendMetrics(0,0,0).cpaMinor,null);
 const row=parseInsight({date_start:'2026-12-07',date_stop:'2026-12-07',campaign_id:'100001',campaign_name:'Fictícia',account_currency:'BRL',spend:'10.50'});assert.equal(row.spendMinor,1050);
 const o={currency:'BRL',utm:UTM,amount_minor:3990,refunded_minor:1000,approved_at:'2026-12-07T15:00:00Z'};
 const [m]=dailyMetrics([row],[o,{...o,currency:'USD'},{...o,utm:{utm_campaign:'outra'}}]);assert.equal(m.purchases,1);assert.equal(m.revenueMinor,2990);assert.equal(m.cpaMinor,1050);assert.equal(m.roas,2990/1050);
 const req=insightsRequest({accountId:'123456',from:'2026-12-07',to:'2026-12-07'});assert.equal(req.method,'GET');assert.equal(req.networkEnabled,false);assert.equal(new URL(req.url).searchParams.get('time_increment'),'1');assert(!req.url.includes('access_token'));
});
await test('sem campos inventados: ausência de divisão do pedido fica nula; payload real recusado',async()=>{
 const p=example('cakto',{id:'FIXTURE-MISSING'});delete p.data._fixture_items;delete p.data.customer;
 await wh(signedRequest('cakto',p,{site:FIXTURE.a.key}));await drain(db);
 const o=(await db.query("select * from orders where platform_order_id='FIXTURE-MISSING'")).rows[0];assert.equal(o.main_amount_minor,null);assert.equal(o.has_order_bump,null);assert.equal(o.customer_name,null);
 const real=example('cakto',{id:'REAL-FORBIDDEN'});assert.equal((await wh(signedRequest('cakto',real,{site:FIXTURE.a.key}))).status,400);
});
await test('persistência após reinício conserva campos e venda única',async()=>{
 const before=(await db.query('select platform_order_id,customer_name,fbclid,refunded_minor from orders order by platform_order_id')).rows;await db.close();db=await openDB(path);wh=createWebhookHandler(db);
 await wh(signedRequest('hotmart',example('hotmart',{id:'FIXTURE-TEST-hotmart'}),{site:FIXTURE.a.key}));await drain(db);
 assert.deepEqual((await db.query('select platform_order_id,customer_name,fbclid,refunded_minor from orders order by platform_order_id')).rows,before);
});
await test('regressão segurança: IDs iguais em 2 integrações das 3 plataformas não colidem',async()=>{
 for(const platform of platforms){
 const id='FIXTURE-COLLISION-'+platform;
 for(const owner of ['a','b']){const p=example(platform,{id,owner}),r=signedRequest(platform,p,{site:FIXTURE[owner].key});await wh(r.clone());await wh(r);}
 await drain(db);
 let rows=(await db.query('select * from orders where platform=$1 and platform_order_id=$2 order by integration_id',[platform,id])).rows;
 assert.equal(rows.length,2);assert.deepEqual(rows.map(o=>o.integration_id),[platform+'-a',platform+'-b']);
 for(const owner of ['a','b']){const p=example(platform,{id,owner,event:refundEvent[platform],at:'2026-12-07T18:00:00Z'}),r=signedRequest(platform,p,{site:FIXTURE[owner].key});await wh(r.clone());await wh(r);}
 await drain(db);rows=(await db.query('select * from orders where platform=$1 and platform_order_id=$2',[platform,id])).rows;
 assert(rows.every(o=>o.status==='refunded'&&Number(o.refunded_minor)===3990));
 for(const o of rows)assert.equal((await db.query('select * from order_events where order_id=$1',[o.id])).rows.length,2);
 }
 assert.equal((await db.query("select * from tracker_private.sales_inbox where status='failed'")).rows.length,0);
});
await test('webhooks: sem assinatura, assinatura vencida e produto fora do escopo recusados',async()=>{
 for(const platform of platforms){const p=example(platform,{id:'FIXTURE-UNAUTHORIZED-'+platform});assert.equal((await wh(signedRequest(platform,p,{site:FIXTURE.a.key,auth:false}))).status,401);}
 const p=example('cakto',{id:'FIXTURE-EXPIRED'});assert.equal((await wh(signedRequest('cakto',p,{site:FIXTURE.a.key,timestamp:'1000000000'}))).status,401);
 const q=example('hotmart',{id:'FIXTURE-PRODUCT-WRONG'});q.data.product.id='FIXTURE-OUTSIDE';assert.equal((await wh(signedRequest('hotmart',q,{site:FIXTURE.a.key}))).status,403);
});
await test('gastos: upsert diário sintético e isolamento por dono sem ativar conexão',async()=>{
 const {storeFixtureInsights}=await import('../src/spend.mjs');
 const rows=[{date_start:'2026-12-07',date_stop:'2026-12-07',campaign_id:'100002',campaign_name:'Somente teste',account_currency:'BRL',spend:'15.25'}];
 await storeFixtureInsights(db,FIXTURE.a.id,rows);await storeFixtureInsights(db,FIXTURE.a.id,rows);
 const found=await asOwner(db,FIXTURE.a.owner,tx=>tx.query("select * from ad_spend_daily where campaign_id='100002'"));assert.equal(found.rows.length,1);assert.equal(Number(found.rows[0].spend_minor),1525);
 assert.equal((await asOwner(db,FIXTURE.b.owner,tx=>tx.query("select * from ad_spend_daily where campaign_id='100002'"))).rows.length,0);
 assert.equal((await snapshot(db,FIXTURE.a.owner)).spend.spendMinor,null);
});
await test('fbclid da sessão vinculada tem precedência sobre o checkout',async()=>{
 const sid='88888888-8888-4888-8888-888888888888';
 await db.query("insert into visitors(site_id,id,consent_version) values($1,$2,'fixture')",[FIXTURE.a.id,sid]);
 await db.query("insert into sessions(site_id,id,visitor_id,landing_url,utm) values($1,$2,$2,'http://fictional/', $3::jsonb)",[FIXTURE.a.id,sid,JSON.stringify({...UTM,fbclid:'FIXTURE-session-fbclid'})]);
 const p=example('hotmart',{id:'FIXTURE-SESSION-FBCLID',sid});await wh(signedRequest('hotmart',p,{site:FIXTURE.a.key}));await drain(db);
 assert.equal((await db.query("select fbclid from orders where platform_order_id='FIXTURE-SESSION-FBCLID'")).rows[0].fbclid,'FIXTURE-session-fbclid');
});
await db.close();
