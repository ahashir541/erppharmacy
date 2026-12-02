-- Settings → Pharmacy: the owner edits the shop's own details (address and phone on bills, owner's
-- name and mobile, city). The pharmacy's name comes from its Nuskha licence and is changed in HQ.

create or replace function public.save_shop_details(p_branch uuid, p jsonb) returns void
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_begin('settings.manage');
  tid uuid := app.tenant_id();
begin
  if not exists (select 1 from branches where id = p_branch and tenant_id = tid) then
    raise exception 'Branch not found' using errcode = 'P0002';
  end if;
  if p ? 'owner_name' and coalesce(trim(p ->> 'owner_name'), '') = '' then
    raise exception 'Owner name is required' using errcode = '22023';
  end if;
  if p ? 'owner_phone' and coalesce(trim(p ->> 'owner_phone'), '') !~ '^[0-9+\- ]{7,20}$' then
    raise exception 'Enter a mobile number like 0300 1234567' using errcode = '22023';
  end if;
  update branches set
    address = case when p ? 'address' then coalesce(trim(p ->> 'address'), '') else address end,
    phone   = case when p ? 'phone' then nullif(trim(p ->> 'phone'), '') else phone end
  where id = p_branch and tenant_id = tid;
  update tenants set
    owner_name  = case when p ? 'owner_name' then trim(p ->> 'owner_name') else owner_name end,
    owner_phone = case when p ? 'owner_phone' then trim(p ->> 'owner_phone') else owner_phone end,
    city        = case when p ? 'city' then coalesce(trim(p ->> 'city'), '') else city end
  where id = tid;
end $$;

revoke all on function public.save_shop_details(uuid, jsonb) from public, anon;
grant execute on function public.save_shop_details(uuid, jsonb) to authenticated;
