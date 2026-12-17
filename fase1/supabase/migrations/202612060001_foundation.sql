begin;
create table public.sites (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null,
 name text not null, domain text not null, site_key text not null unique check(length(site_key)>=16),
 allowed_origins text[] not null check(cardinality(allowed_origins)>0),
 checkout_domains text[] not null default array['pay.hotmart.com','pay.cakto.com.br','pay.kirvano.com'],
 cta_selectors text[] not null default array['[data-track]'],
 currency text not null default 'BRL', created_at timestamptz not null default now()
);
create table public.visitors (
 site_id uuid not null references public.sites on delete cascade, id uuid not null,
 first_seen timestamptz not null default now(), last_seen timestamptz not null default now(),
 first_utm jsonb not null default '{}', consent_version text not null, consent_at timestamptz not null default now(),
 primary key(site_id,id)
);
create table public.sessions (
 site_id uuid not null, id uuid not null, visitor_id uuid not null,
 started_at timestamptz not null default now(), last_seen timestamptz not null default now(),
 landing_url text not null, referrer text, utm jsonb not null default '{}', device text,
 max_scroll integer not null default 0 check(max_scroll between 0 and 100),
 event_count integer not null default 0 check(event_count between 0 and 300), converted boolean not null default false,
 primary key(site_id,id), foreign key(site_id,visitor_id) references public.visitors(site_id,id) on delete cascade
);
create table public.events (
 id bigint generated always as identity primary key, event_id uuid not null, site_id uuid not null,
 session_id uuid not null, visitor_id uuid not null, name text not null
 check(name in ('page_view','click','scroll','cta_click','initiate_checkout','page_exit','custom','lead')),
 url text not null, path text not null, props jsonb not null default '{}', ts timestamptz not null,
 received_at timestamptz not null default now(), unique(site_id,event_id),
 foreign key(site_id,session_id) references public.sessions(site_id,id) on delete cascade,
 foreign key(site_id,visitor_id) references public.visitors(site_id,id) on delete cascade
);
create index events_site_ts on public.events(site_id,ts);
create index events_session on public.events(site_id,session_id);
create table public.presence (
 site_id uuid not null, session_id uuid not null, path text not null, last_seen timestamptz not null default now(),
 primary key(site_id,session_id), foreign key(site_id,session_id) references public.sessions(site_id,id) on delete cascade
);
create index presence_online on public.presence(site_id,last_seen);
create table public.anonymous_daily (
 site_id uuid not null references public.sites on delete cascade, day date not null,
 name text not null, total bigint not null default 0, primary key(site_id,day,name)
);
create schema if not exists tracker_private;
revoke all on schema tracker_private from public;
create table tracker_private.rate_limits (
 ip_hash text not null, minute timestamptz not null, requests integer not null,
 primary key(ip_hash,minute)
);
-- Only owner reads. Anonymous users cannot read/write raw tables or call collector RPCs.
alter table public.sites enable row level security;
create policy owner_read on public.sites for select to authenticated using (owner_id=auth.uid());
grant select on public.sites to authenticated;
do $$ declare t text; begin
 foreach t in array array['visitors','sessions','events','presence','anonymous_daily'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('create policy owner_read on public.%I for select to authenticated using (exists(select 1 from public.sites s where s.id=site_id and s.owner_id=auth.uid()))',t);
 execute format('grant select on public.%I to authenticated',t);
 end loop;
end $$;
revoke all on public.sites,public.visitors,public.sessions,public.events,public.presence,public.anonymous_daily from anon;
-- Kept behind service_role: site_key + Origin are routing/abuse controls, not authentication.
create function public.tracker_config(p_key text,p_origin text) returns jsonb
language sql security definer set search_path='' as $$
 select jsonb_build_object('checkout_domains',checkout_domains,'cta_selectors',cta_selectors)
 from public.sites where site_key=p_key and p_origin=any(allowed_origins)
$$;
revoke all on function public.tracker_config(text,text) from public,anon,authenticated;
grant execute on function public.tracker_config(text,text) to service_role;
create function public.tracker_collect(p_key text,p_origin text,p_ip_hash text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s public.sites; v uuid; sid uuid; r integer; n integer; added integer:=0; e jsonb; c boolean; oldv uuid;
begin
 select * into s from public.sites where site_key=p_key and p_origin=any(allowed_origins);
 if not found then raise exception 'origin_or_site' using errcode='42501'; end if;
 if p_ip_hash is null or length(p_ip_hash)<>64 then raise exception 'ip_hash'; end if;
 insert into tracker_private.rate_limits values(p_ip_hash,date_trunc('minute',now()),1)
 on conflict(ip_hash,minute) do update set requests=tracker_private.rate_limits.requests+1 returning requests into r;
 if r>20 then return jsonb_build_object('error','rate_limit'); end if;
 delete from tracker_private.rate_limits where minute<now()-interval '2 minutes';
 if jsonb_typeof(p_payload->'events')<>'array' or jsonb_array_length(p_payload->'events') not between 1 and 10 then raise exception 'events'; end if;
 c:=coalesce((p_payload->>'consent')::boolean,false);
 if not c then
   for e in select value from jsonb_array_elements(p_payload->'events') loop
    insert into public.anonymous_daily values(s.id,current_date,e->>'name',1)
    on conflict(site_id,day,name) do update set total=public.anonymous_daily.total+1;
   end loop;
   return jsonb_build_object('accepted',jsonb_array_length(p_payload->'events'),'anonymous',true);
 end if;
 v:=(p_payload->>'vid')::uuid; sid:=(p_payload->>'sid')::uuid;
 if v is null or sid is null then raise exception 'identity'; end if;
 insert into public.visitors(site_id,id,first_utm,consent_version) values(s.id,v,coalesce(p_payload->'utm','{}'),p_payload->>'consent_version')
 on conflict(site_id,id) do update set last_seen=now();
 insert into public.sessions(site_id,id,visitor_id,landing_url,referrer,utm,device)
 values(s.id,sid,v,p_payload->>'url',p_payload->>'referrer',coalesce(p_payload->'utm','{}'),p_payload->>'device')
 on conflict(site_id,id) do nothing;
 select visitor_id into oldv from public.sessions where site_id=s.id and id=sid for update;
 if oldv<>v then raise exception 'session_visitor_mismatch'; end if;
 select count(*) into n from jsonb_array_elements(p_payload->'events') x
 where x->>'name'<>'heartbeat' and not exists(select 1 from public.events ev where ev.site_id=s.id and ev.event_id=(x->>'event_id')::uuid);
 if (select event_count from public.sessions where site_id=s.id and id=sid)+n>300 then
  return jsonb_build_object('error','session_limit');
 end if;
 for e in select value from jsonb_array_elements(p_payload->'events') loop
  if e->>'name'<>'heartbeat' then
   insert into public.events(event_id,site_id,session_id,visitor_id,name,url,path,props,ts)
   values((e->>'event_id')::uuid,s.id,sid,v,e->>'name',e->>'url',e->>'path',coalesce(e->'props','{}'),(e->>'ts')::timestamptz)
   on conflict(site_id,event_id) do nothing;
   get diagnostics r=row_count; added:=added+r;
  end if;
  if e->>'name'='scroll' then
   update public.sessions set max_scroll=greatest(max_scroll,(e->'props'->>'percent')::integer) where site_id=s.id and id=sid;
  end if;
 end loop;
 update public.sessions set last_seen=now(),event_count=event_count+added where site_id=s.id and id=sid;
 insert into public.presence values(s.id,sid,p_payload->'events'->-1->>'path',now())
 on conflict(site_id,session_id) do update set path=excluded.path,last_seen=excluded.last_seen;
 return jsonb_build_object('accepted',added,'site_id',s.id);
end $$;
revoke all on function public.tracker_collect(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.tracker_collect(text,text,text,jsonb) to service_role;
commit;
