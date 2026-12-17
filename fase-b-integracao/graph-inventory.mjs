import {writeFile} from 'node:fs/promises';

const token = process.env.META_SYSTEM_TOKEN_RASTREADOR?.trim();
if (!token || /[\r\n]/.test(token)) throw Error('credencial indisponível');

async function rows(path, parameters) {
  const url = new URL('https://graph.facebook.com/v26.0/' + path);
  for (const [key,value] of Object.entries(parameters)) url.searchParams.set(key,value);
  const result = [];
  const cursors = new Set();
  while (true) {
    const response = await fetch(url, {headers:{Authorization:'Bearer '+token}, redirect:'error',signal:AbortSignal.timeout(15000)});
    const data = await response.json();
    if (!response.ok) throw Error('Graph HTTP '+response.status+' / código '+Number(data.error?.code));
    if (!Array.isArray(data.data)) return data;
    result.push(...data.data);
    if (!data.paging?.next) return result;
    const cursor=data.paging.cursors?.after;
    if (typeof cursor!=='string' || !cursor || cursors.has(cursor) || cursors.size>=99) throw Error('paginação inválida');
    cursors.add(cursor);
    url.searchParams.set('after',cursor);
  }
}

try {
  const [user,permissions,accounts] = await Promise.all([
    rows('me',{fields:'id,name'}), rows('me/permissions',{}).catch(()=>[]),
    rows('me/adaccounts',{fields:'id,name,account_status,currency,timezone_name,business{id,name}',limit:'100'})
  ]);
  const pixels = new Map();
  const failures = [];
  for (const account of accounts) {
    if (!/^act_\d+$/.test(account.id)) throw Error('identificador inválido');
    const list = await rows(account.id+'/adspixels',{fields:'id,name',limit:'100'}).catch(error=>{
      failures.push({account:account.id,error:error.message});return [];
    });
    for (const {id,name} of list) {
      if (!pixels.has(id)) pixels.set(id,{id,name,accounts:[]});
      pixels.get(id).accounts.push(account.id);
    }
  }
  await writeFile(new URL('./evidence/graph-inventory.json',import.meta.url),JSON.stringify({
    checkedAt:new Date().toISOString(), user:{id:user.id,name:user.name},
    permissions:permissions.map(({permission,status})=>({permission,status})),
    accounts:accounts.map(({id,name,account_status,currency,timezone_name,business})=>({id,name,status:account_status,currency,timezone_name,business})),
    pixels:[...pixels.values()],failures
  },null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify({accounts:accounts.length,active:accounts.filter(x=>x.account_status===1).length,pixels:pixels.size,pixelReadFailures:failures.length}));
} catch (error) {
  console.error('Inventário Meta: '+(error.cause?.code ?? error.message));
  process.exitCode=1;
}
