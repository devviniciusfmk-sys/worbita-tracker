import {rename,writeFile} from 'node:fs/promises';

const token = process.env.META_SYSTEM_TOKEN_RASTREADOR?.trim();
if (!token || /[\r\n]/.test(token)) throw Error('credencial indisponível');

const checkedAt = new Date();
const period = {since:'2026-12-01',until:'2026-12-07'};
const issues = [];
const accountFields = 'id,name,business{id,name},currency,timezone_name,account_status,disable_reason,balance,amount_spent,spend_cap';
const pixelDetails = 'id,name,last_fired_time,is_unavailable,owner_business{id,name}';
const statusLabels = {1:'Ativa',2:'Desativada',3:'Pagamento pendente',7:'Em análise de risco',
  8:'Aguardando liquidação',9:'Em período de tolerância',100:'Encerramento pendente',101:'Encerrada'};
const reasonLabels = {0:'Nenhum informado',1:'Política de integridade de anúncios',2:'Revisão de propriedade intelectual',
  3:'Risco de pagamento',4:'Conta suspensa',5:'Revisão de anúncios',6:'Revisão de integridade comercial',
  7:'Encerramento permanente',8:'Conta de revenda sem uso',9:'Conta sem uso',
  10:'Conta de anúncios guarda-chuva',11:'Política de integridade da BM',12:'Conta com informações incorretas',
  13:'Revisão de entidade jurídica',14:'Revisão de contexto',15:'Conta comprometida'};

function decimalMinor(value) {
  return /^\d+(\.\d{1,2})?$/.test(value) ? Math.round(Number(value)*100) : null;
}

async function graph(path, parameters) {
  if(!/^(?:me\/adaccounts|act_\d+(?:\/(?:ads|insights|adspixels))?|\d+(?:\/(?:owned_pixels|client_pixels))?)$/.test(path)) {
    throw Error('recurso fora do escopo');
  }
  const url = new URL('https://graph.facebook.com/v26.0/' + path);
  for (const [key,value] of Object.entries(parameters)) url.searchParams.set(key,value);
  const combined = [];
  const cursors = new Set();
  while (true) {
    const response = await fetch(url,{method:'GET',headers:{Authorization:'Bearer '+token},
      redirect:'error',signal:AbortSignal.timeout(20000)});
    const json = await response.json();
    if (!response.ok || json.error) {
      throw Error('HTTP '+response.status+' / Graph '+Number(json.error?.code)+' / '+(Number(json.error?.error_subcode)||'—'));
    }
    if (!Array.isArray(json.data)) return json;
    combined.push(...json.data);
    if (!json.paging?.next) return combined;
    const cursor = json.paging.cursors?.after;
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || cursors.size>=149) throw Error('paginação incompleta');
    cursors.add(cursor);
    url.searchParams.set('after',cursor);
  }
}

async function attempt(resource,run) {
  try { return await run(); }
  catch (error) {
    const message = /^HTTP \d+ \/ Graph \d+ \/ [\d—]+$/.test(error.message)?error.message:'Consulta não concluída';
    issues.push({resource,message});
    return null;
  }
}
const collection = {fields:'id,name',limit:'100'};
const pixelReads = new Map();

async function readPixel(id) {
  const exact = await attempt('pixel:'+id,()=>graph(id,{fields:pixelDetails}));
  if(exact) return exact;
  const fallback=await attempt('pixel básico:'+id,()=>graph(id,{fields:'id,name,last_fired_time,is_unavailable'}));
  return fallback ?? {};
}

function calendarDay(at,timezone) {
  const format=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'});
  return format.format(at);
}
async function spend(account,scope) {
  const data = await graph(account+'/insights',{...scope,level:'account',time_increment:'1',
    fields:'date_start,account_currency,spend',limit:'500'});
  return data.map(({date_start,account_currency,spend})=>{
    const amount=decimalMinor(spend);
    if(amount===null || !/^\d{4}-\d{2}-\d{2}$/.test(date_start)) throw Error('formato de gastos inválido');
    return {date:date_start,currency:account_currency,spendMinor:amount};
  });
}
const lastSpendDate = rows => rows?.filter(row=>row.spendMinor>0).map(row=>row.date).sort().at(-1)??null;

async function accountOverview(account) {
  const id = account.id;
  const today = calendarDay(checkedAt,account.timezone_name);
  const yesterday = calendarDay(new Date(checkedAt.getTime()-86400000),account.timezone_name);
  const [ads,weekly,linkedPixels] = await Promise.all([
    attempt('anúncios:'+id,()=>graph(id+'/ads',{fields:'id,effective_status',effective_status:'["ACTIVE"]',limit:'500'})),
    attempt('gastos 01–07/12:'+id,()=>spend(id,{time_range:JSON.stringify(period)})),
    attempt('Pixels da conta:'+id,()=>graph(id+'/adspixels',collection))
  ]);
  const overlaps = today <= period.until && yesterday >= period.since;
  const recent = overlaps ? weekly?.filter(row=>row.date===today||row.date===yesterday)??null :
    await attempt('gastos recentes:'+id,()=>spend(id,{time_range:JSON.stringify({since:yesterday,until:today})}));
  const recentSpend = recent?.reduce((total,row)=>total+row.spendMinor,0)??null;
  const activeAds = ads===null?null:new Set(ads.filter(row=>row.effective_status==='ACTIVE').map(row=>row.id)).size;
  const status=Number(account.account_status);
  const reason=account.disable_reason==null?null:Number(account.disable_reason);
  let group='indeterminado';
  if((Number.isInteger(status)&&status!==1)||(reason!==null&&reason>0)) group='bloqueada';
  else if(status===1 && (activeAds>0 || recentSpend>0)) group='rodando';
  else if(status===1 && activeAds===0 && recentSpend===0) group='parada';
  let latest=lastSpendDate(recent)??lastSpendDate(weekly);
  let lastSpendCheck='período consultado';
  if(group==='parada'){
    if(latest===null){
      const history=await attempt('histórico de gastos:'+id,()=>spend(id,{date_preset:'maximum'}));
      latest=lastSpendDate(history);
      lastSpendCheck=history===null?'Histórico indisponível':latest?'Histórico máximo da Meta':'Nenhum gasto no histórico disponível';
    }else lastSpendCheck='Período consultado';
  }
  return {
    name:account.name,act_id:id,business:account.business??null,currency:account.currency??null,
    timezone:account.timezone_name??null,account_status:status,account_status_label:statusLabels[status]??'Estado '+status,
    disable_reason:reason,disable_reason_label:reason===null?'Não informado pela Meta':reasonLabels[reason]??'Motivo '+reason,
    balance:account.balance??null,amount_spent:account.amount_spent??null,spend_cap:account.spend_cap??null,
    active_ads:activeAds,spend_2026_12_01_to_07_minor:weekly?.reduce((total,row)=>total+row.spendMinor,0)??null,
    daily_spend:weekly,recent_spend_minor:recentSpend,recent_dates:[yesterday,today],
    last_spend_date:latest,last_spend_check:lastSpendCheck,group,
    pixel_ids:linkedPixels?.map(row=>row.id)??null,linkedPixels
  };
}

async function pixelsForBusiness(business) {
  const read=edge=>attempt('BM '+business.id+'/'+edge,()=>graph(business.id+'/'+edge,collection));
  const [owned,client]=await Promise.all([read('owned_pixels'),read('client_pixels')]);
  return {id:business.id,name:business.name,owned_pixel_ids:owned?.map(row=>row.id)??null,
    client_pixel_ids:client?.map(row=>row.id)??null,owned:owned??[],client:client??[]};
}

try {
  let raw=await attempt('inventário de contas expandido',()=>graph('me/adaccounts',{fields:accountFields,limit:'100'}));
  if(raw===null){
    const base=await graph('me/adaccounts',{fields:'id,name,business{id,name},currency,timezone_name,account_status',limit:'100'});
    raw=await Promise.all(base.map(async account=>({
      ...account,...(await attempt('metadados:'+account.id,()=>graph(account.id,{fields:accountFields}))??{})
    })));
  }
  const businesses = new Map(raw.filter(a=>a.business?.id).map(a=>[a.business.id,a.business]));
  const [accounts,businessLists] = await Promise.all([
    Promise.all(raw.map(accountOverview)),
    Promise.all([...businesses.values()].map(pixelsForBusiness))
  ]);
  const pixelIndex = new Map();
  function pixel(row){
    if(!/^\d+$/.test(row.id)) throw Error('identificador de Pixel inválido');
    if(!pixelIndex.has(row.id)) pixelIndex.set(row.id,{id:row.id,name:row.name,account_ids:[],businesses:[]});
    return pixelIndex.get(row.id);
  }
  for(const account of accounts){
    for(const row of account.linkedPixels??[]) pixel(row).account_ids.push(account.act_id);
    delete account.linkedPixels;
  }
  for(const business of businessLists){
    for(const type of ['owned','client']){
      for(const row of business[type]){
        pixel(row).businesses.push({id:business.id,name:business.name,relationship:type});
      }
      delete business[type];
    }
  }
  const all = [...pixelIndex.values()];
  // Keep concurrent Graph requests bounded while resolving Pixel metadata.
  for(let offset=0;offset<all.length;offset+=8){
    await Promise.all(all.slice(offset,offset+8).map(async row=>pixelReads.set(row.id,await readPixel(row.id))));
  }
  for(const row of all){
    const details=pixelReads.get(row.id);
    const fired=details.last_fired_time??null;
    const timestamp=typeof fired==='number'||/^\d{10}$/.test(fired)?Number(fired)*1000:Date.parse(fired);
    const available=typeof details.is_unavailable==='boolean'?!details.is_unavailable:null;
    Object.assign(row,{last_fired_time:fired,available,owner_business:details.owner_business??null,
      inactive_7d:Number.isFinite(timestamp)?checkedAt.getTime()-timestamp>7*86400000:null,
      candidate_for_test:Number.isFinite(timestamp)&&checkedAt.getTime()-timestamp>7*86400000&&available===true});
  }
  const report={source:'Meta Graph API v26.0 · somente GET',checked_at:checkedAt.toISOString(),
    completed_at:new Date().toISOString(),period,
    money_notes:{billing:'balance, amount_spent e spend_cap são valores brutos da Meta em unidade monetária mínima.',
      insights:'Gastos são convertidos para a unidade monetária mínima; somar apenas valores da mesma moeda.'},
    accounts,businesses:businessLists,pixels:all,issues};
  const safe=JSON.stringify(report,null,2)+'\n';
  if(safe.includes(token)) throw Error('credencial recusada no resultado');
  const path=new URL('./evidence/contas-e-pixels-20261207.json',import.meta.url);
  const temp=new URL(path.href+'.'+process.pid+'.tmp');
  await writeFile(temp,safe,{mode:0o600,flag:'wx'});
  await rename(temp,path);
  console.log(JSON.stringify({accounts:accounts.length,pixels:all.length,issues:issues.length,
    groups:Object.fromEntries(['rodando','parada','bloqueada','indeterminado'].map(group=>[group,accounts.filter(a=>a.group===group).length])),
    candidates:all.filter(p=>p.candidate_for_test).length}));
} catch {
  console.error('A leitura das contas ou a gravação do inventário não foi concluída.');
  process.exitCode=1;
}
