import {randomBytes,scryptSync} from 'node:crypto';
import {readFile,rename,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {accountSpendSummary,syncInsights} from './insights.mjs';
import {getRegistry,openRegistry,register} from './registry.mjs';

const [directory,from,to] = process.argv.slice(2);
const token = process.env.META_SYSTEM_TOKEN_RASTREADOR?.trim();
if (!directory || !token || /[\r\n]/.test(token)) throw Error('configuração da prévia ausente');
const inventory = JSON.parse(await readFile(new URL('./evidence/graph-inventory.json',import.meta.url)));
const owner = '00000000-0000-4000-8000-0000000000c1';
const other = '00000000-0000-4000-8000-0000000000c2';
const db = await openRegistry(join(directory,'db'));
try {
  const active = inventory.accounts.filter(row=>row.status===1);
  const settings = await getRegistry(db,owner);
  const bms = new Map(settings.bms.map(bm=>[bm.id,bm]));
  for (const account of active) {
    if (!/^\d+$/.test(account.business?.id)) throw Error('BM não confirmada');
    const bm = 'bm-'+account.business.id;
    if (!bms.has(bm)) {
      await register(db,'bms',{id:bm,name:account.business.name},owner);
      bms.set(bm,true);
    }
    if (!settings.ad_accounts.some(row=>row.id===account.id)) {
      await register(db,'ad_accounts',{id:account.id,bm_id:bm},owner);
    }
    if (typeof account.name==='string' && account.name.trim()) {
      await db.query('update worbita_b.ad_accounts set name=$1 where owner_id=$2 and id=$3',[account.name.trim(),owner,account.id]);
    }
  }
  const allowed = new Set(active.map(a=>a.id));
  const fetchImpl = (input,options)=>{
    const url = new URL(input);
    const match = /^\/v26\.0\/(act_\d+)(?:\/insights)?$/.exec(url.pathname);
    if (url.origin!=='https://graph.facebook.com' || !allowed.has(match?.[1]) ||
        options.method!=='GET' || url.searchParams.has('access_token')) throw Error('consulta fora do escopo');
    return fetch(input,options);
  };
  async function accountReference(id,currency) {
    const url = new URL('https://graph.facebook.com/v26.0/'+id+'/insights');
    url.search = new URLSearchParams({level:'account',time_increment:'1',limit:'250',
      fields:'date_start,date_stop,account_currency,spend',time_range:JSON.stringify({since:from,until:to})});
    const dates = new Set();
    const cursors = new Set();
    let total = 0;
    while (true) {
      const response = await fetchImpl(url,{method:'GET',headers:{Authorization:'Bearer '+token},
        redirect:'error',signal:AbortSignal.timeout(8000)});
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.data)) throw Error('leitura por conta indisponível');
      for (const row of result.data) {
        if (row.account_currency!==currency || row.date_start!==row.date_stop ||
          row.date_start<from || row.date_start>to || dates.has(row.date_start) ||
          !/^\d+(\.\d{1,2})?$/.test(row.spend)) throw Error('linha fora do escopo');
        dates.add(row.date_start);
        total+=Math.round(Number(row.spend)*100);
      }
      if (!result.paging?.next) return {dates:dates.size,spendMinor:total};
      const cursor=result.paging?.cursors?.after;
      if(typeof cursor!=='string'||!cursor||cursor.length>2048||cursors.has(cursor)||cursors.size>=99) throw Error('paginação inválida');
      cursors.add(cursor);
      url.searchParams.set('after',cursor);
    }
  }

  let result;
  for(let attempt=1;attempt<=3;attempt++){
    const startedAt=new Date().toISOString();
    await syncInsights(db,{owner,from,to,readSecret:()=>token,fetchImpl});
    const rows=await accountSpendSummary(db,{owner,from,to});
    assert.equal(rows.length,allowed.size);
    assert.ok(rows.every(row=>row.state==='ok'&&allowed.has(row.id)));
    const reference=await Promise.all(rows.map(row=>accountReference(row.id,row.currency)));
    const comparison=rows.map((row,index)=>({
      id:row.id,currency:row.currency,spendMinor:row.spendMinor,accountSpendMinor:reference[index].spendMinor,
      accountDays:reference[index].dates,campaignDays:row.campaignDays,checkedAt:row.checkedAt
    }));
    if(comparison.every(row=>row.spendMinor===row.accountSpendMinor)){
      result={from,to,startedAt,readAt:rows.map(row=>row.checkedAt).sort().at(-1),reconciledAt:new Date().toISOString(),rows,comparison};
      break;
    }
  }
  if(!result)throw Error('Os gastos variaram entre as duas leituras em três tentativas');
  const totalsByCurrency = {};
  for(const row of result.rows)totalsByCurrency[row.currency]=(totalsByCurrency[row.currency]??0)+row.spendMinor;
  const reconciliation={from,to,startedAt:result.startedAt,readAt:result.readAt,reconciledAt:result.reconciledAt,
    method:'Comparação por conta entre nível conta da Meta e a soma por campanha persistida, usada no painel.',
    totalsByCurrency,accounts:result.comparison};
  for (const [name,data] of [['insights.json',{from,to,rows:result.rows}],['reconciliacao.json',reconciliation]]) {
    const dest=new URL('./evidence/'+name,import.meta.url);
    const temp=new URL(dest.href+'.'+process.pid+'.tmp');
    await writeFile(temp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
    await rename(temp,dest);
  }
  const password = process.env.PREVIEW_PASSWORD || 'troque-esta-senha';
  const accounts = [['previa@example.test',owner],['isolamento@example.test',other]].map(([user,owner])=>{
    const salt = randomBytes(32).toString('hex');
    return {user,owner,salt,hash:scryptSync(password,salt,32).toString('hex')};
  });
  await writeFile(join(directory,'accounts.json'),JSON.stringify(accounts),{mode:0o600,flag:'wx'}).catch(error=>{
    if(error.code!=='EEXIST')throw error;
  });
  console.log(JSON.stringify({totalsByCurrency,readAt:result.readAt,reconciledAt:result.reconciledAt}));
} finally { await db.close(); }
