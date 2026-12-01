-- 0044: Nuskha AI uses are weighted by what they cost: a voice bill or a prescription = 1 use,
-- a Munshi question = 3 uses (it reads the day's numbers, so it costs about three times as much).
create or replace function public.ai_take(p_key text, p_limit bigint, p_units int) returns jsonb
language plpgsql security definer set search_path = public, app as $$
declare m date := date_trunc('month', now())::date; used int; u int := greatest(coalesce(p_units, 1), 1);
begin
  insert into app.ai_usage (key, month, n) values (p_key, m, 0) on conflict (key, month) do nothing;
  select n into used from app.ai_usage where key = p_key and month = m for update;
  if p_limit is not null and used + u > p_limit then
    return jsonb_build_object('ok', false, 'used', used, 'limit', p_limit);
  end if;
  update app.ai_usage set n = n + u where key = p_key and month = m;
  return jsonb_build_object('ok', true, 'used', used + u, 'limit', p_limit);
end $$;
revoke all on function public.ai_take(text, bigint, int) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ai_take(text, bigint, int) to service_role';
  end if;
end $$;
