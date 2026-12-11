-- ═══════════════════════════════════════════════════════════════════════════
-- Prueba A/B del directorio (docs/06): separar tráfico de redes publicitarias
-- y sitios desconocidos (`otro`, `publicidad`) del resto del tráfico público.
--
-- Desde 2026-11-12, `/consultas` recibe decenas de miles de visitas y clics
-- desde dominios MFA / juegos móviles / redes de anuncios (`source = 'otro'`
-- y ahora `source = 'publicidad'`) que distorsionan la tasa de clic y el
-- veredicto de la prueba A/B.
--
-- `admin_directorio_ab(p_desde, p_hasta, p_excluir_otro default false)`:
--   · Con `p_excluir_otro = true`, `variantes`, `dias` y `medicos` descartan
--     visitas y clics cuya fuente sea `'otro'` o `'publicidad'`.
--   · Devuelve además `fuentes` (desglose completo por `source` en el rango,
--     sin filtrar, con visitas, visitantes y clics en A y B) y suma
--     `visitas_otro` / `clics_otro` a `excluidos`.
--   · Compatible hacia atrás: llamarla con 2 argumentos sigue funcionando
--     (`p_excluir_otro = false`).
-- ═══════════════════════════════════════════════════════════════════════════

drop function if exists public.admin_directorio_ab(date, date);

create or replace function public.admin_directorio_ab(
  p_desde        date,
  p_hasta        date,
  p_excluir_otro boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_hasta   date := coalesce(p_hasta, public.helios_business_date(now()));
  v_desde   date := coalesce(p_desde, coalesce(p_hasta, public.helios_business_date(now())) - 6);
  v_excluir boolean := coalesce(p_excluir_otro, false);
  v_ini     timestamptz;
  v_fin     timestamptz;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;
  if v_desde > v_hasta then
    raise exception 'El rango empieza después de terminar' using errcode = '22023';
  end if;
  if v_hasta - v_desde + 1 > 366 then
    raise exception 'El rango no puede pasar de 366 días' using errcode = '22023';
  end if;

  v_ini := v_desde::timestamp at time zone 'America/Caracas';
  v_fin := (v_hasta + 1)::timestamp at time zone 'America/Caracas';

  return (
    with vis_pub as (
      select v.variant, public.helios_business_date(v.created_at) as dia,
             coalesce(v.visitor_id, v.id::text) as quien,
             coalesce(nullif(trim(v.source), ''), 'sin_dato') as fuente
        from public.directory_page_views v
       where v.origin = 'publico' and v.created_at >= v_ini and v.created_at < v_fin
    ),
    cli_pub as (
      select c.variant, c.merchant_id, public.helios_business_date(c.created_at) as dia,
             coalesce(c.visitor_id, 'clic-' || c.id::text) as quien,
             coalesce(nullif(trim(c.source), ''), 'sin_dato') as fuente
        from public.directory_contact_clicks c
       where c.origin = 'publico' and c.created_at >= v_ini and c.created_at < v_fin
    ),
    vis as (
      select * from vis_pub
       where not v_excluir or fuente not in ('otro', 'publicidad')
    ),
    cli as (
      select * from cli_pub
       where not v_excluir or fuente not in ('otro', 'publicidad')
    ),
    lea as (
      select l.variant, l.merchant_id, (cv.charge_id is not null) as convertido
        from public.directory_leads l
        left join lateral public.helios_directorio_conversion(l.merchant_id, l.phone_e164, l.first_at) cv on true
       where l.first_at >= v_ini and l.first_at < v_fin
    ),
    var as (
      select * from (values ('a', '/directorio', 1), ('b', '/consultas', 2)) x(variante, ruta, orden)
    ),
    dias as (
      select s.dia::date as dia from generate_series(v_desde, v_hasta, interval '1 day') s(dia)
    ),
    fuentes_todas as (
      select fuente from vis_pub
      union
      select fuente from cli_pub
    ),
    por_fuente as (
      select f.fuente,
             (select count(*) from vis_pub vp where vp.fuente = f.fuente and vp.variant = 'a') as visitas_a,
             (select count(distinct vp.quien) from vis_pub vp where vp.fuente = f.fuente and vp.variant = 'a') as visitantes_a,
             (select count(*) from cli_pub cp where cp.fuente = f.fuente and cp.variant = 'a') as clics_a,
             (select count(*) from vis_pub vp where vp.fuente = f.fuente and vp.variant = 'b') as visitas_b,
             (select count(distinct vp.quien) from vis_pub vp where vp.fuente = f.fuente and vp.variant = 'b') as visitantes_b,
             (select count(*) from cli_pub cp where cp.fuente = f.fuente and cp.variant = 'b') as clics_b
        from fuentes_todas f
    ),
    med as (
      select f.merchant_id, f.name as medico, f.consultation_price_cur, f.consultation_currency,
             (f.is_visible and f.blocked_reason is null
              and public.helios_consultas_entra(
                    public.helios_directorio_precio_usd(f.consultation_price_cur, f.consultation_currency))) as en_b,
             (select count(*) from cli where cli.merchant_id = f.merchant_id and cli.variant = 'a') as clics_a,
             (select count(*) from cli where cli.merchant_id = f.merchant_id and cli.variant = 'b') as clics_b,
             (select count(*) from lea where lea.merchant_id = f.merchant_id and lea.variant = 'b') as interesados_b,
             (select count(*) from lea where lea.merchant_id = f.merchant_id and lea.variant = 'b'
                                         and lea.convertido) as convertidos_b
        from public.helios_directorio_fichas() f
    )
    select jsonb_build_object(
      'desde', v_desde,
      'hasta', v_hasta,
      'excluir_otro', v_excluir,
      'variantes', (
        select jsonb_agg(jsonb_build_object(
                 'variante', var.variante,
                 'ruta', var.ruta,
                 'visitas', (select count(*) from vis where vis.variant = var.variante),
                 'visitantes', (select count(distinct vis.quien) from vis where vis.variant = var.variante),
                 'clics', (select count(*) from cli where cli.variant = var.variante),
                 'visitantes_con_clic', (select count(distinct cli.quien) from cli
                                           where cli.variant = var.variante
                                             and exists (select 1 from vis where vis.variant = cli.variant and vis.quien = cli.quien)),
                 'interesados', (select count(*) from lea where lea.variant = var.variante),
                 'convertidos', (select count(*) from lea where lea.variant = var.variante and lea.convertido)
               ) order by var.orden)
          from var
      ),
      'dias', (
        select jsonb_agg(jsonb_build_object(
                 'dia', dias.dia,
                 'a', jsonb_build_object(
                   'visitantes', (select count(distinct vis.quien) from vis where vis.dia = dias.dia and vis.variant = 'a'),
                   'visitantes_con_clic', (select count(distinct cli.quien) from cli where cli.dia = dias.dia and cli.variant = 'a'
                                             and exists (select 1 from vis where vis.variant = cli.variant and vis.dia = cli.dia and vis.quien = cli.quien)),
                   'clics', (select count(*) from cli where cli.dia = dias.dia and cli.variant = 'a')),
                 'b', jsonb_build_object(
                   'visitantes', (select count(distinct vis.quien) from vis where vis.dia = dias.dia and vis.variant = 'b'),
                   'visitantes_con_clic', (select count(distinct cli.quien) from cli where cli.dia = dias.dia and cli.variant = 'b'
                                             and exists (select 1 from vis where vis.variant = cli.variant and vis.dia = cli.dia and vis.quien = cli.quien)),
                   'clics', (select count(*) from cli where cli.dia = dias.dia and cli.variant = 'b'))
               ) order by dias.dia)
          from dias
      ),
      'medicos', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'merchant_id', med.merchant_id,
                 'medico', med.medico,
                 'precio_cur', trim_scale(med.consultation_price_cur),
                 'moneda', med.consultation_currency,
                 'en_b', med.en_b,
                 'clics_a', med.clics_a,
                 'clics_b', med.clics_b,
                 'interesados_b', med.interesados_b,
                 'convertidos_b', med.convertidos_b
               ) order by med.clics_a + med.clics_b desc, med.medico, med.merchant_id)
          from med
         where med.en_b or med.clics_a + med.clics_b > 0 or med.interesados_b > 0
      ), '[]'::jsonb),
      'fuentes', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'fuente', pf.fuente,
                 'visitas_a', pf.visitas_a,
                 'visitantes_a', pf.visitantes_a,
                 'clics_a', pf.clics_a,
                 'visitas_b', pf.visitas_b,
                 'visitantes_b', pf.visitantes_b,
                 'clics_b', pf.clics_b
               ) order by pf.visitantes_a + pf.visitantes_b desc, pf.clics_a + pf.clics_b desc, pf.fuente)
          from por_fuente pf
      ), '[]'::jsonb),
      'excluidos', jsonb_build_object(
        'visitas_equipo', (
          select count(*) from public.directory_page_views v
           where v.origin <> 'publico' and v.created_at >= v_ini and v.created_at < v_fin),
        'clics_equipo', (
          select count(*) from public.directory_contact_clicks c
           where c.origin <> 'publico' and c.created_at >= v_ini and c.created_at < v_fin),
        'visitas_otro', (
          select count(*) from vis_pub where fuente in ('otro', 'publicidad')),
        'clics_otro', (
          select count(*) from cli_pub where fuente in ('otro', 'publicidad'))
      ),
      'visitas_desde', (select min(public.helios_business_date(v.created_at)) from public.directory_page_views v)
    )
  );
end;
$$;

comment on function public.admin_directorio_ab(date, date, boolean) is
  'Prueba A/B del directorio (docs/06): entre dos días de Caracas (incluidos, hasta 366), por variante (a = /directorio, b = /consultas) las visitas, visitantes, clics, visitantes con clic, interesados y convertidos; la serie diaria; los médicos de B y los que tuvieron clics; el desglose por fuente (`fuentes`); lo excluido del equipo y de redes/otra web (`otro`/`publicidad`) cuando `p_excluir_otro = true`; y el primer día con visitas. Solo lo público. Los dos roles.';

revoke all on function public.admin_directorio_ab(date, date, boolean) from public, anon;
grant execute on function public.admin_directorio_ab(date, date, boolean) to authenticated;
