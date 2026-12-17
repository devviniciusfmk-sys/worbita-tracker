export const PANEL_SQL = `
alter table public.sessions
  add column if not exists ua_browser text,
  add column if not exists ua_os text,
  add column if not exists ua_device_type text,
  add column if not exists language text,
  add column if not exists screen_size text,
  add column if not exists region text,
  add column if not exists city text;
alter table public.presence
  add column if not exists section text,
  add column if not exists heartbeat_at timestamptz;

create or replace function public.worbita_presence_route() returns trigger
language plpgsql as $$
begin
  if new.path is distinct from old.path and new.heartbeat_at is not distinct from old.heartbeat_at then
    new.section := null;
  end if;
  return new;
end $$;
drop trigger if exists worbita_presence_route on public.presence;
create trigger worbita_presence_route before update on public.presence
for each row execute function public.worbita_presence_route();
`;

export function deviceProfile(value, touch) {
  const ua = String(value || '').slice(0, 512);
  if (!ua) return {};
  const os = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touch) ? 'iOS/iPadOS'
    : /Android/i.test(ua) ? 'Android'
    : /Windows/i.test(ua) ? 'Windows'
    : /CrOS/i.test(ua) ? 'ChromeOS'
    : /Macintosh|Mac OS X/i.test(ua) ? 'macOS'
    : /Linux/i.test(ua) ? 'Linux' : 'Outro';
  const browser = /FBAN|FBAV|Instagram/i.test(ua) ? 'Meta in-app'
    : /Edg(?:e|A|iOS)?\//i.test(ua) ? 'Edge'
    : /OPR\/|Opera/i.test(ua) ? 'Opera'
    : /SamsungBrowser\//i.test(ua) ? 'Samsung Internet'
    : /FxiOS\/|Firefox\//i.test(ua) ? 'Firefox'
    : /CriOS\/|Chrome\/|Chromium\//i.test(ua) ? 'Chrome'
    : /Safari\//i.test(ua) ? 'Safari' : 'Outro';
  const type = /iPad|Tablet|PlayBook/i.test(ua) || (/Macintosh/i.test(ua) && os === 'iOS/iPadOS')
    || (os === 'Android' && !/Mobile/i.test(ua)) ? 'tablet'
    : /Mobile|iPhone|iPod|Windows Phone/i.test(ua) ? 'mobile'
    : ['Windows','macOS','Linux','ChromeOS'].includes(os) ? 'desktop' : 'unknown';
  return {browser, os, type};
}

export async function recordProfile(tx, site, sid, hints, ua, geo) {
  const {browser, os, type} = deviceProfile(ua, hints?.touch);
  await tx.query(`
    update public.sessions set
      ua_browser=coalesce(ua_browser,$3), ua_os=coalesce(ua_os,$4),
      ua_device_type=coalesce(ua_device_type,$5), language=coalesce(language,$6),
      screen_size=coalesce(screen_size,$7), country=coalesce(country,$8),
      region=case when country is null or country=$8 then coalesce(region,$9) else region end,
      city=case when (country is null or country=$8) and (region is null or region=$9)
        then coalesce(city,$10) else city end
    where site_id=$1 and id=$2
      and ((ua_browser is null and $3::text is not null)
        or (language is null and $6::text is not null)
        or (screen_size is null and $7::text is not null)
        or (country is null and $8::text is not null)
        or (country=$8 and region is null and $9::text is not null)
        or (country=$8 and region=$9 and city is null and $10::text is not null))`,
    [site,sid,browser??null,os??null,type??null,hints?.language??null,hints?.screen_size??null,
      geo?.country??null,geo?.region??null,geo?.city??null]);
}

export async function heartbeat(db, site, {sid,path,section}) {
  // A session must already exist. One write at most every ten seconds, plus a 30-minute idle limit.
  const result = await db.query(`
    insert into public.presence(site_id,session_id,path,section,last_seen,heartbeat_at)
    select s.site_id,s.id,$3,$4,now(),now()
    from public.sessions s left join public.presence p on p.site_id=s.site_id and p.session_id=s.id
    where s.site_id=$1 and s.id=$2
      and greatest(s.last_seen,p.last_seen)>now()-interval '30 minutes'
    on conflict(site_id,session_id) do update set
      path=excluded.path,section=excluded.section,last_seen=excluded.last_seen,heartbeat_at=excluded.heartbeat_at
    where presence.heartbeat_at is null or presence.heartbeat_at<=now()-interval '10 seconds'
    returning 1`, [site,sid,path,section]);
  return {accepted:0,presence_updated:result.rows.length===1};
}
