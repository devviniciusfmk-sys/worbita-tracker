import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {checkoutFile, demoContext, demos, owner, seedRegistry, syntheticNotice} from '../demo.mjs';
import {openRegistry, register} from '../registry.mjs';
import {acceptWebhook, deliverPurchases, receipts} from '../webhooks.mjs';

const reference = Date.parse('2026-12-07T22:30:00Z');
// The extra line items below are the explicitly synthetic Phase A format.
const orderItems = {
  combo: [
    {id:'FIXTURE-PRINCIPAL', is_order_bump:false, amount_minor:2990},
    {id:'FIXTURE-BUMP-CHECKOUT', is_order_bump:true, amount_minor:1000}
  ],
  inconsistent: [{id:'FIXTURE-PRINCIPAL', is_order_bump:false, amount_minor:2990}]
};

test('Hotmart e Cakto: principal+bump, extra na área e upsell, com valores e reenvio locais', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fase-b-itens-'));
  let db;
  t.after(async () => {
    try { await db?.close(); } finally { await rm(directory, {recursive:true, force:true}); }
  });
  db = await openRegistry(join(directory, 'data'));
  const context = await demoContext(directory, {now:() => reference});
  await seedRegistry(db);
  const posted = [];
  const delivery = {
    ...context,
    async fetchImpl(url, options) {
      const response = await context.fetchImpl(url, options);
      if (response.ok && options.method === 'POST') {
        const [event] = JSON.parse(options.body.get('data'));
        assert.equal(event.event_name, 'Purchase');
        posted.push({id:event.event_id, order:event.custom_data.order_id,
          value:event.custom_data.value, currency:event.custom_data.currency});
      }
      return response;
    }
  };

  for (const row of demos.slice(0, 2)) {
    const cases = [
      {name:'combo', product:row, price:39.90},
      {name:'extra-area', product:{id:row.id+'-extra-area'}, price:9.90},
      {name:'upsell', product:{id:row.id+'-upsell'}, price:19.90}
    ];
    for (const {product} of cases.slice(1)) {
      await register(db, 'products', {id:product.id, name:product.id, site_id:row.siteId,
        platform_product_id:'FIXTURE-PRODUCT-' + product.id.toUpperCase(), checkout_id:row.checkout,
        pixel_id:row.pixel, ad_account_id:row.account, bm_id:row.bm, campaign_ids:[]}, owner);
    }
    async function send({name, product, price}, items) {
      const id = 'FIXTURE-' + row.platform + '-' + name;
      const notice = await syntheticNotice({...row,price}, context, {product, id});
      if (items) {
        const fixture = JSON.parse(notice.raw);
        const entry = row.platform === 'hotmart' ? fixture : fixture.data;
        entry._fixture_items = items;
        notice.raw = Buffer.from(JSON.stringify(fixture));
        if (row.platform === 'cakto') {
          const secret = await context.readSecret(checkoutFile(row));
          const timestamp = notice.headers.get('x-cakto-timestamp');
          const digest = createHmac('sha256', secret).update(timestamp+'.').update(notice.raw).digest('hex');
          notice.headers.set('x-cakto-signature', 'v1='+digest);
        }
      }
      return acceptWebhook(db, row.checkout, notice.headers, notice.raw, context);
    }

    await t.test(row.platform, async () => {
      assert.equal((await send({...cases[0],name:'inconsistent'}, orderItems.inconsistent)).status, 400);
      for (const scenario of cases) {
        const items = orderItems[scenario.name];
        const delivery = await send(scenario, items);
        assert.equal(delivery.status, 200);
        assert.deepEqual(await send(scenario, items), delivery);
      }
      await deliverPurchases(db, delivery);
      await deliverPurchases(db, delivery);
      const sales = (await db.query(`select platform_order_id, amount_minor, main_amount_minor, bump_amount_minor, currency
        from orders where platform=$1 order by platform_order_id`, [row.platform])).rows;
      assert.deepEqual(sales.map(row=>[Number(row.amount_minor),
        row.main_amount_minor === null ? null : Number(row.main_amount_minor),
        row.bump_amount_minor === null ? null : Number(row.bump_amount_minor), row.currency]),
        [[3990,2990,1000,'BRL'],[990,null,null,'BRL'],[1990,null,null,'BRL']]);
      const events = posted.filter(event => event.order.startsWith('FIXTURE-' + row.platform + '-'));
      assert.deepEqual(events.map(event=>[event.order.split('-').slice(2).join('-'), event.value, event.currency]).sort(),
        [['combo',39.9,'BRL'],['extra-area',9.9,'BRL'],['upsell',19.9,'BRL']]);
      assert.equal(new Set(events.map(event=>event.id)).size, 3);
      const statuses = (await receipts(db, owner)).filter(receipt => receipt.platform === row.platform);
      assert.deepEqual(statuses.map(receipt=>[receipt.state, receipt.attempts]), Array(3).fill(['delivered',1]));
      t.diagnostic(JSON.stringify({platform:row.platform, sales, events, duplicatePurchases:0}));
    });
  }
});
