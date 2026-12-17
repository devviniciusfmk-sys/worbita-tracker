import {createHandler} from './handler.ts';
const base=Deno.env.get('SUPABASE_URL')!;
const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const salt=Deno.env.get('RATE_LIMIT_SALT')!;
if(!base || !key) throw new Error('Missing backend environment');
const handler=createHandler({rpc:async(name,args)=>{
 const res=await fetch(`${base}/rest/v1/rpc/${name}`,{method:'POST',headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify(args)});
 if(!res.ok) throw new Error('database_rpc'); return await res.json();
}},salt);
Deno.serve(req=>{
 // Use only a gateway-attested client IP. Safe default groups all clients together.
 // Set TRUST_GATEWAY_IP only after checking header overwrite on the actual deployment.
 const ip=Deno.env.get('TRUST_GATEWAY_IP')==='true'?(req.headers.get('x-forwarded-for')?.split(',')[0].trim()||'unknown'):'unverified-gateway';
 return handler(req,ip);
});
