import {readFile,readdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const modulePath=process.env.PGLITE_MODULE;
let pg;
if(modulePath)pg=await import(pathToFileURL(modulePath));
else { try { pg=await import('@electric-sql/pglite'); } catch { pg=await import('../node_modules/@electric-sql/pglite/dist/index.js'); } }
const {PGlite}=pg;
export const ROOT=new URL('../',import.meta.url);
export const FIXTURE={
 a:{id:'11111111-1111-4111-8111-111111111111',owner:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',key:'local_site_alpha_2026',origin:'http://127.0.0.1:18762'},
 b:{id:'22222222-2222-4222-8222-222222222222',owner:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',key:'local_site_beta_2026',origin:'http://127.0.0.1:18763'}
};
export async function initDB(path,{seedFixtures=true}={}){
 const db=new PGlite(path); await db.waitReady;
 const {rows}=await db.query("select to_regclass('public.sites') as existing");
 if(!rows[0].existing){
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema auth; grant usage on schema auth to authenticated;
   create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
   grant execute on function auth.uid() to authenticated; grant usage on schema public to anon,authenticated,service_role;`);
  for(const f of (await readdir(new URL('supabase/migrations/',ROOT))).sort()) await db.exec(await readFile(new URL('supabase/migrations/'+f,ROOT),'utf8'));
  if(seedFixtures)for(const [name,s] of Object.entries(FIXTURE)) await db.query('insert into sites(id,owner_id,name,domain,site_key,allowed_origins) values($1,$2,$3,$4,$5,$6)',[s.id,s.owner,'LP fictícia '+name,s.origin,s.key,[s.origin]]);
 }
 await db.exec('alter table tracker_private.rate_limits enable row level security');
 return db;
}
export function adapter(db){return {rpc:async(name,args)=>{
 if(name==='tracker_origin')return (await db.query('select tracker_origin($1) as result',[args.p_origin])).rows[0].result;
 if(name==='tracker_config')return (await db.query('select tracker_config($1,$2) as result',[args.p_key,args.p_origin])).rows[0].result;
 if(name==='tracker_collect')return (await db.query('select tracker_collect($1,$2,$3,$4::jsonb) as result',[args.p_key,args.p_origin,args.p_ip_hash,JSON.stringify(args.p_payload)])).rows[0].result;
 throw new Error('rpc');
}};}
export async function evidence(db){return {
 engine:'PostgreSQL WASM / PGlite',at:new Date().toISOString(),
 sites:(await db.query('select id,name from sites order by id')).rows,
 sessions:(await db.query('select site_id,id,visitor_id,utm,max_scroll,event_count from sessions order by site_id,id')).rows,
 events:(await db.query('select site_id,session_id,name,count(*)::int as total from events group by 1,2,3 order by 1,2,3')).rows,
 presence:(await db.query('select site_id,session_id,path from presence order by 1')).rows,
 anonymous:(await db.query('select * from anonymous_daily order by 1,2,3')).rows,
 privacy:(await db.query("select count(*)::int as forbidden_input_captures from events where props::text like '%nao-coletar-este-conteudo%'")).rows[0],
 isolation:(await db.query('select count(*)::int as mismatches from events e left join sessions s on s.site_id=e.site_id and s.id=e.session_id where s.id is null or s.visitor_id<>e.visitor_id')).rows[0],
 rls:(await db.query("select relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r' order by relname")).rows
};}
