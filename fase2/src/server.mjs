import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {adapter,evidence,ROOT,FIXTURE} from '../../fase1/local/db.mjs';
import {openDB,drain,salesEvidence} from './store.mjs';
import {createWebhookHandler} from './handler.mjs';
import {createHandler} from '../../fase1/supabase/functions/collect/handler.ts';
if(!process.env.TRACKER_DATA)throw Error('TRACKER_DATA must name an isolated fictional database');
const port=Number(process.env.TRACKER_PORT||18861);
if(!Number.isInteger(port)||port<1024||port>65533)throw Error('invalid port');
FIXTURE.a.origin='http://127.0.0.1:'+(port+1);FIXTURE.b.origin='http://127.0.0.1:'+(port+2);
const db=await openDB(process.env.TRACKER_DATA);
const webhook=createWebhookHandler(db);
let draining=false;
async function work(){if(draining)return;draining=true;try{await drain(db);}finally{draining=false;}}
const worker=setInterval(()=>work().catch(()=>{}),500);
const handler=createHandler(adapter(db),'local-fictional-salt-no-real-secret');
const servers=[];
function serve(port,callback){const server=http.createServer(callback);servers.push(server);return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});}
function fail(res){res.writeHead(500,{'Content-Type':'application/json'}).end('{"error":"local_harness"}');}
await serve(port,async(req,res)=>{try{
 if(req.method==='GET'&&req.url==='/__evidence'){
  await work(); const proof={...await evidence(db),sales:await salesEvidence(db)};
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(proof));return;
 }
 if(req.url==='/t.js'){res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'}).end(await readFile(new URL('public/t.js',ROOT)));return;}
 const options={method:req.method,headers:req.headers};
 if(!['GET','HEAD'].includes(req.method)){options.body=req;options.duplex='half';}
 const request=new Request('http://127.0.0.1:'+port+req.url,options);
 const response=req.url.startsWith('/wh-')?await webhook(request):await handler(request,req.socket.remoteAddress||'local');
 res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());
}catch{fail(res);}});
for(const [name,site] of Object.entries(FIXTURE))await serve(new URL(site.origin).port,async(req,res)=>{try{
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
 let html=await readFile(new URL('local/lp.html',ROOT),'utf8');
 res.end(html.replaceAll('127.0.0.1:18761','127.0.0.1:'+port).replaceAll('__SITE__',site.key).replaceAll('__NAME__',name.toUpperCase()).replaceAll('__CONSENT__',req.url.includes('consent=denied')?'denied':'granted'));
}catch{fail(res);}});
console.log('Fixture-only phase 2 loopback ports:',port,port+1,port+2);
async function stop(){clearInterval(worker);while(draining)await new Promise(r=>setTimeout(r,20));for(const s of servers)await new Promise(r=>s.close(r));await db.close();process.exit(0);}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
