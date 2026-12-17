// Pure request preparation only. Phase A never reads tokens or invokes fetch.
export function insightsRequest({accountId,from,to,version='v26.0'}){
 if(!/^\d+$/.test(accountId)||!/^v\d+\.0$/.test(version)||!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)throw Error('insights_parameters');
 const u=new URL(`https://graph.facebook.com/${version}/act_${accountId}/insights`);
 u.searchParams.set('level','campaign');u.searchParams.set('time_increment','1');u.searchParams.set('fields','date_start,date_stop,campaign_id,campaign_name,account_currency,spend');u.searchParams.set('time_range',JSON.stringify({since:from,until:to}));
 return {method:'GET',url:u.toString(),requiredPermission:'ads_read',auth:'Authorization header supplied only after Phase B approval',networkEnabled:false};
}
export function spendMetrics(spendMinor,purchases,revenueMinor){
 if(spendMinor===null)return {spendMinor:null,cpaMinor:null,roas:null};
 if(!Number.isSafeInteger(spendMinor)||spendMinor<0||!Number.isSafeInteger(purchases)||purchases<0||!Number.isSafeInteger(revenueMinor))throw Error('metrics');
 return {spendMinor,cpaMinor:purchases?spendMinor/purchases:null,roas:spendMinor?revenueMinor/spendMinor:null};
}
export function parseInsight(row){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(row.date_start)||row.date_start!==row.date_stop||!/^\d+$/.test(row.campaign_id)||! /^[A-Z]{3}$/.test(row.account_currency)||!/^\d+(\.\d{1,2})?$/.test(row.spend))throw Error('insight');
 const spendMinor=Math.round(Number(row.spend)*100);if(!Number.isSafeInteger(spendMinor))throw Error('spend');
 return {date:row.date_start,campaign_id:row.campaign_id,campaign_name:String(row.campaign_name).slice(0,200),currency:row.account_currency,spendMinor};
}
export function awaitingConnection(){return {status:'awaiting_connection',label:'aguardando conexão',rows:[],...spendMetrics(null,0,0)};}
// No campaign-name guessing: UTM campaign must carry the exact campaign ID.
export function dailyMetrics(rows,orders){return rows.map(r=>{
 const sales=orders.filter(o=>o.currency===r.currency&&o.utm?.utm_campaign===r.campaign_id&&new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(o.approved_at))===r.date);
 const purchases=sales.length,revenueMinor=sales.reduce((n,o)=>n+Number(o.amount_minor)-Number(o.refunded_minor),0);
 return {...r,purchases,revenueMinor,...spendMetrics(r.spendMinor,purchases,revenueMinor)};
});}
export async function storeFixtureInsights(db,site,insights){
 // Explicit synthetic importer. A live importer is gated by Phase B and must
 // validate account ownership/timezone/currency and follow pagination server-side.
 const rows=insights.map(parseInsight);
 await db.transaction(async tx=>{for(const r of rows)await tx.query(`insert into ad_spend_daily(site_id,date,campaign_id,campaign_name,currency,spend_minor) values($1,$2,$3,$4,$5,$6) on conflict(site_id,date,campaign_id,currency) do update set spend_minor=excluded.spend_minor,campaign_name=excluded.campaign_name`,[site,r.date,r.campaign_id,r.campaign_name,r.currency,r.spendMinor]);});
 return rows;
}
