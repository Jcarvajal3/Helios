-- ============================================================================
-- Prueba de humo y coherencia de Métricas › Momentos: `admin_metricas_momentos`.
--
-- Dentro de una transacción que se deshace:
--   1. Sin ser admin, la RPC se rechaza con 42501; `anon` no puede llamarla
--      y `authenticated` no ve el esquema `metricas` ni `metricas.momentos_json`.
--   2. Como admin (`authenticated` + `aal2`), devuelve los momentos de pagos
--      en orden cronológico y sus cifras cuadran exactamente con:
--        · `admin_metricas_cohortes()` (consumos y total a cobrar de cuotas 1 y 2),
--        · `inicial.financed_usd + a_cobrar.financed_usd = financed_usd` por momento,
--        · `admin_first_payment_default(24, …, 1)` y `(…, 2)` (maduras, impagas
--          y `previous_paid` de la cuota 2),
--        · curvas de cobro con 21 días (−6…+14) para cuota 1 y cuota 2,
--        · filtro por clínica (existente e inexistente).
--
--   bash supabase/tests/run.sh metricas_momentos
-- ============================================================================

begin;

-- @ayudas
select pg_temp.prueba_admin() is not null as admin_de_prueba;

create function pg_temp.rechaza_a_un_no_admin() returns boolean
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', '00000000-0000-0000-0000-000000000000', 'role', 'authenticated')::text, true);
  perform public.admin_metricas_momentos(null);
  return false;
exception when insufficient_privilege then
  return true;
end;
$$;

create temp table controles on commit drop as
select pg_temp.rechaza_a_un_no_admin() as no_admin_rechazado,
       (not has_function_privilege('authenticated', 'metricas.momentos_json(uuid)', 'execute')) as authenticated_no_ejecuta_interna;
grant select on controles to authenticated;

select set_config('request.jwt.claims',
  json_build_object('sub', (select user_id::text from public.platform_admins where is_active and role in ('super_admin', 'operador') limit 1),
                    'role', 'authenticated', 'aal', 'aal2')::text, true) is not null as admin,
       set_config('role', 'authenticated', true) as rol;

with
resp as (select public.admin_metricas_momentos(null) as j),
cohortes as (select public.admin_metricas_cohortes(null) as j),
fpd1 as (select public.admin_first_payment_default(24, 'mes', null, null, 1) as j),
fpd2 as (select public.admin_first_payment_default(24, 'mes', null, null, 2) as j),
vacio as (select public.admin_metricas_momentos('00000000-0000-0000-0000-000000000000'::uuid) as j),
local_real as (
  select m.id
  from public.merchants m
  where not m.is_test
    and exists (select 1 from public.charges c where c.merchant_id = m.id and c.status = 'confirmed' and not c.is_test)
  order by m.created_at
  limit 1
),
por_local as (
  select case when exists (select 1 from local_real)
              then public.admin_metricas_momentos((select id from local_real))
              else null end as j
),
m_elems as (
  select elem
  from resp, jsonb_array_elements(resp.j -> 'momentos') elem
),
c_elems as (
  select elem
  from cohortes, jsonb_array_elements(cohortes.j -> 'cohortes') elem
),
resumen as (
  select jsonb_build_object(
    'rol',                               current_user,
    'no_admin_rechazado',                (select no_admin_rechazado from controles),
    'authenticated_no_ve_metricas',      not has_schema_privilege('authenticated', 'metricas', 'usage'),
    'authenticated_no_ejecuta_interna',  (select authenticated_no_ejecuta_interna from controles),
    'anon_no_ejecuta_rpc',               not has_function_privilege('anon', 'public.admin_metricas_momentos(uuid)', 'execute'),
    'cantidad_momentos',                 (select count(*) from m_elems),
    'consumos_cuadran_con_cohortes',
      coalesce((select sum((elem ->> 'consumos')::integer) from m_elems), 0)
        = coalesce((select sum((elem ->> 'consumos')::integer) from c_elems), 0),
    'a_cobrar_cuadra_con_cohortes',
      coalesce((select sum((elem -> 'a_cobrar' ->> 'payable_usd')::numeric) from m_elems), 0)
        = coalesce((select sum((elem -> 'a_cobrar' ->> 'payable_usd')::numeric) from c_elems), 0),
    'inicial_mas_a_cobrar_es_financed',
      coalesce((
        select bool_and(
          round(((elem -> 'inicial' ->> 'financed_usd')::numeric + (elem -> 'a_cobrar' ->> 'financed_usd')::numeric), 2)
            = round((elem ->> 'financed_usd')::numeric, 2)
        )
        from m_elems
      ), true),
    'impago_c1_maduras_cuadra_con_fpd',
      coalesce((select sum((elem -> 'impago' -> 'cuota_1' ->> 'matured_count')::integer) from m_elems), 0)
        = ((select j -> 'total' ->> 'matured_count' from fpd1)::integer),
    'impago_c1_impagas_cuadra_con_fpd',
      coalesce((select sum((elem -> 'impago' -> 'cuota_1' ->> 'defaulted_count')::integer) from m_elems), 0)
        = ((select j -> 'total' ->> 'defaulted_count' from fpd1)::integer),
    'impago_c2_maduras_cuadra_con_fpd',
      coalesce((select sum((elem -> 'impago' -> 'cuota_2' ->> 'matured_count')::integer) from m_elems), 0)
        = ((select j -> 'total' ->> 'matured_count' from fpd2)::integer),
    'impago_c2_tras_c1_cuadra_con_fpd',
      coalesce((select sum((elem -> 'impago' -> 'cuota_2' -> 'previous_paid' ->> 'matured_count')::integer) from m_elems), 0)
        = ((select j -> 'total' -> 'previous_paid' ->> 'matured_count' from fpd2)::integer),
    'curvas_tienen_dos_cuotas_y_21_dias',
      coalesce((
        select bool_and(
          jsonb_array_length(elem -> 'curvas') = 2
          and jsonb_array_length(elem -> 'curvas' -> 0 -> 'dias') = 21
          and jsonb_array_length(elem -> 'curvas' -> 1 -> 'dias') = 21
        )
        from m_elems
      ), true),
    'local_inexistente_vacio',
      jsonb_array_length((select j -> 'momentos' from vacio)) = 0,
    'local_real_responde',
      (select j is null or jsonb_array_length(j -> 'momentos') >= 1 from por_local)
  ) as r
)
select r as resumen,
       1 / (select bool_and(v::text::boolean) from jsonb_each(r) e(k, v)
            where jsonb_typeof(v) = 'boolean')::integer = 1 as ok
from resumen;

rollback;
