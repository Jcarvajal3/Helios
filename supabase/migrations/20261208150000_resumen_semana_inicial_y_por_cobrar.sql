-- ============================================================================
-- Helios — Métricas › Semana › Resumen: inicial ya cobrada y por cobrar en
-- cuotas 1 y 2
--
-- Desde la inicial del 50% (2026-11-12), cada financiamiento confirmado
-- arranca con la inicial (cuota 0) ya pagada y 2 cuotas por cobrar (1 y 2).
-- En Semana › Resumen:
--   · «Cobrado en inicial» muestra lo ya cobrado en cuota 0 (con su parte
--     financiada y su Comisión Helios + IVA);
--   · «Total a cobrar» muestra solo lo correspondiente a las cuotas 1 y 2
--     (sin la inicial, con su desglose);
--   · `payable_usd` conserva el total completo (`financed_usd + fee_usd`)
--     para no romper las invariantes contables existentes, y se añaden
--     `inicial_*` y `a_cobrar_*` en `metricas.semana_resumen_tramo`.
-- ============================================================================

create or replace function metricas.semana_resumen_tramo(
  p_desde       date,
  p_hasta       date,
  p_merchant_id uuid default null,
  p_corte       timestamptz default null
)
returns jsonb
language sql
stable
as $$
  with
  consumos_tramo as (
    select k.charge_id,
           k.financed_usd,
           k.fee_usd,
           k.payable_usd,
           k.servicio_usd,
           k.iva_usd
    from metricas.consumos k
    where k.business_date between p_desde and p_hasta
      and (p_merchant_id is null or k.merchant_id = p_merchant_id)
      and (p_corte is null or k.confirmed_at <= p_corte)
  ),
  consumo as (
    select count(*)::integer                  as consumos,
           coalesce(sum(k.financed_usd), 0)   as financed,
           coalesce(sum(k.fee_usd), 0)        as fee,
           coalesce(sum(k.payable_usd), 0)    as payable,
           coalesce(sum(k.servicio_usd), 0)   as servicio,
           coalesce(sum(k.iva_usd), 0)        as iva
    from consumos_tramo k
  ),
  cuotas_tramo as (
    select coalesce(sum(i.amount_usd) filter (where i.sequence = 0 and i.status = 'paid'), 0)                   as inicial_payable,
           coalesce(sum(i.financed_usd) filter (where i.sequence = 0 and i.status = 'paid'), 0)                 as inicial_financed,
           coalesce(sum(i.amount_usd - i.financed_usd) filter (where i.sequence = 0 and i.status = 'paid'), 0)  as inicial_fee,
           coalesce(sum(i.amount_usd) filter (where i.sequence > 0), 0)                                         as a_cobrar_payable,
           coalesce(sum(i.financed_usd) filter (where i.sequence > 0), 0)                                       as a_cobrar_financed,
           coalesce(sum(i.amount_usd - i.financed_usd) filter (where i.sequence > 0), 0)                        as a_cobrar_fee
    from public.installments i
    join consumos_tramo k on k.charge_id = i.charge_id
    where not i.is_test
  ),
  quienes as (
    -- Las personas salen de las cuotas: en un grupo, todas las que pagan.
    select count(distinct q.user_id)::integer as personas
    from metricas.cuotas q
    where q.business_date between p_desde and p_hasta
      and (p_merchant_id is null or q.merchant_id = p_merchant_id)
      and (p_corte is null or exists (
            select 1 from metricas.consumos k
            where k.charge_id = q.charge_id and k.confirmed_at <= p_corte))
  ),
  estrenos as (
    select count(distinct pl.user_id)::integer as nuevas
    from metricas.personas_por_local pl
    where pl.primer_dia between p_desde and p_hasta
      and (p_merchant_id is null or pl.merchant_id = p_merchant_id)
      and (p_corte is null or exists (
            select 1 from metricas.cuotas q
            join metricas.consumos k on k.charge_id = q.charge_id
            where q.user_id = pl.user_id and q.merchant_id = pl.merchant_id
              and k.confirmed_at <= p_corte))
  )
  select jsonb_build_object(
    'financed_usd',          c.financed,
    'fee_usd',               c.fee,
    'payable_usd',           c.payable,
    'servicio_usd',          c.servicio,
    'iva_usd',               c.iva,
    'inicial_payable_usd',   qt.inicial_payable,
    'inicial_financed_usd',  qt.inicial_financed,
    'inicial_fee_usd',       qt.inicial_fee,
    'a_cobrar_payable_usd',  qt.a_cobrar_payable,
    'a_cobrar_financed_usd', qt.a_cobrar_financed,
    'a_cobrar_fee_usd',      qt.a_cobrar_fee,
    'consumos',              c.consumos,
    'ticket_medio_usd',      case when c.consumos > 0 then round(c.financed / c.consumos, 2) end,
    'personas',              p.personas,
    'nuevas',                e.nuevas
  )
  from consumo c, cuotas_tramo qt, quienes p, estrenos e;
$$;

comment on function metricas.semana_resumen_tramo(date, date, uuid, timestamptz) is
  'Métricas › Semana › Resumen: las cifras de un tramo de días operativos (de todos los locales o de uno). financed_usd = consumo sin fee; fee_usd = payable − financed (con IVA); payable_usd = total de los financiamientos (inicial + cuotas 1 y 2); servicio_usd = fee sin IVA; iva_usd = fee − servicio; inicial_* = lo ya cobrado en inicial (sequence = 0); a_cobrar_* = cuotas 1 y 2 (sin la inicial); consumos; ticket_medio_usd (sin fee); personas por sus cuotas; nuevas = personas cuya primera cuota en un local cae en el tramo (contadas una vez). Con p_corte, solo los consumos confirmados hasta ese instante. Lee de metricas.consumos, public.installments, metricas.cuotas y metricas.personas_por_local.';

revoke all on function metricas.semana_resumen_tramo(date, date, uuid, timestamptz) from public, anon, authenticated;

comment on function public.admin_metricas_semana_resumen(date, uuid) is
  'Métricas › Semana › Resumen: de la semana de p_semana (lunes a domingo, día operativo; la en curso hasta hoy), de todos los locales o de uno, el total financiado (financed_usd, sin comisión), la Comisión Helios con su IVA (fee_usd), el total de los financiamientos (payable_usd), lo ya cobrado en inicial (inicial_*), lo por cobrar en cuotas 1 y 2 (a_cobrar_*), los consumos y las personas que se financiaron (por sus cuotas); la anterior, hasta el mismo momento si la elegida está en curso (anterior.corte = now() − 7 días) o entera si no; las 8 últimas semanas para la chispa; y una fila por día y local con consumos, personas, nuevas en el local, las tres cifras de dinero y el ticket medio sin comisión. Lee de metricas.* (metricas.semana_resumen_tramo).';
