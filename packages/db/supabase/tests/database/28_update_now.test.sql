-- 0062: "Update now" from HQ. A required version for all shops or for one shop makes the offer
-- 'must_update', so the shop installs at once; other shops are not affected by one shop's setting.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

insert into app_releases (app, version, channel, artifact_url, signature, published_at)
values ('local', '9.9.1', 'stable', '/hq/download/nuskha-local-9.9.1.tar.gz', 'sig', now());

select is((app.release_offer(tests.id('tenant_a'), 'local', '9.9.0') ->> 'must_update')::boolean, false, 'a new version alone is not urgent');
select is(app.required_version(tests.id('tenant_a'), 'local'), null, 'no required version yet');

insert into platform_settings (key, value) values ('min_app_version.local.' || tests.id('tenant_a'), '"9.9.1"');
select is(app.required_version(tests.id('tenant_a'), 'local'), '9.9.1', 'this shop must update');
select is((app.release_offer(tests.id('tenant_a'), 'local', '9.9.0') ->> 'must_update')::boolean, true, 'its offer says install now');
select is((app.release_offer(tests.id('tenant_a'), 'local', '9.9.1') ->> 'must_update')::boolean, false, 'not once it runs that version');
select is(app.required_version(tests.id('tenant_b'), 'local'), null, 'another shop is not affected');

insert into platform_settings (key, value) values ('min_app_version.local', '"9.9.0"') on conflict (key) do update set value = excluded.value;
select is(app.required_version(tests.id('tenant_a'), 'local'), '9.9.1', 'the higher of shop and all-shops wins');
select is(app.required_version(tests.id('tenant_b'), 'local'), '9.9.0', 'all shops get the all-shops version');

select * from finish();
rollback;
