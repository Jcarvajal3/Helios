-- ═══════════════════════════════════════════════════════════════════════════
-- Helios — Los centros médicos no reciben comisiones del personal
--
-- Decisión de Javier (2026-12-10):
--   · Un especialista afiliado a un centro médico (`merchants.medical_center_id
--     is not null`) no genera comisión del personal (`staff_commission_usd = 0`),
--     sin importar el parámetro global ni condiciones heredadas.
--   · Se eliminan las RPCs `center_commissions` y `center_commission_items`
--     que servían a la pestaña de comisiones del panel del centro médico.
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.helios_staff_commission_for(p_merchant_id uuid, p_on date)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when exists (
      select 1
      from public.merchants m
      where m.id = p_merchant_id
        and m.medical_center_id is not null
    ) then 0::numeric(18,4)
    else coalesce(
      (select t.staff_commission_usd from public.helios_terms_at(p_merchant_id, p_on) t),
      (select p.value
         from public.business_parameters p
        where p.key = 'staff_commission_usd' and p.effective_from <= p_on
        order by p.effective_from desc
        limit 1),
      0.50
    )::numeric(18,4)
  end;
$$;

revoke all on function public.helios_staff_commission_for(uuid, date) from public, anon, authenticated;
grant execute on function public.helios_staff_commission_for(uuid, date) to service_role;

drop function if exists public.center_commissions(uuid, date, date, uuid);
drop function if exists public.center_commission_items(uuid, date, date, uuid, uuid);
