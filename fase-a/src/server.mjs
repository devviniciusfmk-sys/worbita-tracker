import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
import {openDB,snapshot} from './model.mjs';
import {seed,FIXTURE} from './fixtures.mjs';
import {createWebhookHandler} from './handler.mjs';
import {drain} from './store.mjs';
if(!process.env.TRACKER_A_DATA)throw Error('isolated TRACKER_A_DATA required');
const port=Number(process.env.TRACKER_A_PORT||19361),origin='http://127.0.0.1:'+port;
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('port');
const db=await openDB(process.env.TRACKER_A_DATA);await seed(db);
const sessions=new Map(),attempts=new Map(),salt='fixture-phase-a-only';
const passwords={aurora:scryptSync('fixture-aurora-only',salt,32),horizonte:scryptSync('fixture-horizonte-only',salt,32)};
const accounts={aurora:FIXTURE.a.owner,horizonte:FIXTURE.b.owner},wh=createWebhookHandler(db);
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
const json=(res,status,data,extra={})=>res.writeHead(status,{...headers,'Content-Type':'application/json',...extra}).end(JSON.stringify(data));
const token=req=>(req.headers.cookie||'').split(/;\s*/).find(x=>x.startsWith('fixture_a_session='))?.slice(18);
const identity=req=>{const session=sessions.get(token(req));return session?.expires>Date.now()?session:null;};
async function body(req){let data='';for await(const c of req){data+=c;if(data.length>8192)throw Error('body');}return JSON.parse(data);}
const server=http.createServer(async(req,res)=>{try{
 if(req.headers.host!=='127.0.0.1:'+port)return json(res,403,{error:'loopback_host_only'});
 const u=new URL(req.url,origin);
 if(req.method==='POST'&&u.pathname==='/login'){
 if(req.headers.origin!==origin)return json(res,403,{error:'origin'});
 const key=req.socket.remoteAddress,prev=attempts.get(key)||{n:0,at:Date.now()};if(Date.now()-prev.at>60000){prev.n=0;prev.at=Date.now();}if(++prev.n>30)return json(res,429,{error:'retry_later'});attempts.set(key,prev);
 const b=await body(req);if(!Object.hasOwn(accounts,b.user)||typeof b.password!=='string'||b.password.length>200||!timingSafeEqual(scryptSync(b.password,salt,32),passwords[b.user]))return json(res,401,{error:'invalid_login'});
 const id=randomBytes(32).toString('hex');sessions.set(id,{user:b.user,owner:accounts[b.user],expires:Date.now()+3600000});
 return json(res,200,{ok:true,fictional:true},{'Set-Cookie':'fixture_a_session='+id+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600'});
 }
 if(req.method==='POST'&&u.pathname==='/logout'){
 if(req.headers.origin!==origin)return json(res,403,{error:'origin'});sessions.delete(token(req));return json(res,200,{ok:true},{'Set-Cookie':'fixture_a_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});
 }
 if(u.pathname.startsWith('/api/')){
 if(req.method!=='GET')return json(res,405,{error:'method'});
 const user=identity(req);if(!user)return json(res,401,{error:'login_required'});
 if(u.pathname==='/api/me')return json(res,200,{user:user.user,fictional:true});
 if(u.pathname==='/api/dashboard'){
 try{return json(res,200,await snapshot(db,user.owner,Object.fromEntries(u.searchParams)));}catch(e){return json(res,e.message==='site_forbidden'?403:400,{error:'invalid_filter_or_site'});}
 }
 return json(res,404,{error:'not_found'});
 }
 if(u.pathname.startsWith('/wh-')){
 const request=new Request(origin+req.url,{method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method)?{body:req,duplex:'half'}:{})});const r=await wh(request);await drain(db);const result=await r.json();
 if(result.deliveryKey){const status=(await db.query('select status,error from tracker_private.sales_inbox where delivery_key=$1',[result.deliveryKey])).rows[0];if(status?.status==='failed')return json(res,503,{accepted:true,status:'failed',error:status.error});result.processingStatus=status?.status;}
 return json(res,r.status,result);
 }
 if(req.method==='GET'&&u.pathname==='/'){res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'}).end(await readFile(new URL('../public/index.html',import.meta.url)));return;}
 return json(res,404,{error:'not_found'});
 }catch{return json(res,500,{error:'fixture_request_failed'});}});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
console.log('Fase A fictícia pronta em '+origin);
async function stop(){await new Promise(r=>server.close(r));await db.close();process.exit(0);}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
