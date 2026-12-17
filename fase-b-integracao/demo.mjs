import {createHmac,randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../fase2/fixtures/sales.mjs';
import {refundEvent} from '../fase-a/src/fixtures.mjs';
import {readSecretAt,register,secretRoot} from './registry.mjs';
import {acceptWebhook,deliverPurchases} from './webhooks.mjs';
import {syncInsights,timezone} from './insights.mjs';

export const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const demos = [
  {id:'atlas',name:'Atlas',bm:'aurora',pixel:'900000101',account:'act_900000201',checkout:'brasil',platform:'hotmart',
    campaign:'900000301',siteId:'55555555-5555-4555-8555-555555555551',spend:'40.00',price:120,code:'TESTATLAS'},
  {id:'brisa',name:'Brisa',bm:'aurora',pixel:'900000102',account:'act_900000202',checkout:'latam',platform:'cakto',
    campaign:'900000302',siteId:'55555555-5555-4555-8555-555555555552',spend:'25.00',price:75,code:'TESTBRISA'},
  {id:'coral',name:'Coral',bm:'horizonte',pixel:'900000103',account:'act_900000203',checkout:'loja',platform:'kirvano',
    campaign:'900000303',siteId:'55555555-5555-4555-8555-555555555553',spend:'60.00',price:150,code:'TESTCORAL'}
];
export const tokenFile = bm => `${secretRoot}/bm/${owner}/${bm}.token`;
export const checkoutFile = row => `${secretRoot}/checkout/${owner}/${row.platform}-${row.checkout}.secret`;
const demoProduct = row => 'FIXTURE-PRODUCT-' + row.id.toUpperCase();

export async function demoContext(directory, {now=Date.now,unavailableAccounts=[]}={}) {
  const root = join(directory,'secrets');
  await mkdir(join(root,'bm',owner),{recursive:true,mode:0o700});
  await mkdir(join(root,'checkout',owner),{recursive:true,mode:0o700});
  for (const path of [tokenFile('aurora'),tokenFile('horizonte'),...demos.map(checkoutFile)]) {
    await writeFile(root+path.slice(secretRoot.length),'fixture-' + randomBytes(24).toString('hex'),{mode:0o600,flag:'wx'});
  }
  const readLocal = readSecretAt(root);
  const readSecret = path => {
    if (!path.startsWith(secretRoot + '/')) throw Error('fixture_secret_path');
    return readLocal(root+path.slice(secretRoot.length));
  };
  const log = [];
  // No global fetch fallback. Every response is generated in memory.
  async function fetchImpl(raw, options) {
    const url = new URL(raw);
    if (url.origin!=='https://graph.facebook.com') throw Error('fixture_unexpected_destination');
    const [,version,id,operation] = url.pathname.split('/');
    if (!/^v\d+\.0$/.test(version) || url.searchParams.has('access_token')) throw Error('fixture_graph_request');
    if (options.method==='POST' && operation==='events') {
      const row = demos.find(x=>x.pixel===id);
      const body = options.body;
      const event = JSON.parse(body.get('data'))[0];
      const tokenCorrect = !!row && body.get('access_token')===await readSecret(tokenFile(row.bm));
      const eventCodeCorrect = !!row && body.get('test_event_code')===row.code;
      log.push({type:'purchase',pixel:id,bm:row?.bm,order:event.custom_data.order_id,eventId:event.event_id,
        tokenCorrect,eventCodeCorrect});
      return tokenCorrect && eventCodeCorrect ? Response.json({events_received:1}) : Response.json({}, {status:401});
    }
    const row = demos.find(x=>x.account===id);
    if (options.method!=='GET' || !row || options.headers.Authorization!=='Bearer '+await readSecret(tokenFile(row.bm))) {
      return Response.json({}, {status:401});
    }
    if (unavailableAccounts.includes(id)) return Response.json({}, {status:503});
    if (!operation) return Response.json({id,currency:'BRL',timezone_name:timezone});
    if (operation!=='insights') throw Error('fixture_graph_request');
    log.push({type:'insights',account:id,bm:row.bm});
    const {since,until} = JSON.parse(url.searchParams.get('time_range'));
    const today = localDay(now());
    const spend = (campaign_id,amount) => ({date_start:today,date_stop:today,campaign_id,campaign_name:'Campanha fictícia',
      account_currency:'BRL',spend:amount});
    if (today<since || today>until) return Response.json({data:[]});
    if (row.id==='atlas' && !url.searchParams.has('after')) {
      return Response.json({data:[spend(row.campaign,row.spend)],
        paging:{next:'https://graph.facebook.com/fixture-page',cursors:{after:'fixture-page'}}});
    }
    return Response.json({data:row.id==='atlas' ? [spend('900000999','10.00')] : [spend(row.campaign,row.spend)]});
  }
  return {owner,readSecret,fetchImpl,log,now};
}

export function localDay(timestamp=Date.now()) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(timestamp));
}

export async function seedRegistry(db) {
  for (const bm of ['aurora','horizonte']) {
    await register(db,'bms',{id:bm,name:bm==='aurora' ? 'BM Aurora' : 'BM Horizonte'},owner);
  }
  for (const row of demos) {
    const domain = 'https://lp-'+row.id+'.example.com/';
    await db.query('insert into sites(id,owner_id,name,domain,site_key,allowed_origins) values($1,$2,$3,$4,$5,$6)',
      [row.siteId,owner,'LP '+row.name,domain,'fixture_worbita_b_'+row.id,[new URL(domain).origin]]);
    await register(db,'pixels',{id:row.pixel,bm_id:row.bm,test_event_code:row.code},owner);
    await register(db,'ad_accounts',{id:row.account,bm_id:row.bm},owner);
    await register(db,'checkouts',{id:row.checkout,platform:row.platform},owner);
    await register(db,'products',{id:row.id,name:row.name,site_id:row.siteId,platform_product_id:demoProduct(row),
      checkout_id:row.checkout,pixel_id:row.pixel,ad_account_id:row.account,bm_id:row.bm,campaign_ids:[row.campaign]},owner);
  }
}

export async function syntheticNotice(row, ctx, {product=row,checkout=row,id='FIXTURE-B-'+row.id.toUpperCase(),
  refund=false,valid=true}={}) {
  const at = new Date(ctx.now()-2000).toISOString();
  const payload = fixture(row.platform,{id,sid:null,at,amount:row.price,event:refund ? refundEvent[row.platform] : undefined});
  if (row.platform==='hotmart') {
    payload.data.product.id=demoProduct(product);
    payload.data.purchase.origin.utm_campaign=row.campaign;
  } else if (row.platform==='cakto') {
    payload.data.product.id=demoProduct(product);
    payload.data.utm_campaign=row.campaign;
  } else {
    payload.products[0].id=demoProduct(product);
    payload.utm.utm_campaign=row.campaign;
  }
  const raw = Buffer.from(JSON.stringify(payload));
  const secret = valid ? await ctx.readSecret(checkoutFile(checkout)) : 'invalid-fixture';
  const headers = new Headers({'content-type':'application/json'});
  if (row.platform==='hotmart') headers.set('x-hotmart-hottok',secret);
  else if (row.platform==='kirvano') headers.set('security-token',secret);
  else {
    const timestamp = String(Math.floor(ctx.now()/1000));
    headers.set('x-cakto-timestamp',timestamp);
    headers.set('x-cakto-signature','v1='+createHmac('sha256',secret).update(timestamp+'.').update(raw).digest('hex'));
  }
  return {raw,headers};
}

export async function runDemo(db, ctx, date) {
  for (const row of demos) {
    const {raw,headers} = await syntheticNotice(row,ctx);
    const result = await acceptWebhook(db,row.checkout,headers,raw,ctx);
    if (result.status!==200) throw Error('fixture_webhook_failed');
  }
  await deliverPurchases(db,ctx);
  await syncInsights(db,{...ctx,from:date,to:date});
}
