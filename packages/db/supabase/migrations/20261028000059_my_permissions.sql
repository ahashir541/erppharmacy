-- The signed-in person's permissions, so the back office shows a manager only the pages their role allows.
create or replace function public.my_permissions() returns text[]
language sql stable security definer set search_path = public, app as $$
  select coalesce(array_agg(p.code order by p.code), '{}') from permissions p where app.has_perm(p.code)
$$;
revoke all on function public.my_permissions() from public, anon;
grant execute on function public.my_permissions() to authenticated;

-- The purchase price of one smallest unit, shown next to the item on the counter screen for the owner
-- and managers (never printed on the bill): the latest purchase, else the product's trade price.
create or replace function public.pos_product_cost(p_product uuid) returns bigint
language sql stable security definer set search_path = public, app as $$
  select coalesce(
    (select round(l.total_cost::numeric / nullif(l.qty_base, 0))::bigint from batch_cost_layers l join batches b on b.id = l.batch_id
      where b.product_id = p_product and b.tenant_id = app.tenant_id() and l.qty_base > 0 and l.total_cost > 0 order by l.occurred_at desc limit 1),
    (select cp.amount from current_product_prices cp join product_units pu on pu.id = cp.product_unit_id
      where cp.product_id = p_product and cp.price_kind = 'trade' and pu.factor_to_base = 1 limit 1))
$$;
revoke all on function public.pos_product_cost(uuid) from public, anon;
grant execute on function public.pos_product_cost(uuid) to authenticated;

-- A manager in the back office on Nuskha Local: the shop's own server signs them in with the claim
-- 'nuskha_staff' (their user id; Supabase sign-ins cannot carry this top-level claim). Their role's
-- permissions then decide every page and every change, as for any staff member.
create or replace function app.current_user_id() returns uuid
language sql stable security definer set search_path = public, app as $$
  select coalesce(
    (select u.id from users u join tenants t on t.id = u.tenant_id
     where u.auth_user_id = auth.uid() and u.kind = 'owner'
       and u.tenant_id = nullif(auth.jwt() ->> 'tenant_id', '')::uuid
       and coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
       and u.status = 'active' and u.archived_at is null and t.status <> 'cancelled'),
    (select u.id from users u join tenants t on t.id = u.tenant_id
     where u.id = nullif(auth.jwt() ->> 'nuskha_staff', '')::uuid and u.kind = 'staff'
       and u.tenant_id = nullif(auth.jwt() ->> 'tenant_id', '')::uuid
       and coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
       and u.status = 'active' and u.archived_at is null and t.status <> 'cancelled'))
$$;
