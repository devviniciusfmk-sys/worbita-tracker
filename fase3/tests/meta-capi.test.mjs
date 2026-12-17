import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {purchaseEvent,userData,validateEvent,createMetaSender,initMetaQueue,enqueueMeta,drainMeta} from '../src/meta-capi.mjs';
import {openPhase3} from '../src/model.mjs';
const now=Date.now(),config={pixelId:'123456789',testEventCode:'TESTlocal',now:()=>now,enabled:true,resolveSecret:async()=> 'FAKE_LOCAL_SECRET_ONLY'};
const order={platform:'hotmart',platform_order_id:'FIXTURE-META-1',status:'approved',approved_at:new Date(now).toISOString(),amount_minor:4700,currency:'BRL'};
const event=purchaseEvent(order,{sourceUrl:'https://example.com/oferta',matching:{em:' TEST@EXAMPLE.COM ',ph:'+55 11 99999-0000',external_id:'local-consented-visitor'},consent:true});
await test('normalização, hash e aprovação/consentimento obrigatórios',()=>{
 assert.equal(event.event_id,'purchase_hotmart_FIXTURE-META-1');assert.equal(event.custom_data.value,47);
 assert.deepEqual(userData({em:' TEST@EXAMPLE.COM '}),userData({em:'test@example.com'}));assert.match(event.user_data.ph[0],/^[a-f0-9]{64}$/);
 for(const override of [{status:'pending'},{amount_minor:null},{approved_at:null}])assert.throws(()=>purchaseEvent({...order,...override},{sourceUrl:'https://example.com',matching:{em:'test@example.com'},consent:true}));
 assert.throws(()=>purchaseEvent(order,{}));assert.throws(()=>userData({}));
});
await test('bloqueios antes da rede: simulador, tempo, campos crus, destino, segredo e ativação',async()=>{
 let calls=0;const sender=createMetaSender({...config,fetchImpl:async()=>{calls++;}});
 for(const bad of [{...event,event_id:'fixture_purchase_bad'},{...event,event_time:Math.floor(now/1000)-604801},{...event,event_time:Math.floor(now/1000)+1},{...event,user_data:{em:['raw@example.com']}},{...event,destination:'local-simulator'},{...event,custom_data:{...event.custom_data,email:'raw'}}])await assert.rejects(sender(bad));
 await assert.rejects(createMetaSender({...config,enabled:false})(event));await assert.rejects(createMetaSender({...config,resolveSecret:async()=>''})(event));
 assert.throws(()=>createMetaSender({...config,pixelId:'../x'}));assert.throws(()=>createMetaSender({...config,testEventCode:''}));assert.equal(calls,0);
});
await test('contrato HTTP: destino fixo, token no corpo, test code no envelope, resposta saneada',async()=>{
 let sent;const sender=createMetaSender({...config,fetchImpl:async(url,opts)=>{sent={url,opts};return new Response(JSON.stringify({events_received:1,fbtrace_id:'safe_trace',message:'FAKE_LOCAL_SECRET_ONLY'}),{status:200});}});
 const r=await sender(event);assert.equal(sent.url,'https://graph.facebook.com/v26.0/123456789/events');assert.equal(sent.opts.redirect,'error');assert(!sent.url.includes('SECRET'));
 assert.equal(sent.opts.body.get('access_token'),'FAKE_LOCAL_SECRET_ONLY');assert.equal(sent.opts.body.get('test_event_code'),'TESTlocal');assert.deepEqual(JSON.parse(sent.opts.body.get('data')),[event]);assert.deepEqual(r,{state:'delivered',httpStatus:200,events_received:1,fbtrace_id:'safe_trace'});
});
await test('respostas 4xx, 429, 5xx, transitório, JSON inválido e falha de rede',async()=>{
 for(const [status,body,state] of [[400,{error:{code:100,message:'FAKE_LOCAL_SECRET_ONLY'}},'failed'],[429,{},'retry'],[503,{},'retry'],[400,{error:{is_transient:true}},'retry'],[200,{events_received:0},'failed']]){
 const r=await createMetaSender({...config,fetchImpl:async()=>new Response(JSON.stringify(body),{status})})(event);assert.equal(r.state,state);assert(!JSON.stringify(r).includes('SECRET'));}
 assert.equal((await createMetaSender({...config,fetchImpl:async()=>new Response('bad',{status:200})})(event)).state,'retry');
 assert.deepEqual(await createMetaSender({...config,fetchImpl:async()=>{throw Error('FAKE_LOCAL_SECRET_ONLY')}})(event),{state:'retry',reason:'transport_error'});
});
await test('fila persistente: retry conserva payload, destino e ID; backoff e falha terminal',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'rastreador-meta-'));let db=await openPhase3(dir);await initMetaQueue(db);
 const destination={pixelId:config.pixelId,testEventCode:config.testEventCode,now};
 await enqueueMeta(db,event,destination);await enqueueMeta(db,{...event,event_time:event.event_time-1},destination);
 let calls=0;const sent=[];const sender=async e=>{calls++;sent.push(e);return calls===1?{state:'retry',reason:'transport_error'}:{state:'delivered',events_received:1};};
 // Explicit due time: independent of database startup and parallel test load.
 await db.query('update tracker_private.meta_test_queue set next_attempt_at=$1',[new Date(now).toISOString()]);
 await drainMeta(db,sender,{...destination,now:now+2000});await drainMeta(db,sender,{...destination,now:now+3000});assert.equal(calls,1);
 await db.close();db=await openPhase3(dir);await initMetaQueue(db);await drainMeta(db,sender,{...destination,now:now+63000});await drainMeta(db,sender,{...destination,now:now+999999});
 assert.equal(calls,2);assert.deepEqual(sent,[event,event]);const rows=(await db.query('select * from tracker_private.meta_test_queue')).rows;assert.equal(rows.length,1);assert.equal(rows[0].attempts,2);assert.equal(rows[0].state,'delivered');assert(!JSON.stringify(rows).includes('SECRET'));
 await enqueueMeta(db,{...event,event_id:'purchase_hotmart_FIXTURE-terminal'},destination);await drainMeta(db,async()=>({state:'failed',reason:'meta_rejected'}),{...destination,now:now+1000000});await drainMeta(db,()=>{throw Error('must not retry terminal')},{...destination,now:now+9999999});assert.equal((await db.query("select attempts from tracker_private.meta_test_queue where state='failed'")).rows[0].attempts,1);
 await db.close();
});
