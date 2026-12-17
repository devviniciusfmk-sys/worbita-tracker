begin;
create table public.orders (
 id uuid primary key default gen_random_uuid(),
 platform text not null check(platform in ('hotmart','cakto','kirvano')),
 platform_order_id text not null,
 site_id uuid references public.sites(id), session_id uuid,
 foreign key(site_id,session_id) references public.sessions(site_id,id),
 status text not null check(status in ('pending','approved','refunded','chargeback','canceled')),
 amount_minor bigint, refunded_minor bigint not null default 0,
 currency text not null check(currency ~ '^[A-Z]{3}$'),
 product_id text, product_name text, payment_method text,
 utm jsonb not null default '{}', attribution text not null,
 approved_at timestamptz, updated_at timestamptz not null default now(),
 unique(platform,platform_order_id)
);
create table public.order_events (
 id bigint generated always as identity primary key,
 order_id uuid not null references public.orders(id), platform text not null,
 notification_key text not null, event text not null,
 refund_minor bigint, occurred_at timestamptz not null,
 review_reason text, unique(platform,notification_key)
);
create table tracker_private.sales_inbox (
 id bigint generated always as identity primary key,
 platform text not null, delivery_key text not null,
 normalized jsonb not null, site_key text,
 status text not null default 'pending' check(status in ('pending','processed','failed')),
 received_at timestamptz not null default now(), error text,
 unique(platform,delivery_key)
);
alter table public.orders enable row level security;
create policy owner_read on public.orders for select to authenticated using
 (exists(select 1 from public.sites s where s.id=site_id and s.owner_id=auth.uid()));
alter table public.order_events enable row level security;
create policy owner_read on public.order_events for select to authenticated using
 (exists(select 1 from public.orders o where o.id=order_id));
grant select on public.orders,public.order_events to authenticated;
revoke all on public.orders,public.order_events from anon;
commit;
