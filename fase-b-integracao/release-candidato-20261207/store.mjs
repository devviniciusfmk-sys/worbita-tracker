import {DatabaseSync} from 'node:sqlite';
import {digest, stableId} from './contracts.mjs';

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, integration TEXT NOT NULL, platform TEXT NOT NULL,
      notification TEXT NOT NULL, order_payload TEXT NOT NULL, state TEXT NOT NULL, received_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS charges (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, platform TEXT NOT NULL, primary_order TEXT NOT NULL,
      offer TEXT NOT NULL, value_minor INTEGER NOT NULL, currency TEXT NOT NULL, items TEXT NOT NULL,
      UNIQUE(account, platform, primary_order)
    );
    CREATE TABLE IF NOT EXISTS charge_items (
      account TEXT NOT NULL, platform TEXT NOT NULL, item TEXT NOT NULL,
      charge_id TEXT NOT NULL REFERENCES charges(id), PRIMARY KEY(account, platform, item)
    );
    CREATE TABLE IF NOT EXISTS consent (
      account TEXT NOT NULL, integration TEXT NOT NULL, platform TEXT NOT NULL, purchase TEXT NOT NULL,
      offer TEXT NOT NULL, pixel TEXT NOT NULL, email_hash TEXT NOT NULL, evidence TEXT NOT NULL,
      granted_at INTEGER NOT NULL, revoked_at INTEGER, PRIMARY KEY(account,integration,platform,purchase)
    );
    CREATE TABLE IF NOT EXISTS outbox (
      event_id TEXT PRIMARY KEY, charge_id TEXT NOT NULL UNIQUE REFERENCES charges(id),
      account TEXT NOT NULL, integration TEXT NOT NULL, offer TEXT NOT NULL, pixel TEXT NOT NULL,
      consent_evidence TEXT NOT NULL, event TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state='held_meta_disabled'), attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts=0)
    );
  `);
  return db;
}

function withoutMatching(items) {
  return items.map(({email, ...order}) => order);
}

function eligibility(db, route, primary, mapping, now) {
  const row = db.prepare(`SELECT evidence,email_hash FROM consent
    WHERE account=? AND integration=? AND platform=? AND purchase=? AND offer=? AND pixel=?
      AND granted_at <= ? AND (revoked_at IS NULL OR revoked_at > ?)`)
    .get(route.account, route.integration, route.platform, primary.id, primary.offer, mapping.pixel, primary.at, now);
  const email = typeof primary.email === 'string' ? primary.email.trim().toLowerCase() : '';
  const emailHash = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? digest(email) : null;
  return row?.evidence && emailHash && row.email_hash === emailHash ? {row, emailHash} : null;
}

export function record(db, route, notice, summary, now) {
  const {account, integration, platform} = route;
  const items = withoutMatching(notice.items);
  const projected = JSON.stringify({batch:notice.batch, items});
  const receipt = stableId([account, integration, platform, notice.notification, projected]);
  db.exec('BEGIN IMMEDIATE');
  try {
    const recordState = state => {
      db.prepare(`INSERT INTO receipts VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET state=excluded.state`)
        .run(receipt, account, integration, platform, notice.notification, projected, state, now);
      db.exec('COMMIT');
      return state;
    };
    if (summary.review) return recordState(summary.review);
    const {primary, mapping, value} = summary;
    if (primary.at > now + 300000) return recordState('data_de_aprovacao_futura');
    const charge = stableId([account, platform, primary.id]);
    const currency = primary.paid.currency;
    const canonical = JSON.stringify(items.map(({id, offer, product, ref, kind, parent, paid}) =>
      ({id, offer, product, ref, kind, parent, paid})));
    const existing = db.prepare('SELECT items FROM charges WHERE id=?').get(charge);
    if (existing && existing.items !== canonical) return recordState('composicao_conflitante');
    if (!existing) {
      const lookup = db.prepare('SELECT charge_id FROM charge_items WHERE account=? AND platform=? AND item=?');
      if (items.some(item => lookup.get(account, platform, item.id))) return recordState('item_em_outra_cobranca');
      db.prepare('INSERT INTO charges VALUES (?,?,?,?,?,?,?,?)')
        .run(charge, account, platform, primary.id, primary.offer, value, currency, canonical);
      const insert = db.prepare('INSERT INTO charge_items VALUES (?,?,?,?)');
      for (const item of items) insert.run(account, platform, item.id, charge);
    }
    const queued = db.prepare('SELECT pixel FROM outbox WHERE charge_id=?').get(charge);
    if (queued) return recordState(queued.pixel === mapping.pixel ? 'duplicado' : 'destino_conflitante');
    const grant = eligibility(db, route, primary, mapping, now);
    if (!grant) return recordState('sem_consentimento_verificado');
    const eventId = 'purchase_' + charge;
    const event = {
      event_name:'Purchase', event_id:eventId, event_time:Math.floor(primary.at / 1000),
      action_source:'website', event_source_url:mapping.sourceUrl, user_data:{em:[grant.emailHash]},
      custom_data:{order_id:primary.id, currency, value:value / primary.paid.scale,
        content_type:'product', contents:items.map(item => ({
          id:item.product, quantity:1, item_price:item.paid.minor / item.paid.scale
        }))}
    };
    db.prepare(`INSERT INTO outbox(event_id,charge_id,account,integration,offer,pixel,consent_evidence,event,state)
      VALUES (?,?,?,?,?,?,?,?,'held_meta_disabled')`)
      .run(eventId, charge, account, integration, primary.offer, mapping.pixel, grant.row.evidence, JSON.stringify(event));
    return recordState('na_fila_envio_desligado');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
