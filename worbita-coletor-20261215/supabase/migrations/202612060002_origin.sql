begin;
create function public.tracker_origin(p_origin text) returns boolean language sql security definer set search_path='' as $$
 select exists(select 1 from public.sites where p_origin=any(allowed_origins))
$$;
revoke all on function public.tracker_origin(text) from public,anon,authenticated;
grant execute on function public.tracker_origin(text) to service_role;
commit;
