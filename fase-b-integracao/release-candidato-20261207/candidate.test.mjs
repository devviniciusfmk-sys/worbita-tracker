import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadConfig} from './config.mjs';
import {digest} from './contracts.mjs';
import {makeReceiver} from './receiver.mjs';
import {openStore} from './store.mjs';

const time = Date.parse('2026-12-07T22:40:00Z');
const email = 'buyer@example.test';
const secret = 'synthetic-secret';
const offers = [
  {id:'combo', product:'100', pixel:'950001', mode:'combined'},
  {id:'bump', product:'101', pixel:'950001', mode:'review'},
  {id:'extra', product:'102', pixel:'950002', mode:'single'},
  {id:'upsell', product:'103', pixel:'950003', mode:'single'},
  {id:'hot-combo', product:'100', pixel:'950001', mode:'review'}
].map(offer => ({...offer, sourceUrl:'https://offer.example.test/' + offer.id}));
const integrations = ['cakto','hotmart'].map(platform =>
  ({platform, account:'demo-a', integration:'alpha', credential:platform, offers}));
integrations.push({platform:'cakto', account:'demo-b', integration:'beta', credential:'other', offers});
const config = {metaSend:false, integrations};

function setup(t, path = ':memory:') {
  const routes = loadConfig(config);
  for (const route of routes.values()) route.secret = route.account === 'demo-a' ? secret : 'other-secret';
  const db = openStore(path);
  t.after(() => db.close());
  const send = makeReceiver({db, routes, now:() => time});
  function cakto(data, {key = secret, route = 'alpha', offset = 0, event = 'purchase_approved', tamper = false} = {}) {
    const raw = Buffer.from(JSON.stringify({secret:key, event, data}));
    const ts = String(time / 1000 + offset);
    const hmac = createHmac('sha256', key).update(ts + '.').update(raw).digest('hex');
    const headers = new Headers({'X-Cakto-Timestamp':ts, 'X-Cakto-Signature':'v1=' + hmac});
    return send('/webhooks/cakto/' + route, headers, tamper ? Buffer.concat([raw, Buffer.from(' ')]) : raw);
  }
  function hotmart(data, {key = secret, event = 'PURCHASE_APPROVED', notice = 'NOTICE-1'} = {}) {
    const raw = Buffer.from(JSON.stringify({id:notice, event, version:'2.0.0', data}));
    return send('/webhooks/hotmart/alpha', new Headers({'X-Hotmart-Hottok':key}), raw);
  }
  function consent(platform, order, offer, settings = {}) {
    db.prepare('INSERT INTO consent VALUES (?,?,?,?,?,?,?,?,?,?)').run(
      settings.account ?? 'demo-a', settings.integration ?? 'alpha', platform, order, offer,
      settings.pixel ?? offers.find(row => row.id === offer).pixel, digest(settings.email ?? email),
      'consent-log-001', settings.grantedAt ?? time - 5000, settings.revokedAt ?? null
    );
  }
  const queue = () => db.prepare('SELECT * FROM outbox ORDER BY offer').all();
  return {db, send, cakto, hotmart, consent, queue};
}

function caktoOrder(id, offer, amount, change = {}) {
  return {id, refId:'ref-' + id, status:'paid', offer_type:'main', parent_order:'',
    product:{id:offers.find(row => row.id === offer)?.product ?? '999'}, offer:{id:offer, price:999},
    amount, currency:'BRL', paidAt:new Date(time - 1000).toISOString(), customer:{email, docNumber:'redact-me'}, ...change};
}
const main = caktoOrder('payment-a', 'combo', 29.90);
const bump = caktoOrder('payment-b', 'bump', 10, {offer_type:'orderbump', parent_order:main.refId});
const extra = caktoOrder('payment-c', 'extra', 9.90);
const upsell = caktoOrder('payment-d', 'upsell', 19.90, {offer_type:'upsell', parent_order:main.refId});

function hotOrder(offer = 'extra', amount = 9.90, change = {}) {
  return {product:{id:offers.find(row => row.id === offer).product}, buyer:{email}, purchase:{
    transaction:'HP100001', approved_date:time - 1000, offer:{code:offer}, price:{value:amount, currency_value:'BRL'},
    full_price:{value:amount, currency_value:'BRL'}, ...change
  }};
}

test('configuração falha fechada, inclusive envio Meta ou credencial insegura', () => {
  assert.equal(loadConfig({metaSend:false, integrations:[]}).size, 0);
  assert.throws(() => loadConfig({...config, metaSend:true}));
  assert.throws(() => loadConfig({metaSend:false, integrations:[{...integrations[0], credential:'../secret'}]}));
});

test('Cakto exige HMAC sobre bytes brutos, frescor e credencial da rota', t => {
  const {cakto, db} = setup(t);
  assert.equal(cakto(extra, {key:'wrong'}).status, 401);
  assert.equal(cakto(extra, {route:'beta'}).status, 401);
  assert.equal(cakto(extra, {offset:-301}).status, 401);
  assert.equal(cakto(extra, {tamper:true}).status, 401);
  assert.equal(cakto(extra, {route:'missing'}).status, 404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM receipts').get().n, 0);
});

test('Cakto V2 soma itens pagos e só cria um Purchase por cobrança', t => {
  const {cakto, consent, queue, db} = setup(t);
  consent('cakto', main.id, 'combo');
  assert.equal(cakto([bump, main]).state, 'na_fila_envio_desligado');
  assert.equal(cakto([main, bump]).state, 'duplicado');
  assert.equal(cakto([main]).state, 'composicao_conflitante');
  assert.equal(cakto([bump]).state, 'cobranca_sem_composicao_verificada');
  const [row] = queue();
  const event = JSON.parse(row.event);
  assert.deepEqual([row.pixel,row.state,row.attempts], ['950001','held_meta_disabled',0]);
  assert.equal(event.custom_data.value, 39.9);
  assert.deepEqual(event.custom_data.contents.map(item => item.item_price), [29.9,10]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM outbox').get().n, 1);
  const receipt = db.prepare('SELECT order_payload FROM receipts LIMIT 1').get().order_payload;
  for (const privateValue of [secret,email,'redact-me']) assert.ok(!receipt.includes(privateValue));
});

test('extra e upsell cobrados à parte usam pixel/event_id próprios', t => {
  const {cakto, consent, queue} = setup(t);
  consent('cakto', extra.id, 'extra');
  consent('cakto', upsell.id, 'upsell');
  assert.equal(cakto(extra).state, 'na_fila_envio_desligado');
  assert.equal(cakto([upsell]).state, 'na_fila_envio_desligado');
  assert.equal(cakto(upsell).state, 'duplicado');
  assert.deepEqual(queue().map(row => [row.pixel, JSON.parse(row.event).custom_data.value]), [['950002',9.9],['950003',19.9]]);
  assert.equal(new Set(queue().map(row => row.event_id)).size, 2);
});

test('lote incompleto, moeda mista, vínculo incorreto e produto fora do mapa ficam fora da fila', t => {
  const {cakto, queue} = setup(t);
  assert.equal(cakto(main).state, 'cobranca_sem_composicao_verificada');
  assert.equal(cakto([main,{...bump,currency:'USD'}]).state, 'moedas_mistas');
  assert.equal(cakto([main,{...bump,parent_order:'different'}]).state, 'lote_sem_vinculo_unico');
  assert.equal(cakto({...extra, product:{id:'999'}}).state, 'oferta_sem_vinculo');
  assert.equal(cakto(caktoOrder('other','missing',10)).state, 'oferta_sem_vinculo');
  assert.equal(cakto([main,main]).status, 422);
  assert.equal(cakto({...extra,status:'waiting_payment'}).status, 422);
  assert.equal(cakto(extra, {event:'pix_gerado'}).state, 'evento_ignorado');
  assert.equal(queue().length, 0);
});

test('Hotmart exige Hottok, transação aprovada, oferta exata e não presume composição', t => {
  const {hotmart, consent, queue} = setup(t);
  consent('hotmart', 'HP100001', 'extra');
  assert.equal(hotmart(hotOrder(), {key:'wrong'}).status, 401);
  assert.equal(hotmart(hotOrder(), {event:'PURCHASE_COMPLETE'}).state, 'evento_ignorado');
  assert.equal(hotmart(hotOrder('hot-combo', 39.90)).state, 'hotmart_requer_conciliacao');
  assert.equal(hotmart(hotOrder('extra',9.90,{full_price:{value:11,currency_value:'BRL'}})).state, 'hotmart_requer_conciliacao');
  assert.equal(hotmart(hotOrder()).state, 'na_fila_envio_desligado');
  assert.equal(hotmart(hotOrder(), {notice:'NOTICE-2'}).state, 'duplicado');
  assert.equal(queue().length, 1);
});

test('consentimento externo precisa corresponder a conta, oferta, Pixel, aprovação e comprador', t => {
  const {cakto, consent, queue} = setup(t);
  const cases = [
    {account:'demo-b'}, {integration:'beta'}, {pixel:'950009'}, {grantedAt:time},
    {revokedAt:time - 100}, {email:'other@example.test'}
  ];
  for (const [index, settings] of cases.entries()) {
    const id = 'consent-' + index;
    consent('cakto', id, 'extra', settings);
    assert.equal(cakto(caktoOrder(id, 'extra', 9.9)).state, 'sem_consentimento_verificado');
  }
  assert.equal(cakto({...extra, consent:true}).state, 'sem_consentimento_verificado');
  assert.equal(queue().length, 0);
});

test('deploy separado preserva idempotência após reabrir SQLite', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rastreador-candidato-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const path = join(dir,'store.sqlite');
  const first = setup(t, path);
  first.consent('cakto', extra.id, 'extra');
  assert.equal(first.cakto(extra).state, 'na_fila_envio_desligado');
  const second = setup(t, path);
  assert.equal(second.cakto(extra).state, 'duplicado');
  assert.deepEqual(second.queue(), first.queue());
});
