-- "Update now" from Nuskha HQ: a required version for all shops (min_app_version.local, already there)
-- or for one shop (min_app_version.local.<tenant id>). Shops ask HQ every minute and install at once.
create or replace function app.required_version(p_tenant uuid, p_app text) returns text
language sql stable security definer set search_path = public, app as $$
  select v from (
    select value #>> '{}' v from platform_settings where key in ('min_app_version.' || p_app, 'min_app_version.' || p_app || '.' || p_tenant)
  ) x where v is not null and v <> ''
  order by string_to_array(regexp_replace(split_part(v, '-', 1), '[^0-9.]', '', 'g'), '.')::int[] desc limit 1
$$;

create or replace function app.release_offer(p_tenant uuid, p_app text, p_current text) returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare
  t tenants;
  r app_releases;
  minv text;
  bad boolean;
begin
  select * into t from tenants where id = p_tenant;
  if p_current is null or p_current = '' then return jsonb_build_object('update_available', false); end if;
  bad := exists (select 1 from app_releases where app = p_app and version = p_current and rolled_back_at is not null);
  select * into r from app_releases x
  where x.app = p_app and x.published_at is not null and x.rolled_back_at is null and x.artifact_url is not null
    and x.channel = any (case t.release_channel when 'internal' then array['internal', 'beta', 'stable'] when 'beta' then array['beta', 'stable']
                                                 else array['stable'] end)
    and (case when bad then app.version_cmp(x.version, p_current) < 0 else app.version_cmp(x.version, p_current) > 0 end)
  order by string_to_array(regexp_replace(split_part(x.version, '-', 1), '[^0-9.]', '', 'g'), '.')::int[] desc
  limit 1;
  minv := app.required_version(p_tenant, p_app);
  return jsonb_build_object(
    'update_available', r.id is not null, 'version', r.version, 'notes', r.notes, 'url', r.artifact_url, 'signature', r.signature,
    'size_bytes', r.size_bytes, 'is_rollback', bad and r.id is not null,
    'must_update', minv is not null and app.version_cmp(p_current, minv) < 0, 'min_version', minv);
end $$;

-- HQ: update one shop now (its required version = the newest stable release), or clear it.
create or replace function public.platform_update_shop_now(p_tenant uuid, p_on boolean default true) returns text
language plpgsql security definer set search_path = public, app as $$
declare aid uuid := app.platform_admin(); v text;
begin
  if not p_on then
    delete from platform_settings where key = 'min_app_version.local.' || p_tenant;
    return null;
  end if;
  select version into v from app_releases where app = 'local' and channel = 'stable' and published_at is not null and rolled_back_at is null
  order by string_to_array(regexp_replace(split_part(version, '-', 1), '[^0-9.]', '', 'g'), '.')::int[] desc limit 1;
  if v is null then raise exception 'Upload a stable version in Updates first' using errcode = 'P0001'; end if;
  insert into platform_settings (key, value) values ('min_app_version.local.' || p_tenant, to_jsonb(v))
  on conflict (key) do update set value = excluded.value;
  perform app.platform_log(aid, p_tenant, 'update_now', jsonb_build_object('version', v));
  return v;
end $$;
revoke all on function public.platform_update_shop_now(uuid, boolean) from public, anon;
grant execute on function public.platform_update_shop_now(uuid, boolean) to authenticated;
