import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openRegistry,register,getRegistry,readSecretAt} from '../registry.mjs';
import {acceptWebhook,deliverPurchases,receipts} from '../webhooks.mjs';
import {productMetrics,syncInsights} from '../insights.mjs';
import {checkoutFile,demoContext,demos,localDay,owner,runDemo,seedRegistry,syntheticNotice,tokenFile} from '../demo.mjs';

const reference = Date.parse('2026-12-07T15:00:00Z');
const date = localDay(reference);
let dir,db,ctx;
before(async ()=>{
  dir = await mkdtemp(join(tmpdir(),'worbita-acceptance-'));
  db = await openRegistry(join(dir,'data'));
  ctx = await demoContext(dir,{now:()=>reference});
  await seedRegistry(db);
});
after(async ()=>{
  if (db) await db.close();
  if (dir) await rm(dir,{recursive:true,force:true});
});

test('cadastro: 2 BMs, 3 Pixels, 3 contas de anúncios, 3 checkouts e 3 produtos em LPs distintas',async ()=>{
  const data = await getRegistry(db,owner);
  assert.deepEqual(['bms','pixels','ad_accounts','checkouts','products'].map(x=>data[x].length),[2,3,3,3,3]);
  assert.equal(new Set(data.products.map(x=>x.site_id)).size,3);
  for (const row of (await db.query('select id,token_file from worbita_b.bms where owner_id=$1',[owner])).rows) {
    assert.equal(row.token_file,tokenFile(row.id));
    assert.ok(!Object.values(row).includes(await ctx.readSecret(row.token_file)));
  }
  for (const row of demos) {
    const [saved] = (await db.query('select secret_file from worbita_b.checkouts where owner_id=$1 and id=$2',[owner,row.checkout])).rows;
    assert.equal(saved.secret_file,checkoutFile(row));
    assert.ok(!Object.values(saved).includes(await ctx.readSecret(saved.secret_file)));
  }
  await register(db,'bms',{id:'bad',name:'Inválido',token_file:'/etc/passwd'},owner);
  assert.equal((await db.query("select token_file from worbita_b.bms where id='bad'")).rows[0].token_file,tokenFile('bad'));
  const {owner_id,...product} = data.products[0];
  await assert.rejects(register(db,'products',{...product,id:'outro',platform_product_id:'FIXTURE-OUTRO',
    bm_id:'horizonte'},owner),/invalid_registration/);
  await assert.rejects(register(db,'products',{...product,id:'duplicado',platform_product_id:'FIXTURE-DUP',
    campaign_ids:[demos[0].campaign]},owner),{code:'23505'});
  assert.equal((await getRegistry(db,owner)).products.length,3);
});

test('arquivos: arquivos 0600 lidos, permissões amplas e atalho recusados',async ()=>{
  const path = join(dir,'fake-secret');
  await writeFile(path,'fictional-credential',{mode:0o600});
  const read = readSecretAt(dir);
  assert.equal(await read(path),'fictional-credential');
  await chmod(path,0o644);
  await assert.rejects(read(path),/secret_permissions/);
  await chmod(path,0o600);
  const alias = join(dir,'fake-alias');
  await symlink(path,alias);
  await assert.rejects(read(alias),/secret_path/);
});

test('roteamento: 3 aprovações chegam ao Pixel certo com o token e o código da BM esperados',async ()=>{
  await runDemo(db,ctx,date);
  const entries = ctx.log.filter(x=>x.type==='purchase');
  assert.equal(entries.length,3);
  for (const row of demos) {
    const entry = entries.find(x=>x.order==='FIXTURE-B-'+row.id.toUpperCase());
    assert.deepEqual([entry.pixel,entry.bm,entry.tokenCorrect,entry.eventCodeCorrect],
      [row.pixel,row.bm,true,true]);
  }
  assert.equal(new Set(entries.map(x=>x.eventId)).size,3);
  const beforeReplay = await receipts(db,owner);
  await runDemo(db,ctx,date);
  assert.deepEqual(await receipts(db,owner),beforeReplay);
  assert.equal(ctx.log.filter(x=>x.type==='purchase').length,3);

  const wrong = await syntheticNotice(demos[0],ctx,{product:demos[1],id:'FIXTURE-B-WRONG'});
  assert.equal((await acceptWebhook(db,demos[0].checkout,wrong.headers,wrong.raw,ctx)).status,422);
  const unsigned = await syntheticNotice(demos[1],ctx,{valid:false,id:'FIXTURE-B-INVALID'});
  assert.equal((await acceptWebhook(db,demos[1].checkout,unsigned.headers,unsigned.raw,ctx)).status,401);
  await deliverPurchases(db,ctx);
  assert.equal(ctx.log.filter(x=>x.type==='purchase').length,3);
  console.log('Roteamento fictício',JSON.stringify(entries));
});

test('Insights: todas as contas e páginas, 4 filtros, moeda e gasto sem vínculo',async ()=>{
  await syncInsights(db,{...ctx,from:date,to:date});
  const all = await productMetrics(db,{owner,from:date,to:date});
  assert.deepEqual([...new Set(ctx.log.filter(x=>x.type==='insights').map(x=>x.account))].sort(),
    demos.map(x=>x.account).sort());
  assert.equal(all.unmappedCampaignCount,1);
  assert.deepEqual(all.rows.map(x=>[x.product,x.spendMinor,x.revenueMinor,x.attributedOrders,x.cpaMinor,x.roas]),
    [['Atlas',4000,12000,1,4000,3],['Brisa',2500,7500,1,2500,3],['Coral',6000,15000,1,6000,2.5]]);
  for (const [filters,id] of [[{bm:'horizonte'},'coral'],[{account:demos[1].account},'brisa'],
    [{site:demos[0].siteId},'atlas'],[{product:'coral'},'coral']]) {
    const {rows} = await productMetrics(db,{owner,from:date,to:date,...filters});
    assert.deepEqual(rows.map(x=>x.productId),[id]);
  }
  assert.equal((await productMetrics(db,{owner,from:date,to:date,bm:'horizonte',product:'atlas'})).rows.length,0);
  console.log('Métricas fictícias',JSON.stringify(all.rows));
});

test('estorno reduz receita sem reenviar Purchase; gasto indisponível não vira zero',async ()=>{
  const {raw,headers} = await syntheticNotice(demos[2],ctx,{refund:true});
  assert.equal((await acceptWebhook(db,demos[2].checkout,headers,raw,ctx)).status,200);
  await deliverPurchases(db,ctx);
  const {rows:[afterRefund]} = await productMetrics(db,{owner,from:date,to:date,product:'coral'});
  assert.deepEqual([afterRefund.attributedOrders,afterRefund.revenueMinor,afterRefund.cpaMinor,afterRefund.roas],[1,0,6000,0]);
  assert.equal(ctx.log.filter(x=>x.type==='purchase').length,3);
  const fetchImpl = (url,opts)=>url.includes('/'+demos[2].account) ?
    Promise.resolve(Response.json({}, {status:503})) : ctx.fetchImpl(url,opts);
  await syncInsights(db,{...ctx,fetchImpl,from:date,to:date});
  const {rows:[unavailable]} = await productMetrics(db,{owner,from:date,to:date,product:'coral'});
  assert.deepEqual([unavailable.spendMinor,unavailable.cpaMinor,unavailable.roas],[null,null,null]);
});

test('Insights: atribuição no dia local da conta de anúncio, inclusive na virada do dia',async ()=>{
  const account = demos[0].account;
  const alternateZone = 'Pacific/Auckland';
  const fetchImpl = (url,options)=>new URL(url).pathname.endsWith('/'+account) ?
    Promise.resolve(Response.json({id:account,currency:'BRL',timezone_name:alternateZone})) : ctx.fetchImpl(url,options);
  await syncInsights(db,{...ctx,fetchImpl,from:date,to:date});
  // Atlas was approved at 14:59 UTC on 7 Dec, already 8 Dec in Auckland.
  const snapshot = await productMetrics(db,{owner,from:date,to:date,product:'atlas'});
  assert.ok(snapshot.timezones.includes(alternateZone));
  const [atlas] = snapshot.rows;
  assert.deepEqual([atlas.spendMinor,atlas.attributedOrders,atlas.cpaMinor,atlas.roas],[4000,0,null,0]);
});

test('dois usuários com os mesmos IDs mantêm pedidos, fila, credenciais e gastos separados',async ()=>{
  const second='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const row=demos[0];
  const site=await register(db,'sites',{name:'Outro site fictício',domain:'outro.example.com'},second);
  await register(db,'bms',{id:row.bm,name:'Outro BM fictício'},second);
  await register(db,'ad_accounts',{id:row.account,bm_id:row.bm},second);
  await register(db,'pixels',{id:row.pixel,bm_id:row.bm,test_event_code:'TESTSECOND'},second);
  await register(db,'checkouts',{id:row.checkout,platform:row.platform},second);
  await register(db,'products',{id:row.id,name:row.name,site_id:site.id,platform_product_id:'FIXTURE-PRODUCT-ATLAS',
    checkout_id:row.checkout,pixel_id:row.pixel,ad_account_id:row.account,bm_id:row.bm},second);

  const {raw,headers}=await syntheticNotice(row,ctx);
  assert.equal((await acceptWebhook(db,row.checkout,headers,raw,{...ctx,owner:second})).status,503);
  const fakeSecret='second-test-only';
  const secondContext={...ctx,owner:second,readSecret:path=>{
    assert.ok(path.includes('/'+second+'/'));
    return fakeSecret;
  }};
  const secondHeaders=new Headers(headers);
  secondHeaders.set('x-hotmart-hottok',fakeSecret);
  const accepted=await acceptWebhook(db,row.checkout,secondHeaders,raw,secondContext);
  assert.equal(accepted.status,200);
  assert.deepEqual(await acceptWebhook(db,row.checkout,secondHeaders,raw,secondContext),accepted);
  const first=await receipts(db,owner);
  assert.ok(!first.some(receipt=>receipt.event_id===accepted.ids[0]));
  assert.equal((await receipts(db,second))[0].state,'pending');

  let sent=0;
  const fetchImpl=async (_url,options)=>{
    assert.equal(options.body.get('access_token'),fakeSecret);
    assert.equal(options.body.get('test_event_code'),'TESTSECOND');
    sent++;
    return Response.json({events_received:1});
  };
  await deliverPurchases(db,{...secondContext,owner,fetchImpl});
  assert.equal(sent,0);
  await deliverPurchases(db,{...secondContext,fetchImpl});
  await deliverPurchases(db,{...secondContext,fetchImpl});
  assert.equal(sent,1);
  assert.equal((await receipts(db,second))[0].state,'delivered');
  assert.deepEqual(await receipts(db,owner),first);
  const {rows:[metrics]}=await productMetrics(db,{owner:second,from:date,to:date});
  assert.equal(metrics.spendMinor,null);
});
