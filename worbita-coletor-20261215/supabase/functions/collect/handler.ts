// Shared by the Deno Edge entrypoint and local Node HTTP harness.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NAMES = new Set(['page_view','click','scroll','cta_click','initiate_checkout','heartbeat','page_exit','custom','lead']);
const UTM = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','src','sck','fbclid','gclid','ad_id'];
const PROP = new Set(['title','selector','text','href','x','y','viewport','percent','platform','value','currency','duration','max_scroll','custom_name','cta']);
class InputError extends Error {}
const str = (x: unknown, max=200): string => typeof x==='string' ? x.slice(0,max) : '';
function safeURL(value: unknown, origin: string, pathOnly=false): string {
  try { const u=new URL(str(value,2048)); if(!['http:','https:'].includes(u.protocol) || (!pathOnly && u.origin!==origin)) throw 0;
    const out=new URL(u.origin+u.pathname); if(!pathOnly) for(const key of UTM) { const v=u.searchParams.get(key); if(v) out.searchParams.set(key,v.slice(0,200)); }
    return out.href;
  } catch { throw new InputError('url'); }
}
export function normalize(body: any, origin: string) {
  if(!body || !Array.isArray(body.events) || body.events.length<1 || body.events.length>10) throw new InputError('batch');
  const consent=body.consent===true;
  if(consent && (!UUID.test(body.vid)||!UUID.test(body.sid)||!str(body.consent_version,80))) throw new InputError('identity_or_consent');
  const ids=new Set();
  const events=body.events.map((e: any)=>{
    if(!e || !NAMES.has(e.name) || !UUID.test(e.event_id) || ids.has(e.event_id)) throw new InputError('event'); ids.add(e.event_id);
    if(!Number.isFinite(Date.parse(e.ts)) || Math.abs(Date.now()-Date.parse(e.ts))>86400000) throw new InputError('timestamp');
    const props: Record<string, string|number>={};
    if(consent) for(const [k,v] of Object.entries(e.props||{})) {
      if(PROP.has(k) && (typeof v==='string'||(typeof v==='number'&&Number.isFinite(v)))) props[k]=typeof v==='string'?v.slice(0,k==='text'?60:200):v;
    }
    if(consent && e.name==='scroll' && ![25,50,75,90].includes(Number(e.props?.percent))) throw new InputError('scroll');
    if(typeof props.href==='string') { try{ props.href=safeURL(props.href,origin,true); }catch{delete props.href;} }
    const url=consent?safeURL(e.url,origin):undefined;
    return consent?{event_id:e.event_id,name:e.name,ts:e.ts,url,path:new URL(url!).pathname,props}:{name:e.name};
  });
  if(!consent) return {consent:false,events};
  const utm: Record<string,string>={}; for(const k of UTM) if(str(body.utm?.[k])) utm[k]=str(body.utm[k]);
  let referrer=''; try { if(body.referrer) referrer=new URL(body.referrer).origin; }catch{}
  return {consent:true,consent_version:str(body.consent_version,80),vid:body.vid,sid:body.sid,url:safeURL(body.url,origin),referrer,utm,meta:body.meta,device:body.device==='mobile'?'mobile':'desktop',events};
}
function publicHints(body: any) {
  const {language,screen_size,touch} = body.profile || {};
  const size = typeof screen_size==='string' && /^(?:[1-9]\d{1,3})x(?:[1-9]\d{1,3})$/.test(screen_size)
    ? screen_size.split('x').map(Number) : [];
  return {
    language: typeof language==='string' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(language) ? language.toLowerCase() : null,
    screen_size: size.length===2 && size.every(n=>n>=100&&n<=8000&&n%4===0) ? size.join('x') : null,
    touch: touch===true,
  };
}

function presenceBody(body: any) {
  if(body.consent!==true || typeof body.sid!=='string' || !UUID.test(body.sid)
    || typeof body.path!=='string' || !/^\/(?:[a-z0-9._~/-]{0,159})$/i.test(body.path)
    || body.path.startsWith('//')) throw new InputError('presence');
  const section = typeof body.section==='string' && /^[a-z][a-z0-9_-]{0,63}$/i.test(body.section)
    ? body.section : null;
  return {sid:body.sid,path:body.path,section};
}

export function createHandler(db: {rpc: (name: string,args: any)=>Promise<any>}, salt: string,
  panel?: {heartbeat: (key: string, origin: string, data: any)=>Promise<any>}) {
  if(salt.length<16) throw new Error('RATE_LIMIT_SALT required');
  return async (req: Request, ip: string): Promise<Response> => {
    const origin=req.headers.get('origin')||'';
    const headers: Record<string,string>={'Content-Type':'application/json','Vary':'Origin','Cache-Control':'no-store'};
    const reply=(status: number,data: any)=>new Response(JSON.stringify(data),{status,headers});
    if(!/^https?:\/\/[^/]+$/.test(origin)) return reply(403,{error:'origin_required'});
    try {
      const url=new URL(req.url);
      if(req.method==='OPTIONS') {
        if(req.headers.get('access-control-request-method')!=='POST') return reply(405,{error:'method'});
        // Browser preflight has no site key: exact Origin must exist in a configured site.
        if(!await db.rpc('tracker_origin',{p_origin:origin})) return reply(403,{error:'origin_or_site'});
        headers['Access-Control-Allow-Origin']=origin; headers['Access-Control-Allow-Methods']='POST, GET, OPTIONS';
        headers['Access-Control-Allow-Headers']='Content-Type'; headers['Access-Control-Max-Age']='600';
        return reply(200,{ok:true});
      }
      if(req.method==='GET' && url.pathname.endsWith('/config')) {
        const config=await db.rpc('tracker_config',{p_key:url.searchParams.get('site'),p_origin:origin});
        if(!config) return reply(403,{error:'origin_or_site'});
        headers['Access-Control-Allow-Origin']=origin; return reply(200,config);
      }
      if(req.method!=='POST') return reply(405,{error:'method'});
      const type=req.headers.get('content-type')||'';
      if(!type.startsWith('application/json')&&!type.startsWith('text/plain')) return reply(415,{error:'content_type'});
      if(Number(req.headers.get('content-length'))>32768) return reply(413,{error:'body_too_large'});
      // Bound bytes even for chunked requests; do not call req.text() on unbounded input.
      const reader=req.body?.getReader(); if(!reader) return reply(400,{error:'body'});
      const parts: Uint8Array[]=[];let size=0;
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32768){await reader.cancel();return reply(413,{error:'body_too_large'});}parts.push(value);}
      const raw=new Uint8Array(size);let offset=0;for(const p of parts){raw.set(p,offset);offset+=p.length;}
      let body:any;try{body=JSON.parse(new TextDecoder().decode(raw));}catch{return reply(400,{error:'json'});}
      if(typeof body?.site_key!=='string'||body.site_key.length<16||body.site_key.length>128) return reply(400,{error:'site_key'});
      const config=await db.rpc('tracker_config',{p_key:body.site_key,p_origin:origin});
      if(!config) return reply(403,{error:'origin_or_site'});
      headers['Access-Control-Allow-Origin']=origin;
      if(panel && body.kind==='presence') return reply(200,await panel.heartbeat(body.site_key,origin,presenceBody(body)));
      const payload=normalize(body,origin);
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+':'+ip));
      const ipHash=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
      const result=await db.rpc('tracker_collect',{p_key:body.site_key,p_origin:origin,p_ip_hash:ipHash,p_payload:payload,...(panel && payload.consent ? {p_profile:publicHints(body)} : {})});
      if(result?.error) return reply(429,result);
      return reply(200,result);
    } catch(e) {
      if(e instanceof InputError) return reply(400,{error:e.message});
      // Deliberately no raw payload / backend error / token in the response.
      return reply(503,{error:'collector_unavailable'});
    }
  };
}
