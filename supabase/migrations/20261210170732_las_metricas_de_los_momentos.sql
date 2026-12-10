-- ============================================================================
-- Helios — Métricas › Momentos
--
-- Compara los momentos clave de la política de pagos del paciente (por ejemplo:
-- 0 % inicial con cuotas semanales a 7 días, 0 % inicial con cuotas cada 14
-- días, y 50 % inicial con cuotas cada 14 días).
--
-- Cada orden confirmada (de `metricas.consumos`) se clasifica por SUS reglas
-- reales, no por fechas fijas de calendario:
--   · `inicial_pct`    = `round(coalesce(charges.down_payment_pct, 0))`
--   · `intervalo_dias` = `min(installments.due_date) - charges.business_date`
--                        de su cuota 1 (`sequence = 1`)
-- Así el día de un cambio (como el 2026-11-17, cuando convivieron v3 y v4) no
-- se mezclan órdenes de condiciones distintas, y si en el futuro cambian la
-- inicial o el plazo aparece automáticamente un nuevo momento.
--
-- Cada momento entrega:
--   · `inicial`    cuota 0 ya cobrada (`sequence = 0`, `status = 'paid'`),
--                  con su desglose (`payable_usd`, `financed_usd`, `fee_usd`),
--                  separada para no distorsionar la comparación de cuotas;
--   · `a_cobrar`   las cuotas 1 y 2 (`metricas.cuotas`, `sequence > 0`) con
--                  la misma forma que `admin_metricas_cohortes` (5 estados,
--                  cobrado, falta y desgloses);
--   · `cuotas`     el detalle por cuota (1 y 2) en sus 5 estados;
--   · `impago`     el impago al terminar la gracia (`late_fee_grace_days`) y
--                  a 30 días de cuota 1, cuota 2 y «cuota 2 de quien pagó la 1»
--                  (`previous_paid`), con las mismas fórmulas que
--                  `admin_first_payment_default`;
--   · `curvas`     la curva acumulada de cobro por día relativo al vencimiento
--                  (−6 … +14) para cuota 1 y cuota 2, medida sobre las cuotas
--                  que ya cerraron ese día (`due_date + dia < hoy`) e indicando
--                  cuántas cuotas cerraron (`cuotas_cerradas` de `cuotas_totales`)
--                  para que un momento en curso se lea con transparencia.
-- ============================================================================

create or replace function metricas.momentos_json(p_merchant_id uuid default null)
returns jsonb
language sql
stable
as $$
  with
  param as (
    select metricas.hoy()                                                                  as hoy,
           round(coalesce(public.helios_down_payment_pct_at(metricas.hoy()), 0))::integer  as actual_inicial_pct,
           public.helios_installment_interval_days()::integer                              as actual_intervalo_dias,
           public.helios_late_fee_grace_days()::integer                                    as gracia_impago,
           30::integer                                                                     as dias_tarde
  ),
  ordenes as (
    select k.charge_id,
           k.business_date,
           k.merchant_id,
           k.financed_usd,
           round(coalesce(c.down_payment_pct, 0))::integer as inicial_pct,
           coalesce((
             select (min(i.due_date) - c.business_date)::integer
             from public.installments i
             where i.charge_id = k.charge_id
               and i.sequence = 1
               and not i.is_test
           ), 7)::integer as intervalo_dias
    from metricas.consumos k
    join public.charges c on c.id = k.charge_id
    where p_merchant_id is null or k.merchant_id = p_merchant_id
  ),
  ordenes_con_clave as (
    select o.*,
           format('ini_%s_d_%s', o.inicial_pct, o.intervalo_dias) as clave
    from ordenes o
  ),
  resumen as (
    select o.clave,
           o.inicial_pct,
           o.intervalo_dias,
           min(o.business_date)                  as desde,
           max(o.business_date)                  as hasta,
           count(*)::integer                     as consumos,
           coalesce(sum(o.financed_usd), 0)      as financed_usd
    from ordenes_con_clave o
    group by o.clave, o.inicial_pct, o.intervalo_dias
  ),
  inicial as (
    select o.clave,
           count(*)::integer                                         as cuotas,
           count(distinct i.user_id)::integer                        as personas,
           coalesce(sum(i.amount_usd), 0)::numeric                   as payable_usd,
           coalesce(sum(i.financed_usd), 0)::numeric                 as financed_usd,
           coalesce(sum(i.amount_usd - i.financed_usd), 0)::numeric  as fee_usd
    from ordenes_con_clave o
    join public.installments i on i.charge_id = o.charge_id
    where i.sequence = 0
      and i.status = 'paid'
      and not i.is_test
    group by o.clave
  ),
  cuotas_base as materialized (
    select o.clave,
           q.charge_id,
           q.user_id,
           q.sequence,
           q.due_date,
           q.payable_usd,
           q.financed_usd,
           q.fee_usd,
           q.status,
           q.pagada_dia,
           q.estado_hoy
    from metricas.cuotas q
    join ordenes_con_clave o on o.charge_id = q.charge_id
  ),
  cobro as materialized (
    select q.clave,
           case when grouping(q.sequence) = 0 then q.sequence end     as sequence,
           case when grouping(q.estado_hoy) = 0 then q.estado_hoy end as estado,
           count(*)::integer                                          as cuotas,
           count(distinct q.user_id)::integer                         as personas,
           coalesce(sum(q.payable_usd), 0)::numeric                   as payable_usd,
           coalesce(sum(q.financed_usd), 0)::numeric                  as financed_usd,
           coalesce(sum(q.fee_usd), 0)::numeric                       as fee_usd,
           min(q.due_date)                                            as vence_desde,
           max(q.due_date)                                            as vence_hasta,
           (count(distinct q.user_id) filter (where q.estado_hoy in ('a_tiempo', 'tarde')))::integer      as personas_cobrado,
           (count(distinct q.user_id) filter (where q.estado_hoy in ('vencida', 'por_vencer')))::integer  as personas_falta
    from cuotas_base q
    group by grouping sets (
      (q.clave, q.sequence),
      (q.clave, q.sequence, q.estado_hoy),
      (q.clave),
      (q.clave, q.estado_hoy)
    )
  ),
  estados as (
    select t.clave,
           t.sequence,
           jsonb_object_agg(e.estado, jsonb_build_object(
             'cuotas',       coalesce(x.cuotas, 0),
             'personas',     coalesce(x.personas, 0),
             'payable_usd',  coalesce(x.payable_usd, 0),
             'financed_usd', coalesce(x.financed_usd, 0),
             'fee_usd',      coalesce(x.fee_usd, 0)
           ))                                                                                as obj,
           coalesce(sum(x.payable_usd)  filter (where e.estado in ('a_tiempo', 'tarde')), 0) as cobrado,
           coalesce(sum(x.financed_usd) filter (where e.estado in ('a_tiempo', 'tarde')), 0) as cobrado_financed,
           coalesce(sum(x.fee_usd)      filter (where e.estado in ('a_tiempo', 'tarde')), 0) as cobrado_fee,
           coalesce(sum(x.cuotas)       filter (where e.estado in ('a_tiempo', 'tarde')), 0) as cobrado_cuotas,
           coalesce(sum(x.payable_usd)  filter (where e.estado in ('vencida', 'por_vencer')), 0) as falta,
           coalesce(sum(x.financed_usd) filter (where e.estado in ('vencida', 'por_vencer')), 0) as falta_financed,
           coalesce(sum(x.fee_usd)      filter (where e.estado in ('vencida', 'por_vencer')), 0) as falta_fee,
           coalesce(sum(x.cuotas)       filter (where e.estado in ('vencida', 'por_vencer')), 0) as falta_cuotas,
           coalesce(sum(x.payable_usd)  filter (where e.estado = 'a_tiempo'), 0)             as a_tiempo,
           coalesce(sum(x.payable_usd)  filter (where e.estado = 'vencida'), 0)              as vencido
    from cobro t
    cross join unnest(array['a_tiempo', 'tarde', 'vencida', 'por_vencer', 'perdida']) e(estado)
    left join cobro x
      on x.clave = t.clave
     and x.sequence is not distinct from t.sequence
     and x.estado = e.estado
    where t.estado is null
    group by t.clave, t.sequence
  ),
  cuotas_json as (
    select t.clave,
           jsonb_agg(jsonb_build_object(
             'sequence',     t.sequence,
             'vence_desde',  t.vence_desde,
             'vence_hasta',  t.vence_hasta,
             'cuotas',       t.cuotas,
             'personas',     t.personas,
             'payable_usd',  t.payable_usd,
             'financed_usd', t.financed_usd,
             'fee_usd',      t.fee_usd,
             'cobrado_pct',  round(100 * e.cobrado  / nullif(t.payable_usd, 0), 2),
             'a_tiempo_pct', round(100 * e.a_tiempo / nullif(t.payable_usd, 0), 2),
             'vencido_pct',  round(100 * e.vencido  / nullif(t.payable_usd, 0), 2),
             'estados',      e.obj
           ) order by t.sequence) as arr
    from cobro t
    join estados e
      on e.clave = t.clave
     and e.sequence = t.sequence
    where t.estado is null
      and t.sequence is not null
    group by t.clave
  ),
  total as (
    select t.clave,
           t.personas,
           jsonb_build_object(
             'cuotas',       t.cuotas,
             'personas',     t.personas,
             'payable_usd',  t.payable_usd,
             'financed_usd', t.financed_usd,
             'fee_usd',      t.fee_usd,
             'vence_desde',  t.vence_desde,
             'vence_hasta',  t.vence_hasta,
             'cobrado_pct',  round(100 * e.cobrado  / nullif(t.payable_usd, 0), 2),
             'a_tiempo_pct', round(100 * e.a_tiempo / nullif(t.payable_usd, 0), 2),
             'vencido_pct',  round(100 * e.vencido  / nullif(t.payable_usd, 0), 2),
             'falta_pct',    round(100 * e.falta    / nullif(t.payable_usd, 0), 2),
             'cobrado', jsonb_build_object(
               'cuotas',       e.cobrado_cuotas,
               'personas',     t.personas_cobrado,
               'payable_usd',  e.cobrado,
               'financed_usd', e.cobrado_financed,
               'fee_usd',      e.cobrado_fee
             ),
             'falta', jsonb_build_object(
               'cuotas',       e.falta_cuotas,
               'personas',     t.personas_falta,
               'payable_usd',  e.falta,
               'financed_usd', e.falta_financed,
               'fee_usd',      e.falta_fee
             ),
             'estados', e.obj
           ) as obj
    from cobro t
    join estados e
      on e.clave = t.clave
     and e.sequence is null
    where t.estado is null
      and t.sequence is null
  ),
  impago_base as (
    select q.clave,
           q.sequence,
           q.financed_usd,
           q.due_date + p.gracia_impago < p.hoy as madura,
           q.due_date + p.dias_tarde    < p.hoy as madura_30,
           q.status = 'paid' and (q.pagada_dia is null or q.pagada_dia <= q.due_date + p.gracia_impago) as pagada_en_gracia,
           q.status = 'paid' and (q.pagada_dia is null or q.pagada_dia <= q.due_date + p.dias_tarde)    as pagada_a_30,
           case when q.sequence > 1 then coalesce(
             ant.status = 'paid' and (ant.pagada_dia is null or ant.pagada_dia <= q.due_date + p.gracia_impago),
             false
           ) end as anterior_pagada,
           case when q.sequence > 1 then coalesce(
             ant.status = 'paid' and (ant.pagada_dia is null or ant.pagada_dia <= q.due_date + p.dias_tarde),
             false
           ) end as anterior_pagada_a_30
    from cuotas_base q
    cross join param p
    left join cuotas_base ant
      on q.sequence > 1
     and ant.charge_id = q.charge_id
     and ant.user_id = q.user_id
     and ant.sequence = q.sequence - 1
    where q.sequence in (1, 2)
  ),
  impago_cuota as (
    select ib.clave,
           ib.sequence,
           jsonb_build_object(
             'matured_count',             count(*) filter (where ib.madura),
             'defaulted_count',           count(*) filter (where ib.madura and not ib.pagada_en_gracia),
             'defaulted_pct',             round(100.0 * count(*) filter (where ib.madura and not ib.pagada_en_gracia)
                                                / nullif(count(*) filter (where ib.madura), 0), 1),
             'matured_financed_usd',      coalesce(sum(ib.financed_usd) filter (where ib.madura), 0),
             'defaulted_financed_usd',    coalesce(sum(ib.financed_usd) filter (where ib.madura and not ib.pagada_en_gracia), 0),
             'matured_30_count',          count(*) filter (where ib.madura_30),
             'defaulted_30_count',        count(*) filter (where ib.madura_30 and not ib.pagada_a_30),
             'defaulted_30_pct',          round(100.0 * count(*) filter (where ib.madura_30 and not ib.pagada_a_30)
                                                / nullif(count(*) filter (where ib.madura_30), 0), 1),
             'matured_30_financed_usd',   coalesce(sum(ib.financed_usd) filter (where ib.madura_30), 0),
             'defaulted_30_financed_usd', coalesce(sum(ib.financed_usd) filter (where ib.madura_30 and not ib.pagada_a_30), 0),
             'in_grace_count',            count(*) filter (where not ib.madura),
             'previous_paid',             case when ib.sequence > 1 then jsonb_build_object(
               'matured_count',             count(*) filter (where ib.madura and ib.anterior_pagada),
               'defaulted_count',           count(*) filter (where ib.madura and ib.anterior_pagada and not ib.pagada_en_gracia),
               'defaulted_pct',             round(100.0 * count(*) filter (where ib.madura and ib.anterior_pagada and not ib.pagada_en_gracia)
                                                  / nullif(count(*) filter (where ib.madura and ib.anterior_pagada), 0), 1),
               'matured_financed_usd',      coalesce(sum(ib.financed_usd) filter (where ib.madura and ib.anterior_pagada), 0),
               'defaulted_financed_usd',    coalesce(sum(ib.financed_usd) filter (where ib.madura and ib.anterior_pagada and not ib.pagada_en_gracia), 0),
               'matured_30_count',          count(*) filter (where ib.madura_30 and ib.anterior_pagada_a_30),
               'defaulted_30_count',        count(*) filter (where ib.madura_30 and ib.anterior_pagada_a_30 and not ib.pagada_a_30),
               'defaulted_30_pct',          round(100.0 * count(*) filter (where ib.madura_30 and ib.anterior_pagada_a_30 and not ib.pagada_a_30)
                                                  / nullif(count(*) filter (where ib.madura_30 and ib.anterior_pagada_a_30), 0), 1),
               'matured_30_financed_usd',   coalesce(sum(ib.financed_usd) filter (where ib.madura_30 and ib.anterior_pagada_a_30), 0),
               'defaulted_30_financed_usd', coalesce(sum(ib.financed_usd) filter (where ib.madura_30 and ib.anterior_pagada_a_30 and not ib.pagada_a_30), 0)
             ) end
           ) as obj
    from impago_base ib
    group by ib.clave, ib.sequence
  ),
  curvas_dias as (
    select r.clave,
           s.sequence,
           g.dia,
           count(q.charge_id)::integer                                                    as cuotas_totales,
           (count(q.charge_id) filter (where q.due_date + g.dia < p.hoy))::integer        as cuotas_cerradas,
           coalesce(sum(q.payable_usd) filter (where q.due_date + g.dia < p.hoy), 0)      as payable_cerrado,
           coalesce(sum(q.payable_usd) filter (
             where q.due_date + g.dia < p.hoy
               and q.status = 'paid'
               and (q.pagada_dia is null or q.pagada_dia <= q.due_date + g.dia)
           ), 0)                                                                          as cobrado_cerrado
    from resumen r
    cross join (values (1::smallint), (2::smallint)) s(sequence)
    cross join generate_series(-6, 14) g(dia)
    cross join param p
    left join cuotas_base q
      on q.clave = r.clave
     and q.sequence = s.sequence
    group by r.clave, s.sequence, g.dia
  ),
  curvas_json as (
    select cd.clave,
           jsonb_agg(jsonb_build_object(
             'sequence', cd.sequence,
             'dias',     cd.dias
           ) order by cd.sequence) as arr
    from (
      select clave,
             sequence,
             jsonb_agg(jsonb_build_object(
               'dia',             dia,
               'cobrado_pct',     case when cuotas_cerradas > 0
                                       then round(100.0 * cobrado_cerrado / nullif(payable_cerrado, 0), 2)
                                       end,
               'cerrado',         cuotas_totales > 0 and cuotas_cerradas = cuotas_totales,
               'cuotas_cerradas', cuotas_cerradas,
               'cuotas_totales',  cuotas_totales
             ) order by dia) as dias
      from curvas_dias
      group by clave, sequence
    ) cd
    group by cd.clave
  ),
  cero as (
    select jsonb_build_object('cuotas', 0, 'personas', 0, 'payable_usd', 0, 'financed_usd', 0, 'fee_usd', 0) as p
  ),
  total_vacio as (
    select jsonb_build_object(
             'cuotas', 0, 'personas', 0, 'payable_usd', 0, 'financed_usd', 0, 'fee_usd', 0,
             'vence_desde', null, 'vence_hasta', null,
             'cobrado_pct', null, 'a_tiempo_pct', null, 'vencido_pct', null, 'falta_pct', null,
             'cobrado', z.p, 'falta', z.p,
             'estados', (select jsonb_object_agg(e, z.p)
                         from unnest(array['a_tiempo', 'tarde', 'vencida', 'por_vencer', 'perdida']) e)
           ) as obj
    from cero z
  ),
  impago_vacio_1 as (
    select jsonb_build_object(
      'matured_count', 0, 'defaulted_count', 0, 'defaulted_pct', null,
      'matured_financed_usd', 0, 'defaulted_financed_usd', 0,
      'matured_30_count', 0, 'defaulted_30_count', 0, 'defaulted_30_pct', null,
      'matured_30_financed_usd', 0, 'defaulted_30_financed_usd', 0,
      'in_grace_count', 0, 'previous_paid', null
    ) as obj
  ),
  impago_vacio_2 as (
    select jsonb_build_object(
      'matured_count', 0, 'defaulted_count', 0, 'defaulted_pct', null,
      'matured_financed_usd', 0, 'defaulted_financed_usd', 0,
      'matured_30_count', 0, 'defaulted_30_count', 0, 'defaulted_30_pct', null,
      'matured_30_financed_usd', 0, 'defaulted_30_financed_usd', 0,
      'in_grace_count', 0,
      'previous_paid', jsonb_build_object(
        'matured_count', 0, 'defaulted_count', 0, 'defaulted_pct', null,
        'matured_financed_usd', 0, 'defaulted_financed_usd', 0,
        'matured_30_count', 0, 'defaulted_30_count', 0, 'defaulted_30_pct', null,
        'matured_30_financed_usd', 0, 'defaulted_30_financed_usd', 0
      )
    ) as obj
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'clave',          r.clave,
      'inicial_pct',    r.inicial_pct,
      'intervalo_dias', r.intervalo_dias,
      'es_actual',      r.inicial_pct = p.actual_inicial_pct and r.intervalo_dias = p.actual_intervalo_dias,
      'desde',          r.desde,
      'hasta',          r.hasta,
      'consumos',       r.consumos,
      'financed_usd',   r.financed_usd,
      'personas',       coalesce(tt.personas, 0),
      'inicial',        case when ini.clave is not null then jsonb_build_object(
                          'cuotas',       ini.cuotas,
                          'personas',     ini.personas,
                          'payable_usd',  ini.payable_usd,
                          'financed_usd', ini.financed_usd,
                          'fee_usd',      ini.fee_usd
                        ) else (select z.p from cero z) end,
      'a_cobrar',       coalesce(tt.obj, (select v.obj from total_vacio v)),
      'cuotas',         coalesce(q.arr, '[]'::jsonb),
      'impago',         jsonb_build_object(
                          'cuota_1', coalesce(i1.obj, (select v.obj from impago_vacio_1 v)),
                          'cuota_2', coalesce(i2.obj, (select v.obj from impago_vacio_2 v))
                        ),
      'curvas',         coalesce(cv.arr, '[]'::jsonb)
    )
    order by r.desde asc, r.inicial_pct asc, r.intervalo_dias asc
  ), '[]'::jsonb)
  from resumen r
  cross join param p
  left join inicial ini on ini.clave = r.clave
  left join total tt on tt.clave = r.clave
  left join cuotas_json q on q.clave = r.clave
  left join impago_cuota i1 on i1.clave = r.clave and i1.sequence = 1
  left join impago_cuota i2 on i2.clave = r.clave and i2.sequence = 2
  left join curvas_json cv on cv.clave = r.clave;
$$;

comment on function metricas.momentos_json(uuid) is
  'Métricas › Momentos: agrega consumos, inicial cobrada, cuotas 1 y 2 por estado, impago tras la gracia y curvas de cobro (−6…+14 días) agrupados por las reglas reales de pago de cada orden (inicial_pct e intervalo_dias). Interno: lo llama admin_metricas_momentos.';

revoke all on function metricas.momentos_json(uuid) from public, anon, authenticated;

create or replace function public.admin_metricas_momentos(p_merchant_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_hoy date := metricas.hoy();
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'hoy',                v_hoy,
    'gracia_dias',        public.helios_on_time_grace_days(),
    'gracia_impago_dias', public.helios_late_fee_grace_days(),
    'dias_tarde',         30,
    'local',              p_merchant_id,
    'momentos',           metricas.momentos_json(p_merchant_id)
  );
end;
$$;

comment on function public.admin_metricas_momentos(uuid) is
  'Métricas › Momentos: compara las cohortes por momento de la política de pagos (inicial % y plazo entre cuotas). Devuelve inicial cobrada aparte, total a cobrar de cuotas 1 y 2 por estado, impago tras la gracia y a 30 días (cuota 1, cuota 2 y cuota 2 de quien pagó la 1) y curvas acumuladas de cobro (−6…+14 días), filtrable por clínica (p_merchant_id).';

revoke all on function public.admin_metricas_momentos(uuid) from public, anon;
grant execute on function public.admin_metricas_momentos(uuid) to authenticated;
