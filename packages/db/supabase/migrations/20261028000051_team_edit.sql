-- 0051 (1.2.10): Team → Edit: change a staff member's name, mobile and role.

create or replace function public.office_team() returns jsonb
language sql stable security invoker set search_path = public, app as $$
  select app.rows(jsonb_agg(to_jsonb(x) order by x.kind desc, x.full_name)) from (
    select u.id, u.full_name, u.kind, u.status, u.phone,
           (select string_agg(r.name || coalesce(' @ ' || b.name, ' (all branches)'), ', ') from user_roles ur join roles r on r.id = ur.role_id
              left join branches b on b.id = ur.branch_id where ur.user_id = u.id and ur.archived_at is null) roles,
           u.id in (select public.staff_with_pin()) has_pin,
           -- The role shown in Edit (staff have one; Nuskha keeps it that way).
           (select ur.role_id from user_roles ur where ur.user_id = u.id and ur.archived_at is null order by ur.created_at desc limit 1) role_id,
           (select ur.branch_id is null from user_roles ur where ur.user_id = u.id and ur.archived_at is null order by ur.created_at desc limit 1) all_branches,
           (select max(coalesce(last_active_at, started_at)) from user_sessions s where s.user_id = u.id) last_seen
    from users u where u.archived_at is null) x
$$;

-- Name and mobile of a staff member (the owner's are changed in Settings → Shop).
create or replace function public.update_staff(p_user uuid, p_full_name text, p_phone text default null) returns void
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_begin('staff.manage');
  target users := app.own_user(p_user);
begin
  if target.is_primary_owner then raise exception 'Change the owner''s name in Settings' using errcode = 'P0001'; end if;
  if coalesce(trim(p_full_name), '') = '' then raise exception 'Name is required' using errcode = '22023'; end if;
  update users set full_name = trim(p_full_name), phone = nullif(trim(coalesce(p_phone, '')), '') where id = target.id;
end $$;

-- One role per staff member: the new role replaces the old ones, in one step.
create or replace function public.set_staff_role(p_user uuid, p_role uuid, p_branch uuid default null) returns void
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_begin('staff.manage');
  tid uuid := app.tenant_id();
  target users := app.own_user(p_user);
begin
  if target.is_primary_owner then raise exception 'The owner''s role cannot be changed' using errcode = 'P0001'; end if;
  if not exists (select 1 from roles where id = p_role and tenant_id = tid and archived_at is null and template_code is distinct from 'owner') then
    raise exception 'Role not found' using errcode = 'P0002';
  end if;
  if p_branch is not null and not exists (select 1 from branches where id = p_branch and tenant_id = tid) then
    raise exception 'Branch not found' using errcode = 'P0002';
  end if;
  update user_roles set archived_at = now()
  where user_id = target.id and archived_at is null and not (role_id = p_role and branch_id is not distinct from p_branch);
  insert into user_roles (tenant_id, user_id, role_id, branch_id, created_by)
  values (tid, target.id, p_role, p_branch, uid)
  on conflict (user_id, role_id, branch_id) do update set archived_at = null;
end $$;

revoke all on function public.update_staff(uuid, text, text) from public, anon;
revoke all on function public.set_staff_role(uuid, uuid, uuid) from public, anon;
grant execute on function public.update_staff(uuid, text, text) to authenticated;
grant execute on function public.set_staff_role(uuid, uuid, uuid) to authenticated;
