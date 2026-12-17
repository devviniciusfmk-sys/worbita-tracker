import {createServer} from 'node:http';
import {open,readFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {isIP} from 'node:net';
import {randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
import {openRegistry,getRegistry,register} from './registry.mjs';

import {accountSpendSummary} from './insights.mjs';

const port=Number(process.env.TRACKER_B_PORT||19587);
const dataPath=process.env.TRACKER_B_DATA;
const accountsPath=process.env.TRACKER_B_ACCOUNTS_FILE;
const expectedHost=process.env.TRACKER_B_PUBLIC_HOST||`127.0.0.1:${port}`;
const trustedProxyIp=process.env.TRACKER_B_TRUSTED_PROXY_IP||'';
if(!Number.isInteger(port)||port<1024||port>65535||!dataPath||!accountsPath) throw Error('production_config_required');
if(!expectedHost.startsWith('127.0.0.1:')&&!trustedProxyIp) throw Error('trusted_proxy_config_required');
const origin=expectedHost.startsWith('127.0.0.1:')?'http://'+expectedHost:'https://'+expectedHost;
const db=await openRegistry(dataPath);
const overviewOwner=process.env.TRACKER_B_META_OVERVIEW_OWNER;
const overviewPath=new URL('./evidence/contas-e-pixels-20261207.json',import.meta.url);


async function loadAccounts(path){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||(stat.mode&0o7777)!==0o600||stat.uid!==process.getuid()||stat.size>65536) throw Error('accounts_file_permissions');
    const rows=JSON.parse(await file.readFile('utf8'));
    if(!Array.isArray(rows)||!rows.length) throw Error('accounts_file_empty');
    const accounts=new Map();
    for(const a of rows){
      if(typeof a.user!=='string'||! /^[^\s@]{1,64}@[a-z0-9.-]{1,190}$/i.test(a.user)||! /^[0-9a-f-]{36}$/i.test(a.owner)||! /^[0-9a-f]{64}$/i.test(a.salt)||! /^[0-9a-f]{64}$/i.test(a.hash)) throw Error('accounts_file_invalid');
      const email=a.user.trim().toLowerCase();
      if(accounts.has(email)) throw Error('accounts_file_duplicate');
      accounts.set(email,{owner:a.owner.toLowerCase(),salt:a.salt,hash:Buffer.from(a.hash,'hex')});
    }
    return accounts;
  }finally{await file.close();}
}
const accounts=await loadAccounts(accountsPath);
const sessions=new Map(),attempts=new Map();
const dummySalt='e3438f1cd391f8951540fece5cc810e3e3438f1cd391f8951540fece5cc810e3';
const secure=origin.startsWith('https://');
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow, noarchive','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
const json=(res,status,data,extra={})=>res.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8',...extra}).end(JSON.stringify(data));
const cookieName=secure?'__Host-worbita_session':'worbita_session';
const sessionToken=req=>(req.headers.cookie||'').split(/;\s*/).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
function clientIp(req){
  const remote=req.socket.remoteAddress||'unknown';
  if(!trustedProxyIp||remote!==trustedProxyIp)return remote;
  const forwarded=req.headers['x-forwarded-for'];
  if(typeof forwarded!=='string'||forwarded.includes(','))return remote;
  const ip=forwarded.trim();
  return isIP(ip)?ip:remote;
}
const identity=req=>{const s=sessions.get(sessionToken(req));return s?.expires>Date.now()?s:null;};
async function body(req,max=16384){
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')) throw Error('formato_invalido');
  const chunks=[];let total=0;for await(const c of req){total+=c.length;if(total>max)throw Error('corpo_excedido');chunks.push(c);}
  return JSON.parse(Buffer.concat(chunks,total).toString('utf8'));
}
const server=createServer(async(req,res)=>{
  try{
    if(req.headers.host!==expectedHost)return json(res,403,{error:'host_invalido'});
    const u=new URL(req.url,origin);
    if(req.method==='POST'&&req.headers.origin!==origin)return json(res,403,{error:'origem_invalida'});
    if(req.method==='GET'&&u.pathname==='/')return res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'}).end(await readFile(new URL('./public/index.html',import.meta.url)));
    if(req.method==='GET'&&u.pathname==='/panel.js')return res.writeHead(200,{...headers,'Content-Type':'text/javascript; charset=utf-8'}).end(await readFile(new URL('./public/panel.js',import.meta.url)));
    if(req.method==='GET'&&u.pathname==='/banner-painel-oripio.jpg')return res.writeHead(200,{...headers,'Content-Type':'image/jpeg'}).end(await readFile(new URL('./public/banner-painel-oripio.jpg',import.meta.url)));
    if(req.method==='GET'&&u.pathname==='/panel.css')return res.writeHead(200,{...headers,'Content-Type':'text/css; charset=utf-8'}).end(await readFile(new URL('./public/panel.css',import.meta.url)));
    if(req.method==='GET'&&u.pathname==='/manrope-400.ttf')return res.writeHead(200,{...headers,'Content-Type':'font/ttf'}).end(await readFile(new URL('./public/manrope-400.ttf',import.meta.url)));
    if(req.method==='GET'&&u.pathname==='/manrope-700.ttf')return res.writeHead(200,{...headers,'Content-Type':'font/ttf'}).end(await readFile(new URL('./public/manrope-700.ttf',import.meta.url)));
    if(req.method==='POST'&&u.pathname==='/login'){
      const ip=clientIp(req),prev=attempts.get(ip)||{count:0,at:Date.now()};
      if(Date.now()-prev.at>60000){prev.count=0;prev.at=Date.now();}
      if(++prev.count>20){attempts.set(ip,prev);return json(res,429,{error:'tente_mais_tarde'});}attempts.set(ip,prev);
      const b=await body(req),account=accounts.get(String(b.user||'').trim().toLowerCase());
      const candidate=scryptSync(String(b.password||''),account?.salt||dummySalt,32);
      const matches=timingSafeEqual(candidate,account?.hash||randomBytes(32));
      if(!account||!matches)return json(res,401,{error:'login_invalido'});
      for(const [id,s] of sessions)if(s.expires<=Date.now())sessions.delete(id);
      const id=randomBytes(32).toString('hex');sessions.set(id,{user:b.user.trim().toLowerCase(),owner:account.owner,expires:Date.now()+3600000});
      const cookie=`${cookieName}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600${secure?'; Secure':''}`;
      return json(res,200,{ok:true},{'Set-Cookie':cookie});
    }
    if(req.method==='POST'&&u.pathname==='/logout'){
      sessions.delete(sessionToken(req));return json(res,200,{ok:true},{'Set-Cookie':`${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure?'; Secure':''}`});
    }
    if(u.pathname.startsWith('/api/')){
      const user=identity(req);if(!user)return json(res,401,{error:'login_required'});
      if(req.method==='GET'&&u.pathname==='/api/me')return json(res,200,{user:user.user});
      if(req.method==='GET'&&u.pathname==='/api/meta-overview'){
        if(!overviewOwner||user.owner!==overviewOwner)return json(res,404,{error:'nao_encontrado'});
        return json(res,200,JSON.parse(await readFile(overviewPath,'utf8')));
      }
      if(req.method==='GET'&&u.pathname==='/api/insights'){
        const from=u.searchParams.get('from'),to=u.searchParams.get('to');
        if(!from||!to)return json(res,422,{error:'invalid_period'});
        return json(res,200,{from,to,rows:await accountSpendSummary(db,{owner:user.owner,from,to})});
      }
      if(req.method==='GET'&&u.pathname==='/api/registry')return json(res,200,await getRegistry(db,user.owner));
      const match=u.pathname.match(/^\/api\/registry\/([a-z_]+)$/);
      if(req.method==='POST'&&match){await register(db,match[1],await body(req),user.owner);return json(res,201,{saved:true});}
      return json(res,404,{error:'nao_encontrado'});
    }
    return json(res,404,{error:'nao_encontrado'});
  }catch(error){
    const known={23503:'vinculo_invalido',23505:'cadastro_duplicado'};
    if(known[error.code]||['invalid_registration','invalid_period','invalid_campaigns','invalid_site','identity','formato_invalido'].includes(error.message)||error instanceof SyntaxError)return json(res,422,{error:known[error.code]||(error instanceof SyntaxError?'formato_invalido':error.message)});
    if(error.message==='corpo_excedido')return json(res,413,{error:'corpo_excedido'});
    return json(res,503,{error:'indisponivel'});
  }
});
server.requestTimeout=15000;server.headersTimeout=10000;server.listen(port,'127.0.0.1',()=>console.log(`Worbita cadastro real pronto em 127.0.0.1:${port}`));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(async()=>{sessions.clear();await db.close();process.exit(0);}));
