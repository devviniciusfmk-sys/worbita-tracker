create schema if not exists worbita_b;
revoke all on schema worbita_b from public;

-- All editable configuration is owned by a signed-in account. This release
-- starts empty; no demo seed, fake webhook, Meta delivery, or spend import.
create table if not exists worbita_b.bms (
  owner_id uuid not null, id text not null, name text not null, token_file text,
  primary key(owner_id,id), unique(owner_id,token_file)
);
create table if not exists worbita_b.pixels (
  owner_id uuid not null, id text not null, bm_id text not null, test_event_code text,
  primary key(owner_id,id), unique(owner_id,id,bm_id),
  foreign key(owner_id,bm_id) references worbita_b.bms(owner_id,id)
);
create table if not exists worbita_b.ad_accounts (
  owner_id uuid not null, id text not null, bm_id text not null,
  primary key(owner_id,id), unique(owner_id,id,bm_id),
  foreign key(owner_id,bm_id) references worbita_b.bms(owner_id,id)
);
alter table worbita_b.ad_accounts add column if not exists name text;
create table if not exists worbita_b.checkouts (
  owner_id uuid not null, id text not null, platform text not null,
  secret_file text, primary key(owner_id,id), unique(owner_id,secret_file),
  check(platform in ('hotmart','cakto','kirvano','pulsefy'))
);
create table if not exists worbita_b.products (
  owner_id uuid not null, id text not null, name text not null, site_id uuid not null references public.sites,
  platform_product_id text not null, checkout_id text not null, pixel_id text not null,
  ad_account_id text not null, bm_id text not null,
  primary key(owner_id,id), unique(owner_id,checkout_id,platform_product_id),
  unique(owner_id,id,ad_account_id),
  foreign key(owner_id,checkout_id) references worbita_b.checkouts(owner_id,id),
  foreign key(owner_id,pixel_id,bm_id) references worbita_b.pixels(owner_id,id,bm_id),
  foreign key(owner_id,ad_account_id,bm_id) references worbita_b.ad_accounts(owner_id,id,bm_id)
);
create table if not exists worbita_b.campaigns (
  owner_id uuid not null, account_id text not null, campaign_id text not null, product_id text not null,
  primary key(owner_id,account_id,campaign_id),
  foreign key(owner_id,product_id,account_id) references worbita_b.products(owner_id,id,ad_account_id)
);
create table if not exists worbita_b.purchases (
  order_id uuid primary key references public.orders,
  owner_id uuid not null, product_id text not null, pixel_id text not null, test_event_code text,
  event_id text not null unique, payload jsonb not null,
  state text not null default 'pending' check (state in ('pending','retry','failed','delivered')),
  attempts integer not null default 0, next_attempt_at timestamptz not null default now(),
  foreign key(owner_id,product_id) references worbita_b.products(owner_id,id),
  foreign key(owner_id,pixel_id) references worbita_b.pixels(owner_id,id)
);
create table if not exists worbita_b.spend (
  owner_id uuid not null, account_id text not null, day date not null, campaign_id text not null,
  currency text not null, spend_minor bigint not null check (spend_minor >= 0),
  primary key(owner_id,account_id,day,campaign_id),
  foreign key(owner_id,account_id) references worbita_b.ad_accounts(owner_id,id)
);
create table if not exists worbita_b.insights_runs (
  owner_id uuid not null, account_id text not null, date_from date not null, date_to date not null,
  currency text, state text not null check (state in ('ok','unavailable')),
  checked_at timestamptz not null default now(), timezone_name text,
  primary key(owner_id,account_id,date_from,date_to),
  foreign key(owner_id,account_id) references worbita_b.ad_accounts(owner_id,id)
);

alter table worbita_b.insights_runs add column if not exists timezone_name text;
alter table public.orders drop constraint if exists orders_platform_check;
alter table public.orders add constraint orders_platform_check check (platform in ('hotmart','cakto','kirvano','pulsefy'));
alter table worbita_b.bms enable row level security;
alter table worbita_b.pixels enable row level security;
alter table worbita_b.ad_accounts enable row level security;
alter table worbita_b.checkouts enable row level security;
alter table worbita_b.products enable row level security;
alter table worbita_b.campaigns enable row level security;
alter table worbita_b.purchases enable row level security;
alter table worbita_b.spend enable row level security;
alter table worbita_b.insights_runs enable row level security;

-- Phase A's processing contract. Legacy rows retain their own namespace.
begin;
alter table public.orders add column if not exists integration_id text;
alter table public.order_events add column if not exists integration_id text;
update public.orders set integration_id='legacy' where integration_id is null;
update public.order_events e set integration_id=o.integration_id
  from public.orders o where e.order_id=o.id and e.integration_id is null;
alter table public.orders alter column integration_id set not null;
alter table public.order_events alter column integration_id set not null;
alter table public.orders drop constraint if exists orders_platform_platform_order_id_key;
alter table public.order_events drop constraint if exists order_events_platform_notification_key_key;
create unique index if not exists orders_integration_order_key on public.orders(integration_id,platform,platform_order_id);
create unique index if not exists events_integration_notification_key on public.order_events(integration_id,platform,notification_key);
alter table public.orders add column if not exists customer_name text;
alter table public.orders add column if not exists fbclid text;
alter table public.orders add column if not exists has_order_bump boolean;
alter table public.orders add column if not exists main_amount_minor bigint;
alter table public.orders add column if not exists bump_amount_minor bigint;
commit;
