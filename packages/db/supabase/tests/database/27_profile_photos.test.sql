-- 0054: profile pictures. The owner puts up their own photo and a salesman's; a salesman signed in
-- on the counter changes their own. The photo shows in the sign-in list (pos_context) and in Team.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok(format($q$select public.set_user_photo(%L, 'data:image/jpeg;base64,AAAA')$q$, tests.id('owner_a')), 'the owner sets their own photo');
select is(public.office_me() ->> 'photo', 'data:image/jpeg;base64,AAAA', 'the top bar sees it');
select lives_ok(format($q$select public.set_user_photo(%L, 'data:image/jpeg;base64,BBBB')$q$, tests.id('salesman_a')), 'and a salesman''s');
select is((select x ->> 'photo' from jsonb_array_elements(public.office_team()) x where (x ->> 'id')::uuid = tests.id('salesman_a')),
          'data:image/jpeg;base64,BBBB', 'Team shows it');
select throws_ok(format($q$select public.set_user_photo(%L, 'javascript:alert(1)')$q$, tests.id('salesman_a')), '23514', null, 'only images');
reset role;

select tests.as_device(tests.id('auth_device_a1'));
select is((select x ->> 'photo' from jsonb_array_elements(public.pos_context() -> 'staff') x where (x ->> 'id')::uuid = tests.id('salesman_a')),
          'data:image/jpeg;base64,BBBB', 'the sign-in screen shows the photo');
select tests.keep('sid', to_jsonb(public.start_staff_session(tests.id('salesman_a'))));
select lives_ok(format($q$select public.set_my_photo(%L, 'data:image/jpeg;base64,CCCC')$q$, tests.kept('sid') #>> '{}'), 'the salesman changes their own photo');
select is((select photo from users where id = tests.id('salesman_a')), 'data:image/jpeg;base64,CCCC', 'saved');
select lives_ok(format($q$select public.set_my_photo(%L, '')$q$, tests.kept('sid') #>> '{}'), 'and can remove it');
select is((select photo from users where id = tests.id('salesman_a')), null, 'removed');
select throws_ok(format($q$select public.set_my_photo(%L, 'data:image/jpeg;base64,DDDD')$q$, gen_random_uuid()), '42501', null, 'not without a sign-in');
reset role;

select * from finish();
rollback;
