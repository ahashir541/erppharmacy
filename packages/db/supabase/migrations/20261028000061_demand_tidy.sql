-- Demands: removing the last item closes the empty demand, and a second click on an item already
-- removed is not an error.
create or replace function public.demand_set_qty(p_line uuid, p_qty bigint) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('purchases.orders'); l po_lines;
begin
  select * into l from po_lines where id = p_line and tenant_id = app.tenant_id();
  if not found then return; end if;   -- already removed
  if not exists (select 1 from purchase_orders where id = l.purchase_order_id and status in ('draft', 'sent')) then
    raise exception 'This order was already received or cancelled' using errcode = 'P0001';
  end if;
  if coalesce(p_qty, 0) <= 0 then
    if not exists (select 1 from purchase_orders where id = l.purchase_order_id and status = 'draft') then
      raise exception 'This order was already sent: change the quantity, or cancel the order' using errcode = 'P0001';
    end if;
    perform set_config('app.purge', 'on', true);
    delete from po_lines where id = l.id;
    perform set_config('app.purge', '', true);
    if not exists (select 1 from po_lines where purchase_order_id = l.purchase_order_id) then
      update purchase_orders set status = 'cancelled', notes = concat_ws(E'\n', notes, 'Emptied') where id = l.purchase_order_id;
    end if;
  else update po_lines set qty = p_qty where id = l.id; end if;
  update purchase_orders set updated_at = now() where id = l.purchase_order_id;
end $$;

-- Demands left empty by an earlier version are closed too.
update purchase_orders po set status = 'cancelled'
where po.status = 'draft' and po.notes = 'Demand' and not exists (select 1 from po_lines pl where pl.purchase_order_id = po.id);
