import {insightsRequest,parseInsight,spendMetrics} from '../fase-a/src/spend.mjs';
import {interval} from '../fase3/src/model.mjs';

export const timezone = 'America/Sao_Paulo';
const accountCalendar = timeZone => new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
const testCurrency = value => typeof value === 'string' && /^[A-Z]{3}$/.test(value);

async function graphGet(fetchImpl, url, token) {
  const response = await fetchImpl(url.toString(),{method:'GET',redirect:'error',
    headers:{Authorization:'Bearer ' + token},signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw Error('insights_unavailable');
  return response.json();
}

async function accountReport(account, from, to, {readSecret,fetchImpl,version}) {
  const settings = insightsRequest({accountId:account.id.slice(4),from,to,version});
  const url = new URL(settings.url);
  const metadataUrl = new URL(url.pathname.replace(/\/insights$/, ''),url.origin);
  metadataUrl.searchParams.set('fields','id,currency,timezone_name');
  const token = await readSecret(account.token_file);
  const metadata = await graphGet(fetchImpl,metadataUrl,token);
  if (metadata.id !== account.id || typeof metadata.timezone_name !== 'string' || !testCurrency(metadata.currency)) {
    throw Error('insights_account_scope');
  }
  accountCalendar(metadata.timezone_name);
  const byKey = new Map();
  const cursorSeen = new Set();
  url.searchParams.set('limit','250');
  for (let page=0; page<100; page++) {
    const result = await graphGet(fetchImpl,url,token);
    if (!Array.isArray(result.data)) throw Error('insights_rows_invalid');
    for (const record of result.data) {
      const row = parseInsight(record);
      const key = row.date + '/' + row.campaign_id;
      if (row.date < from || row.date > to || row.currency !== metadata.currency || byKey.has(key)) {
        throw Error('insights_row_scope');
      }
      byKey.set(key,row);
    }
    if (!result.paging?.next) return {rows:[...byKey.values()],currency:metadata.currency,timezone:metadata.timezone_name};
    // Use only the opaque cursor, and keep the request on the configured Graph endpoint.
    const cursor = result.paging?.cursors?.after;
    if (typeof cursor !== 'string' || !cursor || cursor.length>2048 || cursorSeen.has(cursor)) {
      throw Error('insights_pagination');
    }
    cursorSeen.add(cursor);
    url.searchParams.set('after',cursor);
  }
  throw Error('insights_page_limit');
}

export async function syncInsights(db,{owner,from,to,readSecret,fetchImpl,version='v26.0'}){
  if(typeof owner!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(owner)) throw Error('owner_required');
  interval(from,to);
  if (typeof fetchImpl !== 'function') throw Error('transport_required');
  const accounts = (await db.query(`select a.owner_id,a.id,b.token_file from worbita_b.ad_accounts a
    join worbita_b.bms b on b.owner_id=a.owner_id and b.id=a.bm_id
    where a.owner_id=$1 order by a.id`,[owner])).rows;
  for (const account of accounts) {
    let report;
    try { report = await accountReport(account,from,to,{readSecret,fetchImpl,version}); }
    catch { report = null; }
    await db.transaction(async tx => {
      if (report) {
        await tx.query('delete from worbita_b.spend where owner_id=$1 and account_id=$2 and day between $3 and $4',[owner,account.id,from,to]);
        for (const row of report.rows) {
          await tx.query(`insert into worbita_b.spend(owner_id,account_id,day,campaign_id,currency,spend_minor) values($1,$2,$3,$4,$5,$6)`,
            [owner,account.id,row.date,row.campaign_id,row.currency,row.spendMinor]);
        }
      }
      await tx.query(`insert into worbita_b.insights_runs(owner_id,account_id,date_from,date_to,state,currency,timezone_name)
        values($1,$2,$3,$4,$5,$6,$7) on conflict(owner_id,account_id,date_from,date_to) do update
        set state=excluded.state,currency=excluded.currency,timezone_name=excluded.timezone_name,checked_at=now()`,
        [owner,account.id,from,to,report ? 'ok' : 'unavailable',report?.currency ?? null,report?.timezone ?? null]);
    });
  }
}

export async function productMetrics(db,{owner,from,to,bm,account,product,site}){
  if(typeof owner!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(owner)) throw Error('owner_required');
  const [start,end] = interval(from,to);
  // Include boundary hours in other account timezones, then filter by their exact local date.
  const earliest = new Date(Date.parse(start)-86_400_000).toISOString();
  const latest = new Date(Date.parse(end)+86_400_000).toISOString();
  return db.transaction(async tx => {
    const products = (await tx.query(`select p.*,s.name as site_name,b.name as bm_name
      from worbita_b.products p join sites s on s.id=p.site_id and s.owner_id=p.owner_id
      join worbita_b.bms b on b.owner_id=p.owner_id and b.id=p.bm_id
      where p.owner_id=$1 order by p.name`,[owner])).rows.filter(p =>
      (!bm || p.bm_id===bm) && (!account || p.ad_account_id===account) &&
      (!product || p.id===product) && (!site || p.site_id===site));
    const jobs = (await tx.query(`select * from worbita_b.insights_runs where owner_id=$1 and date_from=$2 and date_to=$3
      order by account_id`,[owner,from,to])).rows;
    const campaignRows = (await tx.query(`select c.product_id,c.campaign_id from worbita_b.campaigns c where c.owner_id=$1`,[owner])).rows;
    const spends = (await tx.query(`select d.*,d.day::text as day_key,c.product_id from worbita_b.spend d
      left join worbita_b.campaigns c on c.owner_id=d.owner_id and d.account_id=c.account_id and d.campaign_id=c.campaign_id
      where d.owner_id=$1 and d.day between $2 and $3`,[owner,from,to])).rows;
    const orders = (await tx.query(`select q.product_id, o.approved_at,o.currency,o.amount_minor,o.refunded_minor,o.utm
      from worbita_b.purchases q join orders o on o.id=q.order_id
      where q.owner_id=$1 and o.approved_at >= $2 and o.approved_at < $3`,[owner,earliest,latest])).rows;
    const rows = products.flatMap(p => {
      const job = jobs.find(r => r.account_id===p.ad_account_id);
      const campaignIds = new Set(campaignRows.filter(x=>x.product_id===p.id).map(x=>x.campaign_id));
      const calendar = accountCalendar(job?.timezone_name ?? timezone);
      const productOrders = orders.filter(x=>{
        if (x.product_id!==p.id) return false;
        const localDay = calendar.format(new Date(x.approved_at));
        return localDay>=from && localDay<=to;
      });
      const productSpend = spends.filter(x=>x.product_id===p.id);
      const currencies = new Set(productOrders.map(x=>x.currency));
      if (job?.state==='ok') currencies.add(job.currency);
      if (!currencies.size) currencies.add(null);
      return [...currencies].map(currency => {
        const known = job?.state==='ok' && job.currency===currency && campaignIds.size>0;
        const lines = productSpend.filter(x=>x.currency===currency);
        const ordersOfCurrency = productOrders.filter(x=>x.currency===currency);
        const coveringDays = new Set(lines.map(x=>x.campaign_id+'/'+x.day_key));
        const attributed = ordersOfCurrency.filter(o=>coveringDays.has(o.utm?.utm_campaign+'/'+calendar.format(new Date(o.approved_at))));
        const net = attributed.reduce((sum,o)=>sum+Number(o.amount_minor)-Number(o.refunded_minor),0);
        const spend = known ? lines.reduce((sum,x)=>sum+Number(x.spend_minor),0) : null;
        return {product:p.name,productId:p.id,site:p.site_name,bm:p.bm_name,account:p.ad_account_id,currency,
          attributedOrders:known ? attributed.length : null,unattributedOrders:known ? ordersOfCurrency.length-attributed.length : ordersOfCurrency.length,
          revenueMinor:known ? net : null,...spendMetrics(spend,attributed.length,net),
          status:known ? 'ok' : campaignIds.size ? 'gasto_indisponivel' : 'campanha_sem_vinculo'};
      });
    });
    const timezones = [...new Set(jobs.map(x=>x.timezone_name).filter(Boolean))].sort();
    return {from,to,timezones,rows,accounts:jobs.map(x=>({id:x.account_id,state:x.state,checkedAt:x.checked_at})),
      unmappedCampaignCount:new Set(spends.filter(x=>!x.product_id && jobs.some(j=>j.account_id===x.account_id && j.state==='ok'))
        .map(x=>x.account_id+'/'+x.campaign_id)).size};
  });
}

export async function accountSpendSummary(db,{owner,from,to}) {
  interval(from,to);
  const {rows} = await db.query(`
    select a.id, a.name, r.state, r.currency, r.timezone_name, r.checked_at,
           case when r.state='ok' then coalesce(sum(s.spend_minor),0) end as spend_minor,
           count(s.campaign_id)::int as campaign_days
      from worbita_b.ad_accounts a
      left join worbita_b.insights_runs r on r.owner_id=a.owner_id and r.account_id=a.id
        and r.date_from=$2 and r.date_to=$3
      left join worbita_b.spend s on r.state='ok' and s.owner_id=r.owner_id and s.account_id=r.account_id
        and s.day between r.date_from and r.date_to and s.currency=r.currency
     where a.owner_id=$1
     group by a.id,a.name,r.state,r.currency,r.timezone_name,r.checked_at
     order by a.id
  `,[owner,from,to]);
  return rows.map(row=>({
    id:row.id, name:row.name, state:row.state??'pending', currency:row.currency,
    timezone:row.timezone_name, checkedAt:row.checked_at, campaignDays:row.campaign_days,
    spendMinor:row.spend_minor===null?null:Number(row.spend_minor)
  }));
}
