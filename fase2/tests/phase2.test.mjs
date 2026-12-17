import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDB,drain,salesEvidence} from '../src/store.mjs';
import {createWebhookHandler} from '../src/handler.mjs';
import {FIXTURE,adapter} from '../../fase1/local/db.mjs';
import {createHandler} from '../../fase1/supabase/functions/collect/handler.ts';
import {fixture,signedRequest,SID,VID} from '../fixtures/sales.mjs';
const a=FIXTURE.a,b=FIXTURE.b;
await test('Fase 2 fictícia: três webhooks, SQL, isolamento e reenvio',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'rastreador-fase2-'));
 let db=await openDB(dir),wh=createWebhookHandler(db);
 const order=async id=>(await db.query('select * from orders where platform_order_id=$1',[id])).rows[0];
 const send=async(platform,p=fixture(platform),opts={})=>wh(signedRequest(platform,p,opts));
 const collect=createHandler(adapter(db),'fictional-local-test-salt-2026');
 for(const site of [a,b]){
  const payload={site_key:site.key,vid:VID,sid:SID,consent:true,consent_version:'fixture-v1',url:site.origin+'/?utm_source=fixture-'+site.key,utm:{utm_source:'fixture-'+site.key,utm_campaign:'fase2'},events:[{event_id:crypto.randomUUID(),name:'page_view',ts:new Date().toISOString(),url:site.origin+'/'}]};
  assert.equal((await collect(new Request('http://local/collect',{method:'POST',headers:{origin:site.origin,'content-type':'application/json'},body:JSON.stringify(payload)}),'fixture-'+site.key)).status,200);
 }
 await t.test('autenticação ausente/assinatura vencida/corpo adulterado recusados',async()=>{
  for(const p of ['hotmart','cakto','kirvano'])assert.equal((await send(p,fixture(p),{auth:false})).status,401);
  assert.equal((await send('cakto',fixture('cakto'),{timestamp:'1000000000'})).status,401);
  const req=signedRequest('cakto',fixture('cakto'));assert.equal((await wh(new Request(req.url,{method:'POST',headers:req.headers,body:'{}'}))).status,401);
 });
 await t.test('três compras persistidas antes de 200, processadas e ligadas à sessão/site/UTM',async()=>{
  for(const p of ['hotmart','cakto','kirvano']){
   const r=await send(p,fixture(p),{site:p==='cakto'?b.key:a.key});assert.equal(r.status,200);assert.equal((await r.json()).duplicate,false);
  }
  assert.equal((await db.query('select count(*)::int n from orders')).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int n from tracker_private.sales_inbox')).rows[0].n,3);
  await drain(db);
  for(const p of ['hotmart','cakto','kirvano']){const o=await order('FIXTURE-'+p);assert.equal(o.session_id,SID);assert.equal(o.site_id,p==='cakto'?b.id:a.id);assert.equal(Number(o.amount_minor),2990);assert.equal(o.utm.utm_campaign,'fase2');assert.equal(o.attribution,'session_id');}
 });
 await t.test('reenvio e concorrência não duplicam pedidos/notificações',async()=>{
  const rs=await Promise.all(Array.from({length:6},()=>send('hotmart',fixture('hotmart'),{site:a.key})));
  assert(rs.every(r=>r.status===200));await drain(db);
  assert.equal((await db.query('select count(*)::int n from orders')).rows[0].n,3);
  assert.equal((await db.query('select count(*)::int n from order_events')).rows[0].n,3);
 });
 await t.test('sid ambíguo e site errado ficam sem atribuição; nunca cruzam sites',async()=>{
  await send('hotmart',fixture('hotmart',{id:'FIXTURE-ambiguous'}));
  await send('kirvano',fixture('kirvano',{id:'FIXTURE-wrong-site'}),{site:'does-not-exist'}).then(r=>assert.equal(r.status,400));await drain(db);
  assert.equal(await order('FIXTURE-ambiguous'),undefined);assert.equal((await db.query("select count(*)::int n from tracker_private.sales_inbox where error='unbound_integration_review_required'")).rows[0].n,1);
 });
 await t.test('sem sid mantém origem declarada sem fabricar sessão',async()=>{
  await send('cakto',fixture('cakto',{id:'FIXTURE-no-sid',sid:null}),{site:a.key});await drain(db);
  const o=await order('FIXTURE-no-sid');assert.equal(o.session_id,null);assert.equal(o.utm.utm_source,'checkout-fictional');
 });
 await t.test('estornos parciais distintos preservados; retry soma só uma vez nos três adaptadores',async()=>{
  for(const [p,event] of [['hotmart','PURCHASE_REFUNDED'],['cakto','refund'],['kirvano','SALE_REFUNDED']]){
   for(const [id,amount] of [['FIXTURE-refund-1',3],['FIXTURE-refund-2',4]]){
    const f=fixture(p,{event,partial:{id:p+'-'+id,amount}});
    (p==='cakto'?f.data:f)._fixture_partial_refund.id='FIXTURE-'+p+'-'+id;
    await send(p,f,{site:p==='cakto'?b.key:a.key});await send(p,f,{site:p==='cakto'?b.key:a.key});
   }
  }
  await drain(db);for(const p of ['hotmart','cakto','kirvano']){const o=await order('FIXTURE-'+p);assert.equal(Number(o.refunded_minor),700);assert.equal(o.status,'approved');}
 });
 await t.test('estorno excessivo e estorno sem identidade confiável vão para revisão',async()=>{
  await send('hotmart',fixture('hotmart',{event:'PURCHASE_REFUNDED',partial:{id:'FIXTURE-too-large',amount:999}}),{site:a.key});
  await send('kirvano',fixture('kirvano',{id:'FIXTURE-unverified-refund',event:'SALE_REFUNDED'}),{site:a.key});await drain(db);
  assert.equal(Number((await order('FIXTURE-hotmart')).refunded_minor),700);
  const reasons=(await db.query('select review_reason from order_events where review_reason is not null')).rows.map(r=>r.review_reason);
  assert(reasons.includes('refund_exceeds_known_approval'));assert(reasons.includes('refund_amount_or_identity_unverified'));
 });
 await t.test('reembolso antes da aprovação preserva estado terminal e grava valor depois',async()=>{
  await send('hotmart',fixture('hotmart',{id:'FIXTURE-out-of-order',event:'PURCHASE_REFUNDED'}),{site:a.key});await drain(db);
  await send('hotmart',fixture('hotmart',{id:'FIXTURE-out-of-order'}),{site:a.key});await drain(db);
  const o=await order('FIXTURE-out-of-order');assert.equal(o.status,'refunded');assert.equal(Number(o.amount_minor),2990);
 });
 await t.test('estado pendente posterior não rebaixa compra; aprovação completa só uma compra',async()=>{
  await send('hotmart',fixture('hotmart',{event:'PURCHASE_BILLET_PRINTED'}),{site:a.key});
  await send('hotmart',fixture('hotmart',{event:'PURCHASE_COMPLETE'}),{site:a.key});await drain(db);
  assert.equal((await order('FIXTURE-hotmart')).status,'approved');
 });
 await t.test('colisão de notificação entre pedidos e mudança de site falham sem corromper',async()=>{
  const f=fixture('hotmart',{id:'FIXTURE-collision'});f.id='FIXTURE-hotmart-approved';await send('hotmart',f,{site:a.key});await drain(db);
  assert.equal(await order('FIXTURE-collision'),undefined);
  const other=fixture('hotmart',{event:'PURCHASE_COMPLETE'});other.id='FIXTURE-cross-site';await send('hotmart',other,{site:b.key});await drain(db);
  assert.equal((await order('FIXTURE-hotmart')).site_id,a.id);
  assert.equal((await db.query("select count(*)::int n from tracker_private.sales_inbox where status='failed' and error='processing_failed_review_required'")).rows[0].n,2);
 });
 await t.test('moedas conflitantes, identificador real e valor inválido recusados',async()=>{
  for(const [k,v] of [['transaction','REAL-ORDER'],['full_price',{value:-1,currency_value:'BRL'}],['full_price',{value:1.001,currency_value:'BRL'}]]){const f=fixture('hotmart');f.data.purchase[k]=v;assert.equal((await send('hotmart',f)).status,400);}
  const f=fixture('hotmart',{event:'PURCHASE_COMPLETE'});f.id='FIXTURE-other-currency';f.data.purchase.full_price.currency_value='USD';await send('hotmart',f,{site:a.key});await drain(db);
  assert.equal((await order('FIXTURE-hotmart')).currency,'BRL');
 });
 await t.test('limites HTTP, JSON inválido e evento desconhecido',async()=>{
  let r=await wh(new Request('http://local/wh-hotmart',{method:'POST',headers:{'content-type':'application/json','x-hotmart-hottok':'fictional-hotmart-test-only'},body:'x'.repeat(65537)}));assert.equal(r.status,413);
  r=await wh(new Request('http://local/wh-hotmart',{method:'POST',headers:{'content-type':'application/json','x-hotmart-hottok':'fictional-hotmart-test-only'},body:'{'}));assert.equal(r.status,400);
  assert.equal((await send('hotmart',fixture('hotmart',{event:'UNKNOWN'}))).status,200);
 });
 await t.test('RLS: cada proprietário só lê suas vendas e notificações; anon sem acesso',async()=>{
  const role=async(owner,sql)=>db.transaction(async tx=>{await tx.exec('set local role authenticated');await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[owner]);return tx.query(sql);});
  for(const site of [a,b]){const rows=(await role(site.owner,'select * from orders')).rows;assert(rows.length>0);assert(rows.every(o=>o.site_id===site.id));const ev=(await role(site.owner,'select e.*,o.site_id from order_events e join orders o on o.id=e.order_id')).rows;assert(ev.length>0);assert(ev.every(e=>e.site_id===site.id));}
  await assert.rejects(db.transaction(async tx=>{await tx.exec('set local role anon');return tx.query('select * from orders');}),/permission denied/);
  await assert.rejects(role(a.owner,'delete from orders'),/permission denied/);
  await assert.rejects(role(a.owner,'select * from tracker_private.sales_inbox'),/permission denied/);
 });
 await t.test('persistência após reinício, inbox pendente retomada e evidência sem PII',async()=>{
  await send('cakto',fixture('cakto',{id:'FIXTURE-restart'}),{site:b.key});await db.close();db=await openDB(dir);wh=createWebhookHandler(db);await drain(db);
  assert.equal((await order('FIXTURE-restart')).status,'approved');
  const proof=await salesEvidence(db);assert(!/email|phone|cpf|hottok|signature|fictional-hotmart-test-only/.test(JSON.stringify(proof)));
  const out=process.env.PHASE2_EVIDENCE||new URL('../evidence/sales.json',import.meta.url).pathname;await mkdir(join(out,'..'),{recursive:true});await writeFile(out,JSON.stringify({...proof,database:dir},null,2)+'\n');
 });
 await db.close();
});
