-- 0045: Munshi on the owner's WhatsApp.
-- The owner sends "LINK <view code>" to Nuskha's WhatsApp number once (the view code is in
-- Settings → Owner's laptop). That number is then tied to the pharmacy's live copy (0038), and
-- every question gets an answer from it. Only the WhatsApp function (service role) uses these.
create table if not exists app.wa_links (
  phone      text primary key,          -- the owner's WhatsApp number, digits only (e.g. 923001234567)
  view_hash  text not null,             -- which live copy (app.owner_mirrors.view_hash)
  linked_at  timestamptz not null default now(),
  last_at    timestamptz
);
alter table app.wa_links enable row level security;

create or replace function public.wa_link(p_phone text, p_view_code text) returns jsonb
language plpgsql security definer set search_path = public, app as $$
declare m app.owner_mirrors; h text := app.sha(upper(trim(coalesce(p_view_code, ''))));
begin
  select * into m from app.owner_mirrors where view_hash = h;
  if not found then return jsonb_build_object('ok', false); end if;
  insert into app.wa_links (phone, view_hash) values (p_phone, h)
  on conflict (phone) do update set view_hash = excluded.view_hash, linked_at = now();
  return jsonb_build_object('ok', true, 'pharmacy', m.meta ->> 'pharmacy');
end $$;

create or replace function public.wa_unlink(p_phone text) returns boolean
language sql security definer set search_path = public, app as $$
  with d as (delete from app.wa_links where phone = p_phone returning 1) select exists (select 1 from d)
$$;

-- The live copy for this WhatsApp number (null if not linked, or the shop changed its view code).
create or replace function public.wa_mirror(p_phone text) returns jsonb
language plpgsql security definer set search_path = public, app as $$
declare l app.wa_links; m app.owner_mirrors;
begin
  select * into l from app.wa_links where phone = p_phone;
  if not found then return null; end if;
  select * into m from app.owner_mirrors where view_hash = l.view_hash;
  if not found then return null; end if;
  update app.wa_links set last_at = now() where phone = p_phone;
  return jsonb_build_object('meta', m.meta, 'parts', m.parts, 'pushed_at', m.pushed_at, 'now', now());
end $$;

revoke all on function public.wa_link(text, text) from public;
revoke all on function public.wa_unlink(text) from public;
revoke all on function public.wa_mirror(text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.wa_link(text, text) to service_role';
    execute 'grant execute on function public.wa_unlink(text) to service_role';
    execute 'grant execute on function public.wa_mirror(text) to service_role';
  end if;
end $$;
