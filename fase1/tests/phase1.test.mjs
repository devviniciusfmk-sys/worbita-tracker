import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {initDB,adapter,FIXTURE,ROOT,evidence} from '../local/db.mjs';
import {createHandler} from '../supabase/functions/collect/handler.ts';
const a=FIXTURE.a,b=FIXTURE.b;
function body(site=a,vid=randomUUID(),sid=randomUUID(),name='page_view'){
 return {site_key:site.key,consent:true,consent_version:'fixture-v1',vid,sid,url:site.origin+'/oferta?utm_source=fictional&email=private#secret',referrer:'https://example.test/private?q=secret',utm:{utm_source:'fictional',email:'private'},events:[{event_id:randomUUID(),name,ts:new Date().toISOString(),url:site.origin+'/oferta?email=private&utm_source=fictional',props:{title:'Fixture',password:'never',email:'never'}}]};
}
function request(payload,origin=a.origin,method='POST',url='http://local/collect'){
 return new Request(url,{method,headers:{origin,'Content-Type':'application/json'},...(method==='POST'?{body:JSON.stringify(payload)}:{})});
}
const results=[];
await test('Fase 1: SQL real em PostgreSQL WASM, handler compartilhado e persistência',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'rastreador-fase1-'));
 let db=await initDB(dir);let handler=createHandler(adapter(db),'fictional-local-test-salt-2026');
 let ip=0;const send=(p,origin=a.origin,client='test-'+(++ip))=>handler(request(p,origin),client);
 const v=randomUUID(),s=randomUUID(),p=body(a,v,s);
 await t.test('migrações aplicam e RLS ativa nas seis tabelas',async()=>{
  const proof=await evidence(db);assert.equal(proof.rls.length,6);assert(proof.rls.every(x=>x.relrowsecurity));
 });
 await t.test('A e B persistem o mesmo sid/vid com site_id separado; retry é idempotente',async()=>{
  assert.equal((await send(p)).status,200);assert.equal((await send(p)).status,200);
  assert.equal((await send(body(b,v,s),b.origin)).status,200);
  assert.equal((await db.query('select count(*)::int n from sessions')).rows[0].n,2);
  assert.equal((await db.query('select count(*)::int n from events')).rows[0].n,2);
  assert.equal((await evidence(db)).isolation.mismatches,0);
 });
 await t.test('Origin errado, ausente ou chave inexistente recusados antes de gravar',async()=>{
  assert.equal((await send(p,b.origin)).status,403);
  assert.equal((await handler(new Request('http://local/collect',{method:'POST',body:JSON.stringify(p)}),'ip')).status,403);
  assert.equal((await send({...p,site_key:'not_a_real_site_000'})).status,403);
  const config=await handler(request(null,a.origin,'GET','http://local/collect/config?site='+a.key),'ip');
  assert.equal(config.status,200);assert.deepEqual(Object.keys(await config.json()).sort(),['checkout_domains','cta_selectors']);
 });
 await t.test('CORS preflight exato e beacon text/plain',async()=>{
  let r=await handler(new Request('http://local/collect',{method:'OPTIONS',headers:{Origin:a.origin,'access-control-request-method':'POST'}}),'ip');
  assert.equal(r.status,200);assert.equal(r.headers.get('Access-Control-Allow-Origin'),a.origin);
  r=await handler(new Request('http://local/collect',{method:'OPTIONS',headers:{Origin:'https://evil.test','access-control-request-method':'POST'}}),'ip');assert.equal(r.status,403);
  r=await handler(new Request('http://local/collect',{method:'POST',headers:{origin:a.origin,'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify(body())}),'beacon');assert.equal(r.status,200);
 });
 await t.test('sem consentimento apenas contador agregado, sem visitantes/sessões/props',async()=>{
  const before=(await db.query('select count(*)::int n from sessions')).rows[0].n;
  assert.equal((await send({...body(),consent:false})).status,200);
  assert.equal((await db.query('select count(*)::int n from sessions')).rows[0].n,before);
  const rows=(await db.query('select * from anonymous_daily')).rows;assert.equal(rows.length,1);assert.equal(rows[0].total,1);
  assert(!JSON.stringify(rows).includes('vid'));
  const anonymousScroll={site_key:a.key,consent:false,events:[{name:'scroll',event_id:randomUUID(),ts:new Date().toISOString()}]};
  assert.equal((await send(anonymousScroll)).status,200);
  assert.equal((await db.query('select count(*)::int n from sessions')).rows[0].n,before);
  assert.equal((await db.query("select total from anonymous_daily where site_id=$1 and name='scroll'",[a.id])).rows[0].total,1);
 });
 await t.test('URLs, referrer e propriedades filtrados; scroll e heartbeat atualizam estado',async()=>{
  const row=(await db.query('select url,props from events where event_id=$1',[p.events[0].event_id])).rows[0];
  assert(!row.url.includes('email'));assert(!('email' in row.props));assert(!('password' in row.props));
  const session=(await db.query('select referrer,utm from sessions where site_id=$1 and id=$2',[a.id,s])).rows[0];assert.equal(session.referrer,'https://example.test');assert(!session.utm.email);
  const scroll=body(a,v,s,'scroll');scroll.events[0].props={percent:75};assert.equal((await send(scroll)).status,200);
  const before=(await db.query('select count(*)::int n from events')).rows[0].n;
  assert.equal((await send(body(a,v,s,'heartbeat'))).status,200);
  assert.equal((await db.query('select count(*)::int n from events')).rows[0].n,before);
  assert.equal((await db.query('select max_scroll from sessions where site_id=$1 and id=$2',[a.id,s])).rows[0].max_scroll,75);
 });
 await t.test('validação do lote inteiro; proteção contra sessão com visitante divergente',async()=>{
  const bad=body();bad.events.push({...bad.events[0],name:'Purchase',event_id:randomUUID()});assert.equal((await send(bad)).status,400);
  const before=(await db.query('select count(*)::int n from visitors')).rows[0].n;
  assert.equal((await send(body(a,randomUUID(),s))).status,503);
  assert.equal((await db.query('select count(*)::int n from visitors')).rows[0].n,before);
  const dupe=body();dupe.events.push(dupe.events[0]);assert.equal((await send(dupe)).status,400);
  assert.equal((await send({...body(),consent_version:''})).status,400);
  const ts=body();ts.events[0].ts='invalid';assert.equal((await send(ts)).status,400);
  assert.equal((await handler(new Request('http://local/collect',{method:'POST',headers:{origin:a.origin,'Content-Type':'application/json'},body:'x'.repeat(32769)}),'big')).status,413);
 });
 await t.test('20 requisições por minuto/IP e 300 eventos por sessão, incluindo concorrência',async()=>{
  // PostgreSQL now() is constant within a transaction: avoid crossing a minute bucket mid-test.
  await db.transaction(async tx=>{
   const limitedHandler=createHandler(adapter(tx),'fictional-local-test-salt-2026');
   for(let i=0;i<20;i++)assert.equal((await limitedHandler(request({...body(),consent:false}),'limited')).status,200);
   assert.equal((await limitedHandler(request({...body(),consent:false}),'limited')).status,429);
  });
  const cap=body();for(let batch=0;batch<30;batch++){
   const payload={...cap,events:Array.from({length:10},()=>({...cap.events[0],event_id:randomUUID()}))};
   assert.equal((await send(payload)).status,200);
  }
  assert.equal((await send({...cap,events:[{...cap.events[0],event_id:randomUUID()}]})).status,429);
  const concur=body();let accepted=0;
  const responses=await Promise.all(Array.from({length:31},()=>send({...concur,events:Array.from({length:10},()=>({...concur.events[0],event_id:randomUUID()}))}))); for(const response of responses)if(response.status===200)accepted+=10;
  assert.equal(accepted,300);
 });
 await t.test('anon não lê/escreve nem chama RPC; autenticado só lê seu site e não grava',async()=>{
  async function asRole(role,owner,sql){return db.transaction(async tx=>{await tx.exec('set local role '+role);if(owner)await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[owner]);return await tx.query(sql);});}
  await assert.rejects(asRole('anon',null,'select * from events'),/permission denied/);
  await assert.rejects(asRole('anon',null,"select tracker_config('local_site_alpha_2026','http://127.0.0.1:18762')"),/permission denied/);
  await assert.rejects(asRole('authenticated',a.owner,"select tracker_collect('x','x','x','{}')"),/permission denied/);
  for(const table of ['sites','visitors','sessions','events','presence','anonymous_daily']){
   const rows=(await asRole('authenticated',a.owner,'select * from '+table)).rows;
   assert(rows.length>0);assert(rows.every(r=>(r.site_id||r.id)===a.id));
  }
  assert.equal((await asRole('authenticated',randomUUID(),'select * from events')).rows.length,0);
  await assert.rejects(asRole('authenticated',a.owner,"delete from events"),/permission denied/);
  assert.equal((await asRole('service_role',null,"select tracker_origin('http://127.0.0.1:18762') as allowed")).rows[0].allowed,true);
 });
 await t.test('SQL persiste após fechar e reabrir banco em disco',async()=>{
  const before=(await db.query('select count(*)::int n from events')).rows[0].n;await db.close();db=await initDB(dir);
  assert.equal((await db.query('select count(*)::int n from events')).rows[0].n,before);
 });
 await t.test('script final <8 KB e sem carregamento do Pixel ou segredo',async()=>{
  const js=await readFile(new URL('public/t.js',ROOT),'utf8');assert(Buffer.byteLength(js)<8192);
  assert(!/fbq\(|connect\.facebook|service_role|access_token/.test(js));new Function(js);
 });
 await mkdir(new URL('evidence/',ROOT),{recursive:true});
 await writeFile(new URL('evidence/sql-persistence.json',ROOT),JSON.stringify({...await evidence(db),testDatabase:dir},null,2)+'\n');
 await db.close();
});
