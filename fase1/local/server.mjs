import http from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {initDB,adapter,evidence,ROOT,FIXTURE} from './db.mjs';
import {createHandler} from '../supabase/functions/collect/handler.ts';
const db=await initDB(process.env.TRACKER_DATA || new URL('.local-data/',ROOT).pathname);
const handler=createHandler(adapter(db),'local-fictional-salt-no-real-secret');
const servers=[];
function serve(port,callback){const server=http.createServer(callback);servers.push(server);return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});}
function fail(res){res.writeHead(500,{'Content-Type':'application/json'}).end('{"error":"local_harness"}');}
await serve(18761,async(req,res)=>{try{
 if(req.method==='GET'&&req.url==='/__evidence'){
  const proof=await evidence(db);await writeFile(new URL('evidence/browser-persistence.json',ROOT),JSON.stringify(proof,null,2)+'\n');
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(proof));return;
 }
 if(req.url==='/t.js'){res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'}).end(await readFile(new URL('public/t.js',ROOT)));return;}
 const options={method:req.method,headers:req.headers};
 if(!['GET','HEAD'].includes(req.method)){options.body=req;options.duplex='half';}
 const response=await handler(new Request('http://127.0.0.1:18761'+req.url,options),req.socket.remoteAddress||'local');
 res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());
}catch{fail(res);}});
for(const [name,site] of Object.entries(FIXTURE))await serve(new URL(site.origin).port,async(req,res)=>{try{
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
 let html=await readFile(new URL('local/lp.html',ROOT),'utf8');
 res.end(html.replaceAll('__SITE__',site.key).replaceAll('__NAME__',name.toUpperCase()).replaceAll('__CONSENT__',req.url.includes('consent=denied')?'denied':'granted'));
}catch{fail(res);}});
console.log('Local only: collector 127.0.0.1:18761, LP A :18762, LP B :18763. Fictional fixtures.');
async function stop(){for(const s of servers)await new Promise(r=>s.close(r));await db.close();process.exit(0);}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
