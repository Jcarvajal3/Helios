-- ============================================================================
-- Helios — Centros Médicos: Métricas de Locales con Centro Médico
-- (2026-12-10)
--
-- Extiende `public.admin_metricas_locales` para incluir `medical_center_id` y
-- `medical_center_name` en cada fila de `locales` (y en `series.locales` y
-- `cohortes.locales`, y `null` en `totales`), además de habilitar filtrado por
-- centro médico mediante sobrecarga explícita de 3 argumentos sin romper la
-- firma existente `(date, uuid)` ni las pruebas que comprueban sus privilegios
-- (`supabase/tests/metricas_locales.sql`).
--
-- Sobre las dos sobrecargas:
--   1. `admin_metricas_locales(p_semana date, p_merchant_id uuid, p_center_id uuid)`
--      (sin defaults en el 3er parámetro: sin ambigüedad SQL ni PostgREST).
--   2. `admin_metricas_locales(p_semana date default null, p_merchant_id uuid default null)`
--      (firma original intacta; delega a la de 3 parámetros con `p_center_id = null`).
-- ============================================================================

create or replace function public.admin_metricas_locales(
  p_semana      date,
  p_merchant_id uuid,
  p_center_id   uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_hoy         date    := metricas.hoy();
  v_gracia      integer := public.helios_on_time_grace_days();
  v_lunes       date;
  v_domingo     date;
  v_hasta       date;
  v_en_curso    boolean;
  v_ant_desde   date;
  v_ant_hasta   date;
  v_cierre      date;
  v_serie_desde date;
  v_coh_desde   date;
  v_out         jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  -- La semana pedida, llevada a su lunes. Nunca una futura: la de hoy.
  v_lunes       := least(metricas.lunes(coalesce(p_semana, v_hoy)), metricas.lunes(v_hoy));
  v_domingo     := v_lunes + 6;
  v_hasta       := least(v_domingo, v_hoy);
  v_en_curso    := v_domingo >= v_hoy;
  -- A la misma altura: los mismos días de la semana anterior.
  v_ant_desde   := v_lunes - 7;
  v_ant_hasta   := v_hasta - 7;
  -- El cierre de caja que paga lo que vence en la semana.
  v_cierre      := v_domingo + 1;
  v_serie_desde := v_lunes - 7 * 11;
  v_coh_desde   := v_lunes - 7 * 7;

  with
  m as (
    select mm.id,
           mm.name,
           mm.status::text as estado,
           mm.city,
           mm.medical_center_id,
           mc.name as medical_center_name
    from public.merchants mm
    left join public.medical_centers mc on mc.id = mm.medical_center_id
    where not mm.is_test
      and (p_merchant_id is null or mm.id = p_merchant_id)
      and (p_center_id is null or mm.medical_center_id = p_center_id)
  ),
  -- Las cuotas que hacen falta, leídas una vez: las de lo consumido desde la
  -- primera semana de la serie (incluye las que vencen esta semana).
  cq as (
    select q.merchant_id, q.user_id, q.business_date, q.semana, q.sequence,
           q.due_date, q.estado_hoy, q.plazo_cerrado,
           q.payable_usd, q.financed_usd, q.fee_usd
    from metricas.cuotas q
    where q.business_date between v_serie_desde and v_hasta
  ),
  ppl as (
    select pl.user_id, pl.merchant_id, pl.primer_semana
    from metricas.personas_por_local pl
  ),

  -- ── La semana, local a local ─────────────────────────────────────────────
  sem as (
    select k.merchant_id                                  as mid,
           count(*)::integer                              as consumos,
           sum(k.financed_usd)                            as consumo,
           count(distinct k.business_date)::integer       as noches,
           (count(*) filter (where k.es_grupo))::integer  as en_grupo
    from metricas.consumos k
    where k.business_date between v_lunes and v_hasta
    group by k.merchant_id
  ),
  ant as (
    select k.merchant_id as mid, count(*)::integer as consumos, sum(k.financed_usd) as consumo
    from metricas.consumos k
    where k.business_date between v_ant_desde and v_ant_hasta
    group by k.merchant_id
  ),
  gente as (
    select distinct c.merchant_id as mid, c.user_id as uid
    from cq c
    where c.business_date between v_lunes and v_hasta
  ),
  por_gente as (
    select g.mid,
           count(*)::integer                                            as personas,
           (count(*) filter (where p.primer_semana = v_lunes))::integer as nuevas
    from gente g
    join ppl p on p.user_id = g.uid and p.merchant_id = g.mid
    group by g.mid
  ),
  por_noche as (
    select k.merchant_id as mid, k.business_date as d, sum(k.financed_usd) as consumo
    from metricas.consumos k
    where k.business_date between v_lunes and v_hasta
    group by k.merchant_id, k.business_date
  ),
  mejor as (
    select distinct on (n.mid) n.mid, n.d, n.consumo
    from por_noche n
    order by n.mid, n.consumo desc, n.d desc
  ),
  -- Las cuotas que vencían en la semana y si se cobraron a tiempo. Solo se
  -- juzgan las que ya cerraron su plazo (vencimiento + gracia < hoy).
  vencen as (
    select c.merchant_id as mid,
           count(*)::integer                                                               as vencen,
           (count(*) filter (where c.plazo_cerrado))::integer                              as juzgadas,
           (count(*) filter (where c.plazo_cerrado and c.estado_hoy = 'a_tiempo'))::integer as a_tiempo
    from cq c
    where c.due_date between v_lunes and v_domingo
    group by c.merchant_id
  ),
  -- Lo vencido de su gente al cierre de la semana: el estado canónico
  -- (`estado_hoy = 'vencida'` de `cuotas_al`), como `metricas.cartera_al`.
  cartera as (
    select q.merchant_id as mid,
           sum(q.payable_usd)  filter (where q.estado_hoy = 'vencida')                 as payable,
           sum(q.financed_usd) filter (where q.estado_hoy = 'vencida')                 as financed,
           sum(q.fee_usd)      filter (where q.estado_hoy = 'vencida')                 as fee,
           (count(*) filter (where q.estado_hoy = 'vencida'))::integer                 as cuotas,
           (count(distinct q.user_id) filter (where q.estado_hoy = 'vencida'))::integer as personas
    from metricas.cuotas_al(v_domingo) q
    group by q.merchant_id
  ),
  cierre as (
    select lc.merchant_id as mid, lc.generado_usd, lc.transferido_usd, lc.pendiente_usd, lc.previsto_usd,
           lc.atrasado_usd
    from metricas.locales_cierre(v_cierre) lc
  ),
  por_local as (
    select m.id                                 as mid,
           m.name                               as nombre,
           m.estado,
           m.city                               as ciudad,
           m.medical_center_id,
           m.medical_center_name,
           coalesce(s.consumo, 0)::numeric      as consumo,
           coalesce(s.consumos, 0)              as consumos,
           coalesce(a.consumo, 0)::numeric      as consumo_ant,
           coalesce(a.consumos, 0)              as consumos_ant,
           coalesce(pg.personas, 0)             as personas,
           coalesce(pg.nuevas, 0)               as nuevas,
           coalesce(s.noches, 0)                as noches,
           coalesce(s.en_grupo, 0)              as en_grupo,
           mj.d                                 as mejor_dia,
           mj.consumo                           as mejor_consumo,
           coalesce(v.vencen, 0)                as vencen,
           coalesce(v.juzgadas, 0)              as juzgadas,
           coalesce(v.a_tiempo, 0)              as a_tiempo,
           coalesce(ca.payable, 0)::numeric     as venc_payable,
           coalesce(ca.financed, 0)::numeric    as venc_financed,
           coalesce(ca.fee, 0)::numeric         as venc_fee,
           coalesce(ca.cuotas, 0)               as venc_cuotas,
           coalesce(ca.personas, 0)             as venc_personas,
           coalesce(ci.generado_usd, 0)         as generado,
           coalesce(ci.transferido_usd, 0)      as transferido,
           coalesce(ci.pendiente_usd, 0)        as pendiente,
           coalesce(ci.previsto_usd, 0)         as previsto,
           coalesce(ci.atrasado_usd, 0)         as atrasado
    from m
    left join sem       s  on s.mid  = m.id
    left join ant       a  on a.mid  = m.id
    left join por_gente pg on pg.mid = m.id
    left join mejor     mj on mj.mid = m.id
    left join vencen    v  on v.mid  = m.id
    left join cartera   ca on ca.mid = m.id
    left join cierre    ci on ci.mid = m.id
    -- Salen los activos (vender cero es un dato) y todo local con algo que
    -- contar esta semana: así la suma de las filas es el total.
    where p_merchant_id is not null
       or p_center_id is not null
       or m.estado = 'active'
       or coalesce(s.consumos, 0) > 0
       or coalesce(a.consumos, 0) > 0
       or coalesce(v.vencen, 0) > 0
       or coalesce(ca.cuotas, 0) > 0
       or coalesce(ci.generado_usd, 0) > 0
       or coalesce(ci.previsto_usd, 0) > 0
       or coalesce(ci.atrasado_usd, 0) > 0
  ),

  -- ── Todos los locales juntos ─────────────────────────────────────────────
  -- Recontado y no sumado: las personas y las nuevas son distintas.
  todos as (
    select
      (select coalesce(sum(k.financed_usd), 0) from metricas.consumos k
        where k.business_date between v_lunes and v_hasta)::numeric                    as consumo,
      (select count(*) from metricas.consumos k
        where k.business_date between v_lunes and v_hasta)::integer                    as consumos,
      (select coalesce(sum(k.financed_usd), 0) from metricas.consumos k
        where k.business_date between v_ant_desde and v_ant_hasta)::numeric            as consumo_ant,
      (select count(*) from metricas.consumos k
        where k.business_date between v_ant_desde and v_ant_hasta)::integer            as consumos_ant,
      (select count(distinct g.uid) from gente g)::integer                             as personas,
      (select count(distinct g.uid) from gente g
        join ppl p on p.user_id = g.uid and p.merchant_id = g.mid
        where p.primer_semana = v_lunes)::integer                                      as nuevas,
      (select count(distinct k.business_date) from metricas.consumos k
        where k.business_date between v_lunes and v_hasta)::integer                    as noches,
      (select count(*) from metricas.consumos k
        where k.business_date between v_lunes and v_hasta and k.es_grupo)::integer     as en_grupo,
      (select coalesce(sum(v.vencen), 0) from vencen v)::integer                       as vencen,
      (select coalesce(sum(v.juzgadas), 0) from vencen v)::integer                     as juzgadas,
      (select coalesce(sum(v.a_tiempo), 0) from vencen v)::integer                     as a_tiempo
  ),
  todos_noche as (
    select k.business_date as d, sum(k.financed_usd) as consumo
    from metricas.consumos k
    where k.business_date between v_lunes and v_hasta
    group by k.business_date
    order by sum(k.financed_usd) desc, k.business_date desc
    limit 1
  ),
  todos_cartera as (
    select * from metricas.cartera_al(v_domingo, null)
  ),
  todos_cierre as (
    select coalesce(sum(ci.generado_usd), 0)    as generado,
           coalesce(sum(ci.transferido_usd), 0) as transferido,
           coalesce(sum(ci.pendiente_usd), 0)   as pendiente,
           coalesce(sum(ci.previsto_usd), 0)    as previsto,
           coalesce(sum(ci.atrasado_usd), 0)    as atrasado
    from cierre ci
    join public.merchants mm on mm.id = ci.mid and not mm.is_test
  ),
  filas as (
    select 0 as orden, pl.* from por_local pl
    union all
    select 1, null::uuid, 'Todos los locales', null::text, null::text,
           null::uuid, null::text,
           t.consumo, t.consumos, t.consumo_ant, t.consumos_ant, t.personas, t.nuevas,
           t.noches, t.en_grupo, tn.d, tn.consumo,
           t.vencen, t.juzgadas, t.a_tiempo,
           tc.vencido_payable_usd, tc.vencido_financed_usd, tc.vencido_fee_usd,
           tc.cuotas_vencidas, tc.personas_vencidas,
           tx.generado, tx.transferido, tx.pendiente, tx.previsto, tx.atrasado
    from todos t
    cross join todos_cartera tc
    cross join todos_cierre tx
    left join todos_noche tn on true
  ),
  como_json as (
    select f.orden, f.mid, f.consumo, f.nombre,
      jsonb_build_object(
        'merchant_id',          f.mid,
        'nombre',               f.nombre,
        'estado',               f.estado,
        'ciudad',               f.ciudad,
        'medical_center_id',    f.medical_center_id,
        'medical_center_name',  f.medical_center_name,
        'consumo_usd',          f.consumo,
        'consumos',             f.consumos,
        'ticket_medio_usd',     case when f.consumos > 0 then round(f.consumo / f.consumos, 2) end,
        'consumo_anterior_usd', f.consumo_ant,
        'consumos_anteriores',  f.consumos_ant,
        'personas',             f.personas,
        'nuevas',               f.nuevas,
        'noches',               f.noches,
        'consumos_en_grupo',    f.en_grupo,
        'mejor_noche',          case when f.mejor_dia is not null
                                  then jsonb_build_object('fecha', f.mejor_dia, 'consumo_usd', f.mejor_consumo) end,
        'parte_pct',            case when t.consumo > 0 then round(100 * f.consumo / t.consumo, 2) end,
        'a_tiempo', jsonb_build_object(
          'vencen',   f.vencen,
          'juzgadas', f.juzgadas,
          'a_tiempo', f.a_tiempo,
          'pct',      case when f.juzgadas > 0 then round(100.0 * f.a_tiempo / f.juzgadas, 1) end
        ),
        'vencido', jsonb_build_object(
          'payable_usd',  f.venc_payable,
          'financed_usd', f.venc_financed,
          'fee_usd',      f.venc_fee,
          'cuotas',       f.venc_cuotas,
          'personas',     f.venc_personas
        ),
        'transferencia', jsonb_build_object(
          'generado_usd',    f.generado,
          'transferido_usd', f.transferido,
          'pendiente_usd',   f.pendiente,
          'previsto_usd',    f.previsto,
          'atrasado_usd',    f.atrasado
        )
      ) as j
    from filas f
    cross join todos t
  ),

  -- ── Doce semanas, local a local ──────────────────────────────────────────
  semanas as (
    select generate_series(v_serie_desde, v_lunes, interval '7 days')::date as s
  ),
  serie_k as (
    select k.merchant_id as mid, k.semana as s, sum(k.financed_usd) as consumo, count(*)::integer as consumos
    from metricas.consumos k
    where k.business_date between v_serie_desde and v_hasta
    group by k.merchant_id, k.semana
  ),
  serie_p as (
    select c.merchant_id as mid, c.semana as s, count(distinct c.user_id)::integer as personas
    from cq c
    group by c.merchant_id, c.semana
  ),
  serie_n as (
    select p.merchant_id as mid, p.primer_semana as s, count(*)::integer as nuevas
    from ppl p
    where p.primer_semana between v_serie_desde and v_lunes
    group by p.merchant_id, p.primer_semana
  ),
  primer as (
    select k.merchant_id as mid, min(k.business_date) as d
    from metricas.consumos k
    group by k.merchant_id
  ),
  serie_locales as (
    select m.id as mid, m.name as nombre,
           m.medical_center_id, m.medical_center_name,
           coalesce((select sum(sk.consumo) from serie_k sk where sk.mid = m.id), 0) as consumo
    from m
    where p_merchant_id is not null
       or p_center_id is not null
       or exists (select 1 from serie_k sk where sk.mid = m.id)
  ),

  -- ── Cohortes de consumo, local a local ───────────────────────────────────
  coh_semanas as (
    select generate_series(v_coh_desde, v_lunes, interval '7 days')::date as s
  ),
  coh as (
    select c.merchant_id as mid, c.semana as s, c.sequence as n,
           jsonb_build_object(
             'cuotas',            count(*),
             'juzgadas',          count(*) filter (where c.plazo_cerrado),
             'a_tiempo_juzgadas', count(*) filter (where c.plazo_cerrado and c.estado_hoy = 'a_tiempo'),
             'pct_a_tiempo',      case when count(*) filter (where c.plazo_cerrado) > 0
                                    then round(100.0 * count(*) filter (where c.plazo_cerrado and c.estado_hoy = 'a_tiempo')
                                               / count(*) filter (where c.plazo_cerrado), 1) end,
             'a_tiempo',          count(*) filter (where c.estado_hoy = 'a_tiempo'),
             'tarde',             count(*) filter (where c.estado_hoy = 'tarde'),
             'vencidas',          count(*) filter (where c.estado_hoy = 'vencida'),
             'por_vencer',        count(*) filter (where c.estado_hoy = 'por_vencer'),
             'perdidas',          count(*) filter (where c.estado_hoy = 'perdida'),
             'vencido', jsonb_build_object(
               'payable_usd',  coalesce(sum(c.payable_usd)  filter (where c.estado_hoy = 'vencida'), 0),
               'financed_usd', coalesce(sum(c.financed_usd) filter (where c.estado_hoy = 'vencida'), 0),
               'fee_usd',      coalesce(sum(c.fee_usd)      filter (where c.estado_hoy = 'vencida'), 0)
             )
           ) as j
    from cq c
    where c.semana between v_coh_desde and v_lunes
    group by c.merchant_id, c.semana, c.sequence
  ),
  coh_locales as (
    select m.id as mid, m.name as nombre,
           m.medical_center_id, m.medical_center_name,
           coalesce((select sum(sk.consumo) from serie_k sk
                     where sk.mid = m.id and sk.s between v_coh_desde and v_lunes), 0) as consumo
    from m
    where p_merchant_id is not null
       or p_center_id is not null
       or exists (select 1 from coh where coh.mid = m.id)
  )

  select jsonb_build_object(
    'semana',            jsonb_build_object('desde', v_lunes, 'hasta', v_domingo, 'en_curso', v_en_curso),
    'hoy',               v_hoy,
    'hasta',             v_hasta,
    'dias',              v_hasta - v_lunes + 1,
    'anterior',          jsonb_build_object('desde', v_ant_desde, 'hasta', v_ant_hasta, 'misma_altura', v_en_curso),
    'cierre',            jsonb_build_object('lunes', v_cierre, 'pasado', v_cierre <= v_hoy),
    'gracia_dias',       v_gracia,
    'local',             p_merchant_id,
    'medical_center_id', p_center_id,
    'locales',           coalesce((
                           select jsonb_agg(cj.j order by cj.consumo desc, cj.nombre)
                           from como_json cj where cj.orden = 0
                         ), '[]'::jsonb),
    'totales',           (select cj.j from como_json cj where cj.orden = 1),
    'series', jsonb_build_object(
      'semanas', (select jsonb_agg(w.s order by w.s) from semanas w),
      'locales', coalesce((
        select jsonb_agg(jsonb_build_object(
          'merchant_id',         sl.mid,
          'nombre',              sl.nombre,
          'medical_center_id',   sl.medical_center_id,
          'medical_center_name', sl.medical_center_name,
          'primer_consumo',      pr.d,
          'consumo_usd',         (select jsonb_agg(coalesce(sk.consumo, 0) order by w.s)
                                  from semanas w left join serie_k sk on sk.mid = sl.mid and sk.s = w.s),
          'consumos',            (select jsonb_agg(coalesce(sk.consumos, 0) order by w.s)
                                  from semanas w left join serie_k sk on sk.mid = sl.mid and sk.s = w.s),
          'personas',            (select jsonb_agg(coalesce(sp.personas, 0) order by w.s)
                                  from semanas w left join serie_p sp on sp.mid = sl.mid and sp.s = w.s),
          'nuevas',              (select jsonb_agg(coalesce(sn.nuevas, 0) order by w.s)
                                  from semanas w left join serie_n sn on sn.mid = sl.mid and sn.s = w.s)
        ) order by sl.consumo desc, sl.nombre)
        from serie_locales sl
        left join primer pr on pr.mid = sl.mid
      ), '[]'::jsonb)
    ),
    'cohortes', jsonb_build_object(
      'semanas', (select jsonb_agg(w.s order by w.s) from coh_semanas w),
      'locales', coalesce((
        select jsonb_agg(jsonb_build_object(
          'merchant_id',         cl.mid,
          'nombre',              cl.nombre,
          'medical_center_id',   cl.medical_center_id,
          'medical_center_name', cl.medical_center_name,
          'semanas',             (select jsonb_agg(jsonb_build_object(
                                           'semana',  w.s,
                                           'cuota_1', c1.j,
                                           'cuota_2', c2.j
                                         ) order by w.s)
                                  from coh_semanas w
                                  left join coh c1 on c1.mid = cl.mid and c1.s = w.s and c1.n = 1
                                  left join coh c2 on c2.mid = cl.mid and c2.s = w.s and c2.n = 2)
        ) order by cl.consumo desc, cl.nombre)
        from coh_locales cl
      ), '[]'::jsonb)
    )
  )
  into v_out;

  return v_out;
end;
$$;

comment on function public.admin_metricas_locales(date, uuid, uuid) is
  'Métricas semanales por especialista/clínica con identificador y nombre del centro médico, con filtro opcional por centro médico (`p_center_id`).';

revoke all on function public.admin_metricas_locales(date, uuid, uuid) from public, anon;
grant execute on function public.admin_metricas_locales(date, uuid, uuid) to authenticated, service_role;

-- Firma original de 2 parámetros preservada intacta para compatibilidad con el panel
-- actual y pruebas existentes (`supabase/tests/metricas_locales.sql`).
create or replace function public.admin_metricas_locales(
  p_semana      date default null,
  p_merchant_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return public.admin_metricas_locales(p_semana, p_merchant_id, null::uuid);
end;
$$;

comment on function public.admin_metricas_locales(date, uuid) is
  'Métricas semanales por especialista/clínica (firma compatible de 2 parámetros; incluye `medical_center_id` y `medical_center_name` en cada fila).';

revoke all on function public.admin_metricas_locales(date, uuid) from public, anon;
grant execute on function public.admin_metricas_locales(date, uuid) to authenticated, service_role;
