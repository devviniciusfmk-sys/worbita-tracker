import {test} from 'node:test';import assert from 'node:assert/strict';import {writeFile} from 'node:fs/promises';
const origin='http://127.0.0.1:19361';
async function login(user,password='fixture-'+user+'-only',requestOrigin=origin){const r=await fetch(origin+'/login',{method:'POST',headers:{origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify({user,password})});return {r,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
await test('HTTP: sessão obrigatória, senha inválida e origem externa recusadas',async()=>{assert.equal((await fetch(origin+'/api/dashboard')).status,401);assert.equal((await login('aurora','errada')).r.status,401);assert.equal((await login('aurora','fixture-aurora-only','https://external.invalid')).r.status,403);});
await test('HTTP: senha da outra conta recusada',async()=>{assert.equal((await login('aurora','fixture-horizonte-only')).r.status,401);assert.equal((await login('horizonte','fixture-aurora-only')).r.status,401);});
await test('HTTP: duas contas, troca de filtro e identidade não controlável por query',async()=>{
 const a=await login('aurora'),b=await login('horizonte');assert.equal(a.r.status,200);assert.equal(b.r.status,200);assert.match(a.r.headers.get('set-cookie'),/HttpOnly/);assert.match(a.r.headers.get('set-cookie'),/SameSite=Strict/);
 const read=async(cookie,path='/api/dashboard')=>{const r=await fetch(origin+path,{headers:{cookie}});return {status:r.status,data:await r.json()};};
 const sa=await read(a.cookie),sb=await read(b.cookie);assert.equal(sa.status,200);assert.equal(sb.status,200);assert.equal(sa.data.orders.length,3);assert.equal(sb.data.orders.length,3);assert(sa.data.orders.every(o=>o.customer_name==='Cliente Aurora Fictício'));assert(sb.data.orders.every(o=>o.customer_name==='Cliente Horizonte Fictício'));
 assert.equal((await read(a.cookie,'/api/dashboard?site='+sb.data.sites[0].id)).status,403);
 assert((await read(a.cookie,'/api/dashboard?owner='+sb.data.sites[0].id+'&user=horizonte')).data.orders.every(o=>o.customer_name==='Cliente Aurora Fictício'));
 assert.equal((await read(a.cookie,'/api/dashboard?from=2026-02-30&to=2026-03-01')).status,400);
 assert.equal(sa.data.spend.spendMinor,null);assert.equal(sa.data.spend.label,'aguardando conexão');
 assert.equal(sa.data.money[0].grossMinor,10970);assert.equal(sa.data.money[0].refundMinor,3990);assert.equal(sa.data.money[0].netFlowMinor,6980);
 const logout=await fetch(origin+'/logout',{method:'POST',headers:{cookie:a.cookie,origin}});assert.equal(logout.status,200);assert.equal((await read(a.cookie)).status,401);
 await writeFile(new URL('../evidence/http-two-accounts.json',import.meta.url),JSON.stringify({fictional:true,a:sa.data,b:sb.data,unauthorizedOtherSite:403,loggedOutStatus:401},null,2));
});
