import {metaIdentifiers} from './meta-identifiers.mjs';
// Coletor público do Worbita: GET /t.js, OPTIONS/POST /collect, GET /collect/config.
// Atrás do Traefik (tracker.example.com). Escuta só em 127.0.0.1.
import http from 'node:http';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {AsyncLocalStorage} from 'node:async_hooks';
import {GEO_SQL,loadGeo,redactLegacyOutboxIp} from './geo.mjs';
import {PANEL_SQL,heartbeat,recordProfile} from './painel.mjs';
import {createHandler} from './supabase/functions/collect/handler.ts';
import {SITES,OWNER} from './sites.mjs';
import {SCHEMA,loadSecret,handleCakto,REPORT} from './vendas.mjs';
import {CAPI_SCHEMA,startCapiWorker} from './capi.mjs';
const ROOT=new URL('./',import.meta.url);
const STATE=process.env.STATE_DIRECTORY||'/var/lib/worbita-collector';
const PORT=Number(process.env.COLLECTOR_PORT||18781);
const {PGlite}=await import(pathToFileURL(process.env.PGLITE_MODULE));
const db=new PGlite(STATE+'/pgdata'); await db.waitReady;
if(!(await db.query("select to_regclass('public.sites') as e")).rows[0].e){
 await db.exec(`create role anon; create role authenticated; create role service_role;
  create schema auth; grant usage on schema auth to authenticated;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  grant execute on function auth.uid() to authenticated; grant usage on schema public to anon,authenticated,service_role;`);
 for(const f of (await readdir(new URL('supabase/migrations/',ROOT))).sort()) await db.exec(await readFile(new URL('supabase/migrations/'+f,ROOT),'utf8'));
}
for(const s of SITES) await db.query(`insert into sites(id,owner_id,name,domain,site_key,allowed_origins) values($1,$2,$3,$4,$5,$6)
 on conflict(id) do update set name=excluded.name,domain=excluded.domain,site_key=excluded.site_key,allowed_origins=excluded.allowed_origins`,[s.id,OWNER,s.name,s.domain,s.key,s.origins]);
await db.exec(SCHEMA);
await db.exec(CAPI_SCHEMA);
await db.exec('alter table public.sessions add column if not exists meta_fbc text, add column if not exists meta_fbp text');
console.log('worbita_capi_ip_legado_removido',await redactLegacyOutboxIp(db));
startCapiWorker(db);
await db.transaction(tx=>tx.exec(GEO_SQL+PANEL_SQL));
const geoOf=await loadGeo();
const reqCtx=new AsyncLocalStorage();
const caktoSecret=await loadSecret();
if(!caktoSecret)console.error('AVISO: segredo da Cakto ausente; /webhooks/cakto vai responder 401');
const saltFile=STATE+'/salt';
if(!existsSync(saltFile)) await writeFile(saltFile,randomBytes(32).toString('hex'),{mode:0o600});
const salt=(await readFile(saltFile,'utf8')).trim();
const adapter={rpc:async(name,a)=>{
 if(name==='tracker_origin')return (await db.query('select tracker_origin($1) as r',[a.p_origin])).rows[0].r;
 if(name==='tracker_config')return (await db.query('select tracker_config($1,$2) as r',[a.p_key,a.p_origin])).rows[0].r;
 if(name==='tracker_collect')return db.transaction(async tx=>{
  const {geo,ua}=a.p_payload.consent?reqCtx.getStore()||{}:{};
  await tx.query("select set_config('worbita.event_geo',$1,true)",[JSON.stringify(geo?.country?geo:{source:'unresolved'})]);
  const {meta,...payload}=a.p_payload;
  const r=(await tx.query('select tracker_collect($1,$2,$3,$4::jsonb) as r',[a.p_key,a.p_origin,a.p_ip_hash,JSON.stringify(payload)])).rows[0].r;
  if(payload.consent && r?.site_id && r.accepted>0 && payload.events.some(event=>event.name==='initiate_checkout')){
   const {fbc,fbp}=metaIdentifiers(meta);
   if(fbc||fbp)await tx.query(
    'update public.sessions set meta_fbc=coalesce($1,meta_fbc),meta_fbp=coalesce($2,meta_fbp) where id=$3 and site_id=$4 and visitor_id=$5',
    [fbc,fbp,payload.sid,r.site_id,payload.vid]);
  }
  if(a.p_payload.consent && r?.site_id && r.accepted>0)
   await recordProfile(tx,r.site_id,a.p_payload.sid,a.p_profile,ua,geo);
  return r;
 });
 throw new Error('rpc');
}};
const handler=createHandler(adapter,salt,{heartbeat: (key,origin,data) => {
 const site=SITES.find(s=>s.key===key&&s.origins.includes(origin));
 return site ? heartbeat(db,site.id,data) : {accepted:0,presence_updated:false};
}});
const tjs=await readFile(new URL('public/t.js',ROOT));
function clientIP(req){
 const peer=req.socket.remoteAddress||'';
 if(peer==='127.0.0.1'||peer==='::1'||peer==='::ffff:127.0.0.1'){
  const real=String(req.headers['x-real-ip']||'').trim(); if(real)return real;
  const fwd=String(req.headers['x-forwarded-for']||'').split(',').pop().trim(); if(fwd)return fwd;
 }
 return peer||'unknown';
}
http.createServer(async(req,res)=>{try{
 const path=req.url.split('?')[0];
 if(path==='/t.js'&&(req.method==='GET'||req.method==='HEAD')){
  res.writeHead(200,{'Content-Type':'application/javascript; charset=utf-8','Cache-Control':'public, max-age=300','Access-Control-Allow-Origin':'*'});
  return res.end(req.method==='HEAD'?undefined:tjs);
 }
 // Resumo só para consulta local na VPS (o Traefik não encaminha /__stats).
 if(path==='/__stats'&&!req.headers['x-forwarded-for']&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)){
  const q=async(sql)=>(await db.query(sql)).rows;
  const out={sites:await q('select s.name,(select count(*)::int from sessions se where se.site_id=s.id) sessoes,(select count(*)::int from events e where e.site_id=s.id) eventos from sites s order by s.name'),
   por_evento:await q('select s.name,e.name evento,count(*)::int total from events e join sites s on s.id=e.site_id group by 1,2 order by 1,2'),
   ultimas_sessoes:await q("select s.name site,se.started_at,se.utm,se.device,se.event_count,se.landing_url from sessions se join sites s on s.id=se.site_id order by se.started_at desc limit 10"),
   anonimos:await q('select * from anonymous_daily order by day desc limit 20')};
  res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(out,null,1));
 }
 if(path==='/webhooks/cakto'){
  if(req.method!=='POST'){res.writeHead(405,{'Content-Type':'application/json'});return res.end('{"error":"method"}');}
  const parts=[];let size=0;
  for await(const c of req){size+=c.length;if(size>65536){res.writeHead(413,{'Content-Type':'application/json'});return res.end('{"error":"body_too_large"}');}parts.push(c);}
  const [code,data]=await handleCakto(db,caktoSecret,Buffer.concat(parts),req.headers);
  console.log('webhook_cakto',code,data.evento||data.error,(data.registros||[]).map(r=>r.status+'/'+r.atribuicao).join(','));
  res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify(data));
 }
 if(path==='/__vendas'&&!req.headers['x-forwarded-for']&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)){
  const out={};for(const [k,sql] of Object.entries(REPORT))out[k]=(await db.query(sql)).rows;
  res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(out,null,1));
 }
 if(path==='/collect/healthz'){res.writeHead(200,{'Content-Type':'application/json'});return res.end('{"ok":true}');}
 if(!(path==='/collect'||path==='/collect/config')){res.writeHead(404,{'Content-Type':'application/json'});return res.end('{"error":"not_found"}');}
 const options={method:req.method,headers:req.headers};
 if(!['GET','HEAD','OPTIONS'].includes(req.method)){options.body=req;options.duplex='half';}
 const ip=clientIP(req);
 const response=await reqCtx.run({geo:geoOf(ip),ua:req.headers['user-agent']},()=>handler(new Request('http://127.0.0.1'+req.url,options),ip));
 res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());
}catch(e){console.error('collector_error',e?.message);if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});res.end('{"error":"collector"}');}})
 .listen(PORT,'127.0.0.1',()=>console.log('Worbita coletor em 127.0.0.1:'+PORT));
async function stop(){await db.close();process.exit(0);}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
