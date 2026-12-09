-- Return at the counter: the bills that match what is typed so far (bill number, its digits, or the
-- customer's name), newest first, so one letter already shows a list that narrows as you type.
create or replace function public.pos_recent_bills(p_q text) returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare days int; q text := trim(coalesce(p_q, ''));
begin
  if app.current_device_id() is null then raise exception 'Returns are taken on a registered counter PC' using errcode = '42501'; end if;
  days := coalesce((app.setting(app.tenant_id(), app.device_branch_id(), 'pos.recent_bills_days') #>> '{}')::int, 7);
  return (select app.rows(jsonb_agg(jsonb_build_object('invoice_number', x.invoice_number, 'sold_at', x.sold_at, 'grand_total', x.grand_total,
            'customer', x.customer, 'items', x.items) order by x.sold_at desc)) from (
    select s.invoice_number, s.sold_at, s.grand_total, c.name customer,
           (select count(*) from sale_lines sl where sl.sale_id = s.id)::int items
    from sales s left join customers c on c.id = s.customer_id
    where s.tenant_id = app.tenant_id() and s.branch_id = app.device_branch_id() and s.status <> 'voided'
      and s.sold_at >= now() - make_interval(days => days)
      and (q = '' or s.invoice_number ilike '%' || q || '%' or c.name ilike '%' || q || '%')
    order by s.sold_at desc limit 30) x);
end $$;
