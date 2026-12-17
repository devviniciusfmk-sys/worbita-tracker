import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';

const GEO_PACKAGE = createRequire(process.env.GEO_PACKAGE_ROOT || '/opt/worbita/geo/');
const DEFAULT_BASE = '/opt/worbita/geo';

export async function loadGeo() {
  const { Reader } = GEO_PACKAGE('mmdb-lib');
  async function open(path) {
    try {
      return new Reader(await readFile(path));
    } catch {
      console.error('worbita_geo_base_indisponivel');
      return null;
    }
  }
  const [cityBase, countryBase] = await Promise.all([
    open(process.env.GEO_CITY_MMDB || DEFAULT_BASE + '/dbip-city-2026-12.mmdb'),
    open(process.env.GEO_MMDB || DEFAULT_BASE + '/dbip.mmdb'),
  ]);
  function lookup(reader, ip) {
    try { return reader?.get(ip); } catch { return null; }
  }
  const name = entry => entry?.names?.es || entry?.names?.en || null;
  const iso = value => /^[A-Z]{2}$/.test(value || '') ? value : null;
  return address => {
    const ip = String(address).replace(/^::ffff:/i, '');
    if (!isIP(ip)) return {};
    const record = lookup(cityBase, ip);
    const cityCountry = iso(record?.country?.iso_code);
    const country = cityCountry || iso(lookup(countryBase, ip)?.country?.iso_code);
    if (!country) return {};
    const region = cityCountry ? record?.subdivisions?.[0] : null;
    return { country, region: name(region), city: cityCountry ? name(record?.city) : null,
      source: cityCountry ? 'dbip_city_lite' : 'dbip_country_lite' };
  };
}

export const GEO_SQL = `
alter table public.sessions add column if not exists country text;
alter table public.events add column if not exists country text;
alter table public.events add column if not exists region text;
alter table public.events add column if not exists city text;
alter table public.events add column if not exists geo_source text;
create or replace function public.worbita_geo_on_insert() returns trigger language plpgsql as $$
declare g jsonb := nullif(current_setting('worbita.event_geo', true), '')::jsonb;
begin
  new.country := g->>'country';
  new.region := g->>'region';
  new.city := g->>'city';
  new.geo_source := g->>'source';
  return new;
end $$;
drop trigger if exists worbita_geo_on_insert on public.events;
create trigger worbita_geo_on_insert before insert on public.events
for each row execute function public.worbita_geo_on_insert();

create or replace view public.worbita_event_geo with (security_invoker=true) as
select e.site_id,e.session_id,e.name,e.ts,
       coalesce(e.country, case when e.geo_source is null then s.country end) as country,
       e.region,e.city,
       coalesce(e.geo_source, case when s.country is not null then 'session_country' end) as geo_source
from public.events e join public.sessions s on (s.site_id,s.id)=(e.site_id,e.session_id);

create or replace view public.worbita_sale_geo with (security_invoker=true) as
select a.order_id,a.site_id,a.session_id,a.status,a.teste,a.paid_at,a.created_at,a.first_received,
       coalesce(e.country,s.country) as country,e.region,e.city,
       case when e.country is not null then 'session_'||e.name
            when s.country is not null then 'session_country' end as geo_source
from public.sales a
left join public.sessions s on (s.site_id,s.id)=(a.site_id,a.session_id)
left join lateral (
  select e.country,e.region,e.city,e.name from public.events e
  where (e.site_id,e.session_id)=(s.site_id,s.id) and e.country is not null
    and e.name in ('initiate_checkout','page_view')
    and e.ts <= coalesce(a.paid_at,a.created_at,a.first_received)
  order by (e.name='initiate_checkout') desc,e.ts desc,e.id desc limit 1
) e on true;
`;

// Remove somente o campo legado. Estado de envio e demais dados da fila permanecem no lugar.
export async function redactLegacyOutboxIp(db) {
  const result = await db.query(`
    update public.capi_outbox set payload=payload #- '{user_data,client_ip_address}'
    where payload->'user_data' ? 'client_ip_address'
  `);
  return result.affectedRows;
}
