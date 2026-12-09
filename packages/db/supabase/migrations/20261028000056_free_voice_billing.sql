-- Every shop may try voice billing without Nuskha Pro: 'voice_free' uses per month (5 by default).
-- More needs Pro ('nuskha_ai'). Nuskha HQ → a pharmacy → Features & limits changes the count per shop.
insert into features (code, module, name, description, kind) values
  ('voice_free', 'ai', 'Free voice billing', 'Voice bills per month without Nuskha Pro. Limit = uses per month.', 'limit')
on conflict (code) do nothing;
insert into plan_features (plan_id, feature_code, enabled, limit_value)
select p.id, 'voice_free', true, 5 from plans p
on conflict do nothing;
