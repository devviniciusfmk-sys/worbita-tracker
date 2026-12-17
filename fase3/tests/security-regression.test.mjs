import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPhase3} from '../src/model.mjs';
import {approvedTestEvent,runApprovedTest} from '../src/meta-approved-test.mjs';
import {enqueueMeta,initMetaQueue,validateEvent} from '../src/meta-capi.mjs';
import {FIXTURE} from '../../fase1/local/db.mjs';
import {createWebhookHandler} from '../../fase2/src/handler.mjs';
import {fixture,signedRequest} from '../../fase2/fixtures/sales.mjs';
import {drain} from '../../fase2/src/store.mjs';
const now=Date.now();
const config={pixelId:'123456789',testEventCode:'TESTlocal',approvedOrderId:'FIXTURE-APPROVED',now};
const input={order:{platform:'hotmart',platform_order_id:'FIXTURE-APPROVED',status:'approved',approved_at:new Date(now).toISOString(),amount_minor:2990,currency:'BRL'},sourceUrl:'https://example.com/fixture',matching:{em:'test@example.com'},consent:true};
await test('comando reservado: somente envelope da compra aprovada e consentida; nenhum evento cru',()=>{
 const event=approvedTestEvent(input,config);assert.equal(event.event_name,'Purchase');
 for(const bad of [event,[input],{...input,consent:false},{...input,consent:'yes'},{...input,order:{...input.order,status:'pending'}},{...input,order:{...input.order,platform_order_id:'FIXTURE-OTHER'}},{...input,matching:{em:'person@customer.com'}}])assert.throws(()=>approvedTestEvent(bad,config));
 for(const event_name of ['PageView','InitiateCheckout'])assert.throws(()=>validateEvent({...event,event_name}));
 for(const custom_data of [{value:'29.9',currency:'BRL'}, {value:1,currency:'BRL',content_ids:[{}]}, {value:1,currency:'BRL',content_type:[]},{value:1,currency:'BRL',order_id:'x'.repeat(161)}])assert.throws(()=>validateEvent({...event,custom_data}));
});
await test('fila do comando: outra compra pendente não sai; retry conserva ID e payload após reinício',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'tracker-security-meta-'));let db=await openPhase3(dir);await initMetaQueue(db);
 const other=approvedTestEvent({...input,order:{...input.order,platform_order_id:'FIXTURE-OTHER'}},{...config,approvedOrderId:'FIXTURE-OTHER'});
 await enqueueMeta(db,other,config);const calls=[];
 const sender=async e=>{calls.push(e);return calls.length===1?{state:'retry'}:{state:'delivered',events_received:1};};
 const runAt=Date.now()+10000;
 await runApprovedTest(db,sender,input,{...config,now:runAt});await db.close();db=await openPhase3(dir);
 await runApprovedTest(db,sender,input,{...config,now:runAt+61000});
 assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
 assert.equal((await db.query('select state from tracker_private.meta_test_queue where event_id=$1',[other.event_id])).rows[0].state,'pending');
 await assert.rejects(runApprovedTest(db,sender,{...input,order:{...input.order,amount_minor:3000}},config),/immutable/);
 await db.close();
});
await test('webhook: credencial A não escolhe site B; trocar identidade sem segredo correspondente falha',async()=>{
 const db=await openPhase3(await mkdtemp(join(tmpdir(),'tracker-security-webhook-'))),handler=createWebhookHandler(db);
 for(const platform of ['hotmart','cakto','kirvano']){
 const req=signedRequest(platform,fixture(platform,{sid:null}),{site:FIXTURE.a.key});
 const cross=new URL(req.url);cross.searchParams.set('site',FIXTURE.b.key);
 assert.equal((await handler(new Request(cross,{method:'POST',headers:req.headers,body:await req.text()}))).status,400);
 const fake=signedRequest(platform,fixture(platform,{sid:null}),{site:FIXTURE.a.key});fake.headers.set('x-tracker-integration',platform+'-b');assert.equal((await handler(fake)).status,401);
 }
 assert.equal((await db.query('select count(*)::int n from tracker_private.sales_inbox')).rows[0].n,0);await db.close();
});
await test('webhook: produto, conta e sessão fora do cadastro são recusados; sem vínculo fica fora do painel',async()=>{
 const db=await openPhase3(await mkdtemp(join(tmpdir(),'tracker-security-scope-'))),handler=createWebhookHandler(db);
 for(const platform of ['hotmart','cakto','kirvano']){
 let p=fixture(platform,{sid:null});p._fixture_account='FIXTURE-OTHER';assert.equal((await handler(signedRequest(platform,p,{site:FIXTURE.a.key}))).status,403);
 p=fixture(platform,{sid:null});(platform==='hotmart'?p.data.product:platform==='cakto'?p.data.product:p.products[0]).id='FIXTURE-OTHER';assert.equal((await handler(signedRequest(platform,p,{site:FIXTURE.a.key}))).status,403);
 assert.equal((await handler(signedRequest(platform,fixture(platform),{site:FIXTURE.a.key}))).status,403);
 assert.equal((await handler(signedRequest(platform,fixture(platform,{sid:null}),{site:FIXTURE.a.key}))).status,200);
 assert.equal((await handler(signedRequest(platform,fixture(platform,{id:'FIXTURE-UNBOUND-'+platform,sid:null})))).status,200);
 }
 await drain(db);const rows=(await db.query("select site_id from orders where platform_order_id like 'FIXTURE-UNBOUND-%'")).rows;assert.equal(rows.length,0);assert.equal((await db.query("select count(*)::int n from tracker_private.sales_inbox where error='unbound_integration_review_required'")).rows[0].n,3);
 assert.equal((await db.query('select count(*)::int n from orders where site_id=$1',[FIXTURE.a.id])).rows[0].n,3);
 const closed=createWebhookHandler(db,{resolveIntegration:async()=>null});assert.equal((await closed(signedRequest('hotmart',fixture('hotmart')))).status,401);await db.close();
});
await test('RLS privada: cinco tabelas protegidas e dez leituras recusadas para anon/autenticado',async()=>{
 const db=await openPhase3(await mkdtemp(join(tmpdir(),'tracker-security-rls-')));await initMetaQueue(db);
 const tables=['rate_limits','sales_inbox','purchase_outbox','simulated_receipts','meta_test_queue'];
 for(const name of tables){const r=(await db.query("select relrowsecurity from pg_class where oid=$1::regclass",['tracker_private.'+name])).rows[0];assert.equal(r.relrowsecurity,true);
 for(const role of ['anon','authenticated'])await assert.rejects(db.transaction(async tx=>{await tx.exec('set local role '+role);return tx.query('select * from tracker_private.'+name);}),/permission denied/);}
 await db.close();
});
