-- 0051: Team → Edit. The owner renames a salesman, changes their mobile and makes them a manager;
-- the old role goes, the new one stays (one role each). The owner's own role cannot be changed.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok(format($q$select public.update_staff(%L, 'Ali Raza Khan', '03001234567')$q$, tests.id('salesman_a')), 'the owner renames a salesman');
select is((select full_name || ' ' || phone from users where id = tests.id('salesman_a')), 'Ali Raza Khan 03001234567', 'name and mobile saved');

select tests.keep('mgr', to_jsonb((select id from roles where tenant_id = tests.id('tenant_a') and name ilike 'manager%' and archived_at is null limit 1)));
select lives_ok(format($q$select public.set_staff_role(%L, %L, %L)$q$, tests.id('salesman_a'), tests.kept('mgr') #>> '{}', tests.id('branch_a1')),
                'and makes them a manager');
select is((select count(*) from user_roles where user_id = tests.id('salesman_a') and archived_at is null), 1::bigint, 'one role only');
select is((select role_id from user_roles where user_id = tests.id('salesman_a') and archived_at is null), (tests.kept('mgr') #>> '{}')::uuid, 'the new role');
select is((select x ->> 'role_id' from jsonb_array_elements(public.office_team()) x where (x ->> 'id')::uuid = tests.id('salesman_a')),
          tests.kept('mgr') #>> '{}', 'Team shows the new role for Edit');

select throws_ok(format($q$select public.set_staff_role(%L, %L, null)$q$, tests.id('owner_a'), tests.kept('mgr') #>> '{}'), 'P0001', null,
                 'the owner''s role cannot be changed');
select throws_ok(format($q$select public.update_staff(%L, '')$q$, tests.id('salesman_a')), '22023', null, 'a name is required');
reset role;

-- A counter PC cannot edit staff.
select tests.as_device(tests.id('auth_device_a1'));
select throws_ok(format($q$select public.update_staff(%L, 'Hacked')$q$, tests.id('salesman_a')), '42501', null, 'a counter cannot edit staff');
reset role;

select * from finish();
rollback;
