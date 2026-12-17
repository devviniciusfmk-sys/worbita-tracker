import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {adapter,ROOT,FIXTURE} from '../../fase1/local/db.mjs';
import {createHandler} from '../../fase1/supabase/functions/collect/handler.ts';
import {createWebhookHandler} from '../../fase2/src/handler.mjs';
import {salesEvidence} from '../../fase2/src/store.mjs';
import {openPhase3,queuePurchases,deliver,snapshot,simulatedEvidence} from './model.mjs';
if(!process.env.TRACKER_DATA)throw Error('isolated TRACKER_DATA required');
const port=Number(process.env.TRACKER_PORT||18961);
if(!Number.isInteger(port)||port<1024||port>65533)throw Error('invalid port');
const origin='http://127.0.0.1:'+port;
FIXTURE.a.origin='http://127.0.0.1:'+(port+1);FIXTURE.b.origin='http://127.0.0.1:'+(port+2);
const db=await openPhase3(process.env.TRACKER_DATA),collector=createHandler(adapter(db),'fictional-phase3-salt'),webhook=createWebhookHandler(db),sessions=new Map(),servers=[];
let busy=false;
async function work(){if(busy)return;busy=true;try{await queuePurchases(db);await deliver(db);}finally{busy=false;}}
const timer=setInterval(()=>work().catch(()=>{}),500);
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
function json(res,status,data,extra={}){res.writeHead(status,{...headers,'Content-Type':'application/json',...extra}).end(JSON.stringify(data));}
async function body(req){let s='';for await(const c of req){s+=c;if(s.length>8192)throw Error('body_limit');}return JSON.parse(s);}
function authenticated(req){const token=(req.headers.cookie||'').split('; ').find(c=>c.startsWith('fixture_session='))?.slice(16);const expires=sessions.get(token);return expires>Date.now();}
async function serve(p,handler){const s=http.createServer(handler);servers.push(s);await new Promise((r,j)=>{s.once('error',j);s.listen(p,'127.0.0.1',r);});}
await serve(port,async(req,res)=>{try{
 if(req.headers.host!=='127.0.0.1:'+port)return json(res,403,{error:'loopback_host_only'});
 const url=new URL(req.url,origin);
 if(req.method==='POST'&&url.pathname==='/login'){
  if(req.headers.origin!==origin)return json(res,403,{error:'origin'});
  const b=await body(req);if(b.user!=='fixture'||b.password!=='fixture-only')return json(res,401,{error:'Use apenas as credenciais fictícias exibidas.'});
  const token=randomBytes(32).toString('hex');sessions.set(token,Date.now()+3600000);
  return json(res,200,{ok:true},{'Set-Cookie':'fixture_session='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600'});
 }
 if(url.pathname==='/logout'&&req.method==='POST'){
  if(req.headers.origin!==origin)return json(res,403,{error:'origin'});
  const token=(req.headers.cookie||'').split('; ').find(c=>c.startsWith('fixture_session='))?.slice(16);sessions.delete(token);
  return json(res,200,{ok:true},{'Set-Cookie':'fixture_session=; Max-Age=0; HttpOnly; SameSite=Strict; Path=/'});
 }
 if(url.pathname==='/api/dashboard'||url.pathname==='/api/evidence'){
  if(!authenticated(req))return json(res,401,{error:'login_required'});
  if(req.method!=='GET')return json(res,405,{error:'method'});
  await work();
  try{return json(res,200,url.pathname==='/api/dashboard'?await snapshot(db,Object.fromEntries(url.searchParams)):{sales:await salesEvidence(db),simulation:await simulatedEvidence(db)});}catch{return json(res,400,{error:'Período ou site inválido. Revise os filtros.'});}
 }
 if(url.pathname==='/'&&req.method==='GET'){
  res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'}).end(await readFile(new URL('./panel.html',import.meta.url)));return;
 }
 if(url.pathname==='/visuals.mjs'&&req.method==='GET'){res.writeHead(200,{...headers,'Content-Type':'application/javascript'}).end(await readFile(new URL('./visuals.mjs',import.meta.url)));return;}
 if(url.pathname==='/t.js'){res.writeHead(200,{...headers,'Content-Type':'application/javascript'}).end(await readFile(new URL('public/t.js',ROOT)));return;}
 if(url.pathname==='/collect'||url.pathname.startsWith('/wh-')){
  const options={method:req.method,headers:req.headers};if(!['GET','HEAD'].includes(req.method)){options.body=req;options.duplex='half';}
  const request=new Request(origin+req.url,options),response=url.pathname.startsWith('/wh-')?await webhook(request):await collector(request,req.socket.remoteAddress);
  res.writeHead(response.status,{...headers,...Object.fromEntries(response.headers)}).end(await response.text());return;
 }
 json(res,404,{error:'not_found'});
}catch{json(res,500,{error:'local_fixture_error'});}});
for(const [name,site] of Object.entries(FIXTURE))await serve(new URL(site.origin).port,async(req,res)=>{
 const html=await readFile(new URL('local/lp.html',ROOT),'utf8');res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}).end(html.replaceAll('127.0.0.1:18761','127.0.0.1:'+port).replaceAll('__SITE__',site.key).replaceAll('__NAME__',name.toUpperCase()).replaceAll('__CONSENT__','granted'));
});
console.log('F3 fictional loopback:',port,port+1,port+2);
async function stop(){clearInterval(timer);while(busy)await new Promise(r=>setTimeout(r,20));for(const s of servers)await new Promise(r=>s.close(r));await db.close();process.exit(0);}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
