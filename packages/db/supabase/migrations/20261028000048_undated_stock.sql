-- Stock with no expiry date (allowed since 1.0.3: "batch and expiry optional") was counted on the
-- shelf but never as sellable, so the counter said "Out of stock" for it. No expiry date = it does not
-- expire. Dated batches still sell first (FEFO); undated ones after them.

create or replace view product_stock with (security_invoker = true) as
select sb.tenant_id, sb.branch_id, sb.product_id,
       sum(sb.qty_base)::bigint as qty_base,
       sum(sb.qty_base) filter (where b.expiry_date is null or b.expiry_date >= current_date)::bigint as sellable_qty_base,
       min(b.expiry_date) filter (where sb.qty_base > 0 and b.expiry_date >= current_date) as nearest_expiry
from stock_balances sb
join batches b on b.id = sb.batch_id
group by sb.tenant_id, sb.branch_id, sb.product_id;

create or replace function app.pos_stock(p_product uuid, p_branch uuid)
returns table (batch_id uuid, batch_number text, expiry_date date, qty_base bigint)
language sql stable security definer set search_path = public, app as $$
  select b.id, b.batch_number, b.expiry_date, sb.qty_base
  from stock_balances sb join batches b on b.id = sb.batch_id
  where sb.product_id = p_product and sb.branch_id = p_branch and sb.qty_base > 0
    and (b.expiry_date is null or b.expiry_date >= app.business_date(p_branch))
    and not exists (select 1 from batch_blocks bb where bb.batch_id = b.id and bb.lifted_at is null
                    and (bb.branch_id is null or bb.branch_id = p_branch))
$$;
