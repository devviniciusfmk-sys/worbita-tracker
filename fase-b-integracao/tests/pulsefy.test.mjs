import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkoutFile,demoContext,demos,seedRegistry} from '../demo.mjs';
import {getRegistry,openRegistry,register,secretRoot} from '../registry.mjs';
import {owner} from '../demo.mjs';
import {acceptWebhook,deliverPurchases,receipts} from '../webhooks.mjs';

const now = Date.parse('2026-12-07T15:00:00Z');
const destination = demos[2];
const checkout = {id:'demo', platform:'pulsefy',
  secret_file:checkoutFile({checkout:'demo',platform:'pulsefy'})};
const secret = 'fixture-pulsefy-token';
const productId = 4001;
const orderId = 'FIXTURE-PULSEFY-001';
let directory, db, context, path;

before(async () => {
  directory = await mkdtemp(join(tmpdir(),'worbita-pulsefy-'));
  db = await openRegistry(join(directory,'db'));
  context = await demoContext(directory,{now:()=>now});
  await seedRegistry(db);
  path = join(directory,'secrets',checkout.secret_file.slice(secretRoot.length));
  await writeFile(path,secret,{mode:0o600,flag:'wx'});
  await register(db,'checkouts',checkout,owner);
  await register(db,'products',{id:'pulsefy-product',name:'Produto fictício Pulsefy',site_id:destination.siteId,
    platform_product_id:String(productId),checkout_id:checkout.id,pixel_id:destination.pixel,
    ad_account_id:destination.account,bm_id:destination.bm},owner);
});
after(async () => {
  if (db) await db.close();
  if (directory) await rm(directory,{recursive:true,force:true});
});

function notice(event='pedido_pago',id=orderId) {
  const paid = event==='pedido_pago';
  return {event,event_label:paid?'Pedido pago':'Reembolso',timestamp:new Date(now).toISOString(),
    payload:{order:{id,status:paid?'completed':'refunded',amount:42.9,currency:'BRL'},
      product:{id:productId,name:'Produto fictício Pulsefy'},payment:{method:'pix'},
      paidAt:paid?new Date(now-2000).toISOString():null,customer:{name:'Cliente fictício'},
      tracking:{utm_source:'facebook',utm_medium:'paid',utm_campaign:'900000399',
        utm_content:'criativo-ficticio',utm_term:'publico-ficticio'},
      order_bumps:[{product_id:4002,name:'Extra fictício',amount:3,currency:'BRL'}]}};
}
function receive(message,token=secret) {
  const headers = new Headers(token ? {authorization:'Bearer '+token} : {});
  return acceptWebhook(db,checkout.id,headers,Buffer.from(JSON.stringify(message)),context);
}

test('Pulsefy aceita cadastro e mantém somente o caminho do arquivo 0600',async () => {
  const data = await getRegistry(db,owner);
  assert.equal(data.checkouts.length,4);
  assert.deepEqual(data.checkouts.find(x=>x.id===checkout.id),{id:checkout.id,platform:checkout.platform,credential_pending:true});
  assert.equal((await stat(path)).mode & 0o777,0o600);
  assert.equal(await context.readSecret(checkout.secret_file),secret);
  assert.equal((await receive(notice(),null)).status,401);
  assert.equal((await receive(notice(),'fixture-incorrect')).status,401);
  await chmod(path,0o644);
  try {
    assert.equal((await receive(notice())).status,503);
  } finally {
    await chmod(path,0o600);
  }
});

test('Pulsefy roteia compra ao Pixel e BM do produto e deduplica reenvio com timestamp diferente',async () => {
  const paid = notice();
  const first = await receive(paid);
  assert.equal(first.status,200);
  assert.equal(first.ids.length,1);
  paid.timestamp = new Date(now+1000).toISOString();
  paid.payload.paidAt = new Date(now-1000).toISOString();
  assert.deepEqual(await receive(paid),first);
  await deliverPurchases(db,context);
  await deliverPurchases(db,context);
  assert.deepEqual(context.log.filter(x=>x.type==='purchase'),[{
    type:'purchase',order:orderId,eventId:first.ids[0],pixel:destination.pixel,bm:destination.bm,
    tokenCorrect:true,eventCodeCorrect:true
  }]);
  const [receipt] = await receipts(db,owner);
  assert.deepEqual([receipt.platform,receipt.product_id,receipt.state,receipt.attempts],
    ['pulsefy','pulsefy-product','delivered',1]);
  const {rows:[order]} = await db.query('select * from orders where platform_order_id=$1',[orderId]);
  assert.deepEqual([+order.amount_minor,order.currency,order.customer_name,order.payment_method,
    order.has_order_bump,+order.main_amount_minor,+order.bump_amount_minor],
    [4290,'BRL','Cliente fictício','pix',true,3990,300]);
  assert.deepEqual(order.utm,paid.payload.tracking);
});

test('Pulsefy aplica e deduplica reembolso no mesmo pedido sem novo Purchase',async () => {
  const refund = notice('reembolso');
  assert.deepEqual(await receive(refund),{status:200,ids:[]});
  refund.timestamp = new Date(now+1000).toISOString();
  assert.deepEqual(await receive(refund),{status:200,ids:[]});
  assert.deepEqual(await receive(notice()),{status:200,ids:[]});
  await deliverPurchases(db,context);
  const {rows} = await db.query('select * from orders where platform_order_id=$1',[orderId]);
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].status,+rows[0].amount_minor,+rows[0].refunded_minor],['refunded',4290,4290]);
  const {rows:events} = await db.query('select event,refund_minor from order_events where order_id=$1 order by id',[rows[0].id]);
  assert.deepEqual(events.map(x=>[x.event,x.refund_minor===null?null:+x.refund_minor]),
    [['pedido_pago',null],['reembolso',4290]]);
  assert.equal(context.log.filter(x=>x.type==='purchase').length,1);
});

test('Pulsefy concilia reembolso que chega antes da compra sem enfileirar Purchase',async () => {
  const id = 'FIXTURE-PULSEFY-FORA-DE-ORDEM';
  assert.deepEqual(await receive(notice('reembolso',id)),{status:200,ids:[]});
  assert.deepEqual(await receive(notice('pedido_pago',id)),{status:200,ids:[]});
  const {rows:[order]} = await db.query('select * from orders where platform_order_id=$1',[id]);
  assert.deepEqual([order.status,+order.amount_minor,+order.refunded_minor],['refunded',4290,4290]);
  const {rows:[refund]} = await db.query("select refund_minor,review_reason from order_events where order_id=$1 and event='reembolso'",[order.id]);
  assert.deepEqual([+refund.refund_minor,refund.review_reason],[4290,null]);
  assert.equal((await receipts(db,owner)).length,1);
});

test('Pulsefy ignora Pix gerado, teste manual e disputas sem contrato e recusa pedido fora do laboratório ou produto sem vínculo',async () => {
  for (const event of ['pix_gerado','chargeback','med_aberto']) {
    assert.deepEqual(await receive(notice(event,'FIXTURE-IGNORADO')),{status:200,ids:[]});
  }
  const manual = notice('pedido_pago','FIXTURE-TESTE-MANUAL');
  manual.payload.test = true;
  assert.deepEqual(await receive(manual),{status:200,ids:[]});
  assert.equal((await receive(notice('pedido_pago',42))).status,400);
  const wrong = notice('pedido_pago','FIXTURE-PRODUTO-ERRADO');
  wrong.payload.product.id = 999999;
  assert.deepEqual(await receive(wrong),{status:422,error:'produto_fora_da_conta'});
  assert.equal((await db.query("select count(*)::int as total from orders where platform='pulsefy'")).rows[0].total,2);
});
