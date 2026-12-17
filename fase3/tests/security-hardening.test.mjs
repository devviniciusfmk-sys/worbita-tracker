import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createHmac} from 'node:crypto';
import {openPhase3} from '../src/model.mjs';
import {approvedTestEvent,runApprovedTest} from '../src/meta-approved-test.mjs';
import {enqueueMeta,initMetaQueue,validateEvent} from '../src/meta-capi.mjs';
import {createScopedWebhookHandler} from '../src/scoped-webhooks.mjs';
import {FIXTURE} from '../../fase1/local/db.mjs';
import {fixture} from '../../fase2/fixtures/sales.mjs';
const now=Date.now(),config={pixelId:'123456789',testEventCode:'TESTlocal',approvedOrderId:'FIXTURE-approved',now:now+60000};
const input={order:{platform:'hotmart',platform_order_id:config.approvedOrderId,status:'approved',approved_at:new Date(now).toISOString(),amount_minor:4700,currency:'BRL'},sourceUrl:'https://example.com/oferta',matching:{em:'test@example.com'},consent:true};
await test('comando restrito: só fixture aprovada e consentida, sem evento arbitrário ou dados reais',()=>{
 assert.equal(approvedTestEvent(input,config).event_name,'Purchase');
 for(const bad of [{...input,consent:false},{...input,event_name:'PageView'},{...input,matching:{em:'person@real.invalid'}},{...input,order:{...input.order,status:'pending'}},{...input,order:{...input.order,platform_order_id:'FIXTURE-other'}}])assert.throws(()=>approvedTestEvent(bad,config));
 for(const custom of [{content_ids:[{email:'raw'}]},{content_type:{raw:'bad'}},{order_id:{raw:'bad'}},{value:1e12}])assert.throws(()=>validateEvent({...approvedTestEvent(input,config),custom_data:{...approvedTestEvent(input,config).custom_data,...custom}},now+1000));
});
await test('somente o ID aprovado sai da fila; repetição não envia de novo e payload é imutável',async()=>{
 const db=await openPhase3(await mkdtemp(join(tmpdir(),'rastreador-scoped-meta-')));
 try{await initMetaQueue(db);const e=approvedTestEvent(input,config);
 await enqueueMeta(db,{...e,event_id:'purchase_hotmart_FIXTURE-unrelated'},config);
 const sent=[],sender=async e=>{sent.push(e);return {state:'delivered',events_received:1}};
 await runApprovedTest(db,sender,input,config);await runApprovedTest(db,sender,input,config);
 assert.equal(sent.length,1);assert.equal(sent[0].event_id,e.event_id);
 assert.equal((await db.query("select state from tracker_private.meta_test_queue where event_id='purchase_hotmart_FIXTURE-unrelated'")).rows[0].state,'pending');
 await assert.rejects(runApprovedTest(db,sender,{...input,order:{...input.order,amount_minor:9900}},config),/immutable/);
 }finally{await db.close()}
});
await test('webhooks: segredo externo por integração, query não troca dono, produto e sessão isolados',async()=>{
 const db=await openPhase3(await mkdtemp(join(tmpdir(),'rastreador-scoped-wh-')));
 try{
 assert.throws(()=>createScopedWebhookHandler(db));
 const secrets={hotmart:'FAKE_SCOPED_hotmart',cakto:'FAKE_SCOPED_cakto',kirvano:'FAKE_SCOPED_kirvano'};
 const wh=createScopedWebhookHandler(db,{resolveIntegration:async(p,id)=>id==='alpha'?{id:'alpha',secret:secrets[p],siteKey:FIXTURE.a.key,owner:FIXTURE.a.owner,account:'FIXTURE-ACCOUNT',products:['FIXTURE-PRODUCT']}:null});
 const send=(p,payload,query='integration=alpha',secret=secrets[p])=>{
  const raw=JSON.stringify(payload),ts=String(Math.floor(Date.now()/1000)),headers={'content-type':'application/json','x-tracker-integration':query.includes('missing')?'missing':'alpha'};
  if(p==='hotmart')headers['x-hotmart-hottok']=secret;else if(p==='kirvano')headers['security-token']=secret;
  else {headers['x-cakto-timestamp']=ts;headers['x-cakto-signature']='v1='+createHmac('sha256',secret).update(ts+'.'+raw).digest('hex')}
  return wh(new Request('http://local/wh-'+p+'?'+query,{method:'POST',headers,body:raw}));
 };
 for(const p of Object.keys(secrets)){
  assert.equal((await send(p,fixture(p,{sid:null}))).status,200);
  assert.equal((await send(p,fixture(p,{sid:null}),'integration=alpha&site='+FIXTURE.b.key)).status,400);
  assert.equal((await send(p,fixture(p),'integration=alpha')).status,403);
  assert.equal((await send(p,fixture(p,{sid:null}),'integration=missing')).status,401);
  assert.equal((await send(p,fixture(p,{sid:null}),'integration=alpha','FAKE_WRONG')).status,401);
  const bad=fixture(p,{sid:null});if(p==='hotmart')bad.data.product.id='OTHER';else if(p==='cakto')bad.data.product.id='OTHER';else bad.products[0].id='OTHER';
  assert.equal((await send(p,bad)).status,403);
 }
 assert.equal((await db.query('select count(*)::int n from tracker_private.sales_inbox')).rows[0].n,3);
 }finally{await db.close()}
});
await test('RLS privada completa e leitura por anon/autenticado negada',async()=>{
 const db=await openPhase3(await mkdtemp(join(tmpdir(),'rastreador-private-rls-')));
 try{await initMetaQueue(db);
 const rows=(await db.query("select relname,relrowsecurity from pg_class where relnamespace='tracker_private'::regnamespace and relkind='r'")).rows;
 assert.equal(rows.length,5);assert(rows.every(r=>r.relrowsecurity));
 for(const role of ['anon','authenticated'])for(const {relname} of rows)await assert.rejects(db.transaction(async tx=>{await tx.exec('set local role '+role);return tx.query('select * from tracker_private.'+relname)}),/permission denied/);
 }finally{await db.close()}
});
