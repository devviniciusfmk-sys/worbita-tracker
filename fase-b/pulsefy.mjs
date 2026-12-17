import {createHash,timingSafeEqual} from 'node:crypto';
import {sessionId} from '../fase2/src/normalize.mjs';

const utmKeys = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term'];
const statuses = new Map([['pedido_pago','completed'],['reembolso','refunded']]);
const asText = (value,limit=200) => typeof value==='string' ? value.trim().slice(0,limit) || null : null;

export function authorizedPulsefy(headers,secret) {
  if (!secret) return false;
  const actual = Buffer.from(headers.get('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + secret);
  return actual.length===expected.length && timingSafeEqual(actual,expected);
}

function minorUnits(value) {
  if (typeof value!=='number' || !Number.isFinite(value) || value<0 || value>1e9) throw Error('amount');
  const minor = Math.round(value*100);
  if (Math.abs(value*100-minor)>1e-5) throw Error('amount_precision');
  return minor;
}

function eventTime(value) {
  if (typeof value!=='string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) throw Error('timezone');
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) throw Error('date');
  return time.toISOString();
}

function bumpBreakdown(payload,amountMinor,currency) {
  const bumps = payload.order_bumps;
  if (bumps===undefined && (!Array.isArray(payload.items) || !payload.items.length)) {
    return {hasOrderBump:null,mainAmountMinor:null,bumpAmountMinor:null};
  }
  if (bumps!==undefined && !Array.isArray(bumps)) throw Error('order_bumps');
  const [main,...extras] = Array.isArray(payload.items) ? payload.items : [];
  // If an extra line lacks a product snapshot, the producer may omit it from order_bumps.
  if (!bumps?.length && (!main || extras.length || main.position!==0 ||
      String(main.product_id)!==String(payload.product.id) || main.amount!==payload.order.amount)) {
    return {hasOrderBump:null,mainAmountMinor:null,bumpAmountMinor:null};
  }
  const bumpAmountMinor = (bumps ?? []).reduce((total,line) => {
    if (!Number.isSafeInteger(line?.product_id) || line.product_id<=0 || line.currency!==currency) {
      throw Error('order_bump');
    }
    return total+minorUnits(line.amount);
  },0);
  if (bumpAmountMinor>amountMinor) throw Error('order_bumps_total');
  return {hasOrderBump:!!bumps?.length,mainAmountMinor:amountMinor-bumpAmountMinor,bumpAmountMinor};
}

export function normalizePulsefy(notice) {
  if (!notice || typeof notice.event!=='string') throw Error('envelope');
  const {event,payload,timestamp} = notice;
  const sourceStatus = statuses.get(event);
  if (!sourceStatus || payload?.test===true) return [];
  const {order,product,tracking,payment,customer,paidAt} = payload ?? {};
  if (order?.status!==sourceStatus) throw Error('order_status');
  // Keep the existing laboratory's fixture-only guard on order IDs.
  if (typeof order.id!=='string' || !/^FIXTURE-[A-Za-z0-9_.-]{1,120}$/.test(order.id)) {
    throw Error('fictional_orders_only');
  }
  if (!Number.isSafeInteger(product?.id) || product.id<=0) throw Error('product_id');
  if (typeof order.currency!=='string' || !/^[A-Z]{3}$/.test(order.currency)) throw Error('currency');
  const approved = sourceStatus==='completed';
  const amountMinor = minorUnits(order.amount);
  return [{
    platform:'pulsefy',orderId:order.id,event,status:approved?'approved':'refunded',
    amountMinor,currency:order.currency,productId:String(product.id),productName:asText(product.name),
    paymentMethod:asText(payment?.method),customerName:asText(customer?.name),
    utm:Object.fromEntries(utmKeys.flatMap(key => {
      const value = asText(tracking?.[key]);
      return value===null ? [] : [[key,value]];
    })),
    sid:sessionId(tracking?.sck),fbclid:asText(tracking?.fbclid,500),
    at:eventTime(approved?paidAt:timestamp),
    notification:createHash('sha256').update(JSON.stringify([order.id,event])).digest('hex'),
    refundMinor:null,reviewReason:null,fullRefund:!approved,
    ...(approved ? bumpBreakdown(payload,amountMinor,order.currency) : {})
  }];
}
