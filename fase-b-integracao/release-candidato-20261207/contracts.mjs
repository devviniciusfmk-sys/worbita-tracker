import {createHash, createHmac, timingSafeEqual} from 'node:crypto';

export const digest = value => createHash('sha256').update(value).digest('hex');
export const stableId = values => digest(JSON.stringify(values));

export function authorized(platform, headers, raw, secret, now) {
  if (!secret) return false;
  const same = (left, right) => {
    const a = Buffer.from(left || '');
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  if (platform === 'hotmart') return same(headers.get('x-hotmart-hottok'), secret);
  if (platform !== 'cakto') return false;
  const timestamp = headers.get('x-cakto-timestamp') || '';
  if (!/^\d{10}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = 'v1=' + createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');
  return (headers.get('x-cakto-signature') || '').split(',').some(value => same(value.trim(), expected));
}

export function identifier(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(value)) {
    throw Error('identificador_invalido');
  }
  return value;
}

function timestamp(value) {
  const valid = Number.isSafeInteger(value) ||
    (typeof value === 'string' && /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(value));
  const ms = valid ? new Date(value).valueOf() : NaN;
  if (!Number.isFinite(ms) || ms <= 0) throw Error('data_invalida');
  return ms;
}

function amount(value, currency) {
  if (!/^[A-Z]{3}$/.test(currency || '') || typeof value !== 'number' ||
      !Number.isFinite(value) || value < 0 || value > 1e9) throw Error('valor_invalido');
  let digits;
  try {
    digits = new Intl.NumberFormat('en', {style:'currency', currency}).resolvedOptions().maximumFractionDigits;
  } catch {
    throw Error('moeda_invalida');
  }
  const scale = 10 ** digits;
  const minor = Math.round(value * scale);
  if (Math.abs(value * scale - minor) > 0.0001) throw Error('precisao_invalida');
  return {minor, currency, scale};
}

function hotmart(notice) {
  if (notice.event !== 'PURCHASE_APPROVED') return null;
  if (notice.version !== '2.0.0') throw Error('versao_hotmart_invalida');
  const {purchase, product, buyer} = notice.data || {};
  const paid = amount(purchase?.price?.value, purchase?.price?.currency_value);
  const total = purchase.full_price && amount(purchase.full_price.value, purchase.full_price.currency_value);
  const bump = purchase.order_bump?.is_order_bump === true;
  const parent = purchase.order_bump?.parent_purchase_transaction;
  return {
    notification:identifier(notice.id), batch:false,
    items:[{
      id:identifier(purchase.transaction), offer:identifier(purchase.offer?.code), product:identifier(product?.id),
      kind:bump ? 'orderbump' : 'main', parent:parent ? identifier(parent) : null,
      at:timestamp(purchase.approved_date), paid, total:total || null,
      funnel:Boolean(purchase.funnel?.is_funnel), email:buyer?.email
    }]
  };
}

function cakto(notice) {
  if (notice.event !== 'purchase_approved') return null;
  const batch = Array.isArray(notice.data);
  const entries = batch ? notice.data : [notice.data];
  if (!entries.length || entries.length > 50) throw Error('lote_invalido');
  const items = entries.map(item => {
    if (item?.status !== 'paid' || !['main','orderbump','upsell','downsell'].includes(item.offer_type)) {
      throw Error('pedido_nao_aprovado_ou_tipo_invalido');
    }
    return {
      id:identifier(item.id), ref:identifier(item.refId), offer:identifier(item.offer?.id),
      product:identifier(item.product?.id), kind:item.offer_type,
      parent:item.parent_order ? identifier(item.parent_order) : null,
      at:timestamp(item.paidAt), paid:amount(item.amount, item.currency), email:item.customer?.email
    };
  }).sort((a,b) => a.id.localeCompare(b.id));
  if (new Set(items.map(item => item.id)).size !== items.length ||
      new Set(items.map(item => item.ref)).size !== items.length) throw Error('item_repetido');
  return {notification:stableId(items.map(item => item.id)), batch, items};
}

export function normalize(platform, notice) {
  if (!notice || typeof notice.event !== 'string') throw Error('envelope_invalido');
  return platform === 'hotmart' ? hotmart(notice) : cakto(notice);
}

// A V2 Cakto batch is one charge. Related singleton upsells are separate only
// when the approved offer's webhook contract explicitly says so.
export function summarize(platform, notice, offers) {
  const mappings = notice.items.map(item => offers.get(item.offer));
  if (mappings.some((mapping, index) => !mapping || mapping.product !== notice.items[index].product)) {
    return {review:'oferta_sem_vinculo'};
  }
  const {items, batch} = notice;
  if (items.some(item => item.paid.currency !== items[0].paid.currency)) return {review:'moedas_mistas'};
  let primary = items[0];
  if (batch && items.length > 1) {
    const mains = items.filter(item => item.kind === 'main' && !item.parent);
    if (mains.length !== 1 || items.some(item => item !== mains[0] &&
        (item.kind === 'main' || item.parent !== mains[0].ref))) return {review:'lote_sem_vinculo_unico'};
    primary = mains[0];
  }
  const mapping = offers.get(primary.offer);
  if (platform === 'hotmart') {
    if (mapping.mode !== 'single' || primary.kind !== 'main' || primary.parent || primary.funnel ||
        !primary.total || primary.total.currency !== primary.paid.currency || primary.total.minor !== primary.paid.minor) {
      return {review:'hotmart_requer_conciliacao'};
    }
  } else {
    if (items.length > 1 && mapping.mode !== 'combined') return {review:'lote_fora_do_contrato'};
    if (items.length === 1) {
      if (primary.kind === 'orderbump' || (primary.kind === 'main' && primary.parent) ||
          (mapping.mode === 'combined' && !batch) || !['combined','single'].includes(mapping.mode) ||
          (primary.kind !== 'main' && (mapping.mode !== 'single' || !primary.parent))) {
        return {review:'cobranca_sem_composicao_verificada'};
      }
    }
  }
  const value = items.reduce((total, item) => total + item.paid.minor, 0);
  return {primary, mapping, value};
}
