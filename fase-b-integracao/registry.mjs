import {constants} from 'node:fs';
import {open, readFile, realpath} from 'node:fs/promises';
import {randomBytes, randomUUID} from 'node:crypto';
import {domainToASCII} from 'node:url';
import {join} from 'node:path';
import {initDB} from '../fase1/local/db.mjs';

export const secretRoot = '/etc/worbita/fase-b';
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const numeric = /^\d{5,30}$/;
const externalId = /^[\w.#:-]{1,160}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const platforms = ['hotmart', 'cakto', 'kirvano', 'pulsefy'];
const validName = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
const valid = (pattern, value) => typeof value === 'string' && pattern.test(value);

export async function openRegistry(dataPath) {
  const db = await initDB(dataPath,{seedFixtures:false});
  const {rows:[{orders}]} = await db.query("select to_regclass('public.orders') as orders");
  if (!orders) await db.exec(await readFile(new URL('../fase2/migrations/001_sales.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../fase3/migrations/002_meta_test_queue.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
  return db;
}

export function readSecretAt(root = secretRoot) {
  return async path => {
    if (typeof path !== 'string' || !path.startsWith(root + '/') || await realpath(path) !== path) throw Error('secret_path');
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || (stat.mode & 0o7777) !== 0o600 || stat.uid !== process.getuid() || stat.size > 8192) throw Error('secret_permissions');
      const value = (await file.readFile('utf8')).trim();
      if (!value || /[\0\r\n]/.test(value)) throw Error('secret_format');
      return value;
    } finally { await file.close(); }
  };
}

function validDomain(value) {
  if (typeof value !== 'string') return false;
  const ascii=domainToASCII(value.trim().replace(/^https?:\/\//i,'').replace(/\/$/, '').toLowerCase());
  return !!ascii && ascii.length<=253 && ascii.split('.').length>=2 && ascii.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x));
}

async function createSite(db,owner,input) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['name','domain'].includes(k))||!validName(input.name)||!validDomain(input.domain)) throw Error('invalid_site');
  const domain=domainToASCII(input.domain.trim().replace(/^https?:\/\//i,'').replace(/\/$/,'').toLowerCase());
  const origin='https://'+domain;
  return db.query(`insert into public.sites(id,owner_id,name,domain,site_key,allowed_origins)
    values($1,$2,$3,$4,$5,$6) returning id,name,domain,site_key`,[randomUUID(),owner,input.name.trim(),domain,randomBytes(24).toString('base64url'),[origin]]).then(r=>r.rows[0]);
}

const specs = {
  bms: {
    columns: ['id','name','token_file'],
    check: x => valid(slug,x.id) && validName(x.name)
  },
  pixels: {
    columns: ['id','bm_id','test_event_code'],
    check: x => valid(numeric,x.id) && valid(slug,x.bm_id) && (x.test_event_code===''||x.test_event_code==null||valid(/^TEST[A-Za-z0-9_-]{1,60}$/,x.test_event_code))
  },
  ad_accounts: {
    columns: ['id','bm_id'],
    check: x => valid(/^act_\d{5,30}$/,x.id) && valid(slug,x.bm_id)
  },
  checkouts: {
    columns: ['id','platform','secret_file'],
    check: x => valid(slug,x.id) && platforms.includes(x.platform)
  },
  products: {
    columns: ['id','name','site_id','platform_product_id','checkout_id','pixel_id','ad_account_id','bm_id'],
    check: x => valid(slug,x.id) && validName(x.name) && valid(uuid,x.site_id) && valid(externalId,x.platform_product_id) &&
      valid(slug,x.checkout_id) && valid(numeric,x.pixel_id) && valid(/^act_\d{5,30}$/,x.ad_account_id) && valid(slug,x.bm_id)
  }
};

export async function register(db,resource,input,owner) {
  if(!valid(uuid,owner)) throw Error('identity');
  if(resource==='sites') return createSite(db,owner,input);
  if(!Object.hasOwn(specs,resource)||!input||typeof input!=='object'||Array.isArray(input)) throw Error('invalid_registration');
  const {columns,check}=specs[resource];
  const allowed=resource==='products'?[...columns,'campaign_ids']:columns;
  if(Object.keys(input).some(key=>!allowed.includes(key))||!check(input)) throw Error('invalid_registration');
  const campaigns=input.campaign_ids??[];
  if(!Array.isArray(campaigns)||campaigns.length>100||campaigns.some(id=>!valid(numeric,id))||new Set(campaigns).size!==campaigns.length) throw Error('invalid_campaigns');
  const values={...input,owner_id:owner};
  if(resource==='bms') values.token_file=join(secretRoot,'bm',owner,input.id+'.token');
  if(resource==='checkouts') values.secret_file=join(secretRoot,'checkout',owner,input.platform+'-'+input.id+'.secret');
  return db.transaction(async tx=>{
    const bms=(await tx.query('select id from worbita_b.bms where owner_id=$1',[owner])).rows.map(r=>r.id);
    const pixels=(await tx.query('select id,bm_id from worbita_b.pixels where owner_id=$1',[owner])).rows;
    const accounts=(await tx.query('select id,bm_id from worbita_b.ad_accounts where owner_id=$1',[owner])).rows;
    const checkouts=(await tx.query('select id from worbita_b.checkouts where owner_id=$1',[owner])).rows.map(r=>r.id);
    const sites=(await tx.query('select id from public.sites where owner_id=$1',[owner])).rows.map(r=>r.id);
    if(resource==='pixels'&&!bms.includes(input.bm_id)) throw Error('invalid_registration');
    if(resource==='ad_accounts'&&!bms.includes(input.bm_id)) throw Error('invalid_registration');
    if(resource==='products'&&(!sites.includes(input.site_id)||!checkouts.includes(input.checkout_id)||
      !pixels.some(x=>x.id===input.pixel_id&&x.bm_id===input.bm_id)||!accounts.some(x=>x.id===input.ad_account_id&&x.bm_id===input.bm_id))) throw Error('invalid_registration');
    const fields=['owner_id',...columns];
    const row=(await tx.query(`insert into worbita_b.${resource} (${fields.join(',')}) values (${fields.map((_,i)=>'$'+(i+1)).join(',')}) returning *`,[owner,...columns.map(c=>values[c])])).rows[0];
    for(const campaignId of campaigns) await tx.query('insert into worbita_b.campaigns(owner_id,account_id,campaign_id,product_id) values($1,$2,$3,$4)',[owner,input.ad_account_id,campaignId,input.id]);
    return row;
  });
}

export async function getRegistry(db,owner) {
  if(!valid(uuid,owner)) throw Error('identity');
  const result={};
  for(const table of Object.keys(specs)) {
    const fields=table==='bms'?'id,name,(token_file is not null) as credential_pending':
      table==='checkouts'?'id,platform,(secret_file is not null) as credential_pending':
      table==='pixels'?'id,bm_id,(test_event_code is not null) as has_test_event_code':'*';
    result[table]=(await db.query(`select ${fields} from worbita_b.${table} where owner_id=$1 order by id`,[owner])).rows;
  }
  result.sites=(await db.query('select id,name,domain from public.sites where owner_id=$1 order by name',[owner])).rows;
  result.campaigns=(await db.query('select account_id,campaign_id,product_id from worbita_b.campaigns where owner_id=$1 order by account_id,campaign_id',[owner])).rows;
  return result;
}
