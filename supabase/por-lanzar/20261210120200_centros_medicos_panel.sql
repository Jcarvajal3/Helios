-- ============================================================================
-- Helios — Centros Médicos: RPCs del Panel del Centro (`/centro/*`)
-- (2026-12-10)
--
-- Expone las 12 RPCs consolidadas del panel de centros médicos sobre los
-- cimientos de `20261210120000_centros_medicos_cimientos.sql` y las tablas de
-- pagos consolidados de `20261210120100_centros_medicos_pagos_consolidados.sql`.
--
-- Reglas aplicadas en todas las funciones:
--   · Aislamiento estricto por centro (`helios_center_role_in(p_center_id)`) y
--     validación de que cualquier `p_merchant_id` filtrado pertenezca a ese
--     mismo centro (`42501` en caso contrario).
--   · Respeto a `solo_registra` en `medical_center_users`: la secretaria que
--     solo registra puede listar especialistas y consultar sus propias
--     comisiones, pero recibe `42501` al consultar el historial o detalle de
--     órdenes. Una secretaria regular (`cajero`) solo ve las órdenes que ella
--     registró (`c.requested_by = auth.uid()`).
--   · Ningún total mostrado al centro incluye la Comisión Helios: se usa
--     siempre `helios_merchant_sale_usd(base_usd, vat_usd, amount_usd)` y
--     `base_cur` para montos en la moneda original de la orden.
--   · Privacidad del paciente: nunca se expone deuda, mora, pagos de cuotas ni
--     el motivo de "no disponible"; la cédula en exportaciones va enmascarada.
--   · `LANGUAGE plpgsql`, `SECURITY DEFINER`, `set search_path = public, pg_temp`,
--     `revoke all from public, anon` y `grant execute to authenticated, service_role`.
--
-- Contenido:
--   0. Helpers internos de autorización y validación de centro.
--   1.  `center_doctors`
--   2.  `center_transactions`
--   3.  `center_transactions_summary`
--   4.  `center_charge_detail`
--   5.  `center_overview`
--   6.  `center_daily_series`
--   7.  `center_recurrence`
--   8.  `center_sales_export`
--   9.  `center_commissions`
--   10. `center_commission_items`
--   11. `center_settlement_outlook`
--   12. `center_payout_history`
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Helpers internos del panel de centros médicos
-- ---------------------------------------------------------------------------

create or replace function public.helios_center_solo_registra(p_center_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null or p_center_id is null then
    return false;
  end if;

  return exists (
    select 1
    from public.medical_center_users mcu
    where mcu.user_id = v_me
      and mcu.medical_center_id = p_center_id
      and mcu.is_active
      and mcu.role = 'cajero'
      and mcu.solo_registra
  );
end;
$$;

revoke all on function public.helios_center_solo_registra(uuid) from public, anon, authenticated;
grant execute on function public.helios_center_solo_registra(uuid) to service_role;

create or replace function public.helios_assert_center_access(
  p_center_id       uuid,
  p_require_gerente boolean default false
)
returns public.merchant_role
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me   uuid := auth.uid();
  v_role public.merchant_role;
begin
  if v_me is null then
    raise exception 'No autenticado' using errcode = '28000';
  end if;

  if p_center_id is null then
    raise exception 'No tienes acceso a este centro médico' using errcode = '42501';
  end if;

  v_role := public.helios_center_role_in(p_center_id);
  if v_role is null then
    raise exception 'No tienes acceso a este centro médico' using errcode = '42501';
  end if;

  if p_require_gerente and v_role <> 'gerente' then
    raise exception 'Solo el administrador del centro médico puede consultar esta información'
      using errcode = '42501';
  end if;

  return v_role;
end;
$$;

revoke all on function public.helios_assert_center_access(uuid, boolean) from public, anon, authenticated;
grant execute on function public.helios_assert_center_access(uuid, boolean) to service_role;

create or replace function public.helios_assert_center_ve_el_historial(p_center_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if public.helios_center_solo_registra(p_center_id) then
    raise exception 'Tu cuenta es para registrar pacientes y ver tus comisiones. El historial de pagos en cuotas lo consulta el administrador del centro médico.'
      using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.helios_assert_center_ve_el_historial(uuid) from public, anon, authenticated;
grant execute on function public.helios_assert_center_ve_el_historial(uuid) to service_role;

create or replace function public.helios_assert_center_merchant(
  p_center_id   uuid,
  p_merchant_id uuid
)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_merchant_id is null then
    return;
  end if;

  if not exists (
    select 1
    from public.merchants m
    where m.id = p_merchant_id
      and m.medical_center_id = p_center_id
  ) then
    raise exception 'Ese especialista no pertenece a este centro médico'
      using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.helios_assert_center_merchant(uuid, uuid) from public, anon, authenticated;
grant execute on function public.helios_assert_center_merchant(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 1. center_doctors(p_center_id uuid)
-- ---------------------------------------------------------------------------

create or replace function public.center_doctors(p_center_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.merchant_role;
  v_gerente boolean;
  v_today   date := public.helios_business_date(now());
  v_from    date;
  v_rows    jsonb;
begin
  v_role    := public.helios_assert_center_access(p_center_id, false);
  v_gerente := (v_role = 'gerente');
  v_from    := v_today - 29;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'merchant_id',        m.id,
        'name',               m.name,
        'owner_name',         m.owner_name,
        'doctor_title',       m.doctor_title,
        'specialty',          m.specialty,
        'status',             m.status::text,
        'is_test',            m.is_test,
        'phone',              m.phone,
        'email',              m.email,
        'default_branch_id',  (
          select b.id
          from public.merchant_branches b
          where b.merchant_id = m.id
            and b.is_active
          order by b.is_default desc, b.created_at
          limit 1
        ),
        'sales_30d',          coalesce(s30.cnt, 0)::integer,
        'financed_30d_usd',   round(coalesce(s30.sale_usd, 0), 2),
        'pending_payout_usd', case
          when v_gerente then round(coalesce(outl.total_pending_usd, 0), 2)
          else null
        end,
        'has_panel_access',   exists (
          select 1
          from public.merchant_users mu
          where mu.merchant_id = m.id
            and mu.is_active
        ),
        'has_whatsapp_bot',   exists (
          select 1
          from public.staff_whatsapp_numbers w
          where w.merchant_id = m.id
            and w.revoked_at is null
        )
      )
      order by (m.status = 'active') desc, m.name, m.id
    ),
    '[]'::jsonb
  )
  into v_rows
  from public.merchants m
  left join lateral (
    select
      count(*)::integer as cnt,
      coalesce(sum(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)), 0::numeric) as sale_usd
    from public.charges c
    where c.merchant_id = m.id
      and c.status = 'confirmed'
      and c.business_date between v_from and v_today
  ) s30 on true
  left join lateral (
    select o.total_pending_usd
    from public.helios_settlement_outlook(m.id) o
    where v_gerente
  ) outl on true
  where m.medical_center_id = p_center_id;

  return v_rows;
end;
$$;

comment on function public.center_doctors(uuid) is
  'Lista los especialistas asignados al centro médico con sus estadísticas de 30 días y saldo por cobrar (solo visible para el administrador del centro).';

revoke all on function public.center_doctors(uuid) from public, anon;
grant execute on function public.center_doctors(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. center_transactions(p_center_id, p_from, p_to, p_merchant_id, p_limit)
-- ---------------------------------------------------------------------------

create or replace function public.center_transactions(
  p_center_id   uuid,
  p_from        date default null,
  p_to          date default null,
  p_merchant_id uuid default null,
  p_limit       integer default 200
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.merchant_role;
  v_gerente boolean;
  v_me      uuid := auth.uid();
  v_limit   integer := greatest(least(coalesce(p_limit, 200), 500), 1);
  v_rows    jsonb;
begin
  v_role    := public.helios_assert_center_access(p_center_id, false);
  v_gerente := (v_role = 'gerente');
  perform public.helios_assert_center_ve_el_historial(p_center_id);
  perform public.helios_assert_center_merchant(p_center_id, p_merchant_id);

  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'El rango está al revés: «desde» es posterior a «hasta»'
      using errcode = '22023';
  end if;

  with mias as (
    select c.id,
           c.merchant_id as local,
           m.name as doctor_name,
           c.order_number as num,
           c.business_date as bdate,
           c.confirmed_at as conf,
           c.created_at as creado,
           c.amount_usd as charged,
           public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd) as sale,
           c.user_id as quien,
           c.requested_by as cobro,
           c.concept as concepto,
           c.beneficiary_name as atendido,
           c.staff_commission_usd as comision,
           c.status::text as estado,
           c.expires_at as vence,
           c.down_payment_due_at as limite_inicial,
           c.down_payment_expired_at as inicial_vencida,
           c.currency as moneda,
           coalesce(c.base_cur, public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)) as sale_cur
    from public.charges c
    join public.merchants m on m.id = c.merchant_id
    where m.medical_center_id = p_center_id
      and (p_merchant_id is null or c.merchant_id = p_merchant_id)
      and (c.status in ('confirmed', 'pending', 'declined', 'expired', 'awaiting_down_payment')
           or (c.status = 'reverted' and c.down_payment_expired_at is not null))
      and (p_from is null or c.business_date >= p_from)
      and (p_to is null or c.business_date <= p_to)
      and (v_gerente or c.requested_by = v_me)
    order by c.business_date desc, coalesce(c.confirmed_at, c.created_at) desc, c.id desc
    limit v_limit
  ),
  cuotas as (
    select m.id                                                                 as cid,
           (x->>'sequence')::integer                                            as seq,
           (x->>'due_date')::date                                               as due,
           public.helios_settlement_run_for((x->>'settlement_due_date')::date)  as run
    from mias m
    cross join lateral jsonb_array_elements(public.helios_charge_planned_installments(m.id)) x
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'charge_id',               m.id,
        'merchant_id',             m.local,
        'doctor_name',             m.doctor_name,
        'order_number',            m.num,
        'business_date',           m.bdate,
        'confirmed_at',            m.conf,
        'amount_usd',              m.charged,
        'merchant_sale_usd',       m.sale,
        'customer_name',           p.full_name,
        'staff_name',              case when v_gerente or m.cobro = v_me
                                        then public.helios_staff_name(m.cobro) end,
        'cuota_1_due',             case when m.estado in ('confirmed', 'pending', 'awaiting_down_payment') then c1.due end,
        'cuota_1_run',             case when m.estado in ('confirmed', 'pending', 'awaiting_down_payment') then c1.run end,
        'cuota_2_due',             case when m.estado in ('confirmed', 'pending', 'awaiting_down_payment') then c2.due end,
        'cuota_2_run',             case when m.estado in ('confirmed', 'pending', 'awaiting_down_payment') then c2.run end,
        'concept',                 m.concepto,
        'beneficiary_name',        m.atendido,
        'receipt_status',          case when m.estado = 'confirmed'
                                        then public.helios_charge_receipt(m.id) ->> 'status'
                                        else 'sin_enviar' end,
        'staff_commission_usd',    m.comision,
        'registered_by_name',      case when v_gerente or m.cobro = v_me
                                        then public.helios_staff_name(m.cobro) end,
        'status',                  m.estado,
        'expires_at',              case when m.estado in ('pending', 'expired') then m.vence end,
        'currency',                m.moneda,
        'merchant_sale_cur',       m.sale_cur,
        'down_payment_due_at',     case when m.estado = 'awaiting_down_payment' then m.limite_inicial end,
        'down_payment_expired_at', m.inicial_vencida
      )
      order by m.bdate desc, coalesce(m.conf, m.creado) desc, m.id desc
    ),
    '[]'::jsonb
  )
  into v_rows
  from mias m
  left join public.profiles p on p.id = m.quien
  left join cuotas c1 on c1.cid = m.id and c1.seq = 1
  left join cuotas c2 on c2.cid = m.id and c2.seq = 2;

  return v_rows;
end;
$$;

comment on function public.center_transactions(uuid, date, date, uuid, integer) is
  'Lista los pagos en cuotas de los especialistas del centro médico. El administrador ve todos; la secretaria regular solo los que registró; la secretaria de solo registro recibe 42501.';

revoke all on function public.center_transactions(uuid, date, date, uuid, integer) from public, anon;
grant execute on function public.center_transactions(uuid, date, date, uuid, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. center_transactions_summary(p_center_id, p_from, p_to, p_merchant_id)
-- ---------------------------------------------------------------------------

create or replace function public.center_transactions_summary(
  p_center_id   uuid,
  p_from        date default null,
  p_to          date default null,
  p_merchant_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role            public.merchant_role;
  v_gerente         boolean;
  v_me              uuid := auth.uid();
  v_total_count     integer := 0;
  v_confirmed_count integer := 0;
  v_pending_count   integer := 0;
  v_awaiting_count  integer := 0;
  v_sale_usd        numeric := 0;
  v_sale_usd_part   numeric := 0;
  v_sale_eur        numeric := 0;
  v_commissions_usd numeric := 0;
  v_por_medico      jsonb;
  v_por_personal    jsonb;
begin
  v_role    := public.helios_assert_center_access(p_center_id, false);
  v_gerente := (v_role = 'gerente');
  perform public.helios_assert_center_ve_el_historial(p_center_id);
  perform public.helios_assert_center_merchant(p_center_id, p_merchant_id);

  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'El rango está al revés: «desde» es posterior a «hasta»'
      using errcode = '22023';
  end if;

  select
    count(*)::integer,
    (count(*) filter (where c.status = 'confirmed'))::integer,
    (count(*) filter (where c.status = 'pending'))::integer,
    (count(*) filter (where c.status = 'awaiting_down_payment'))::integer,
    coalesce(sum(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd))
      filter (where c.status = 'confirmed'), 0::numeric),
    coalesce(sum(coalesce(c.base_cur, public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)))
      filter (where c.status = 'confirmed' and coalesce(c.currency, 'USD') = 'USD'), 0::numeric),
    coalesce(sum(coalesce(c.base_cur, 0::numeric))
      filter (where c.status = 'confirmed' and c.currency = 'EUR'), 0::numeric)
  into
    v_total_count,
    v_confirmed_count,
    v_pending_count,
    v_awaiting_count,
    v_sale_usd,
    v_sale_usd_part,
    v_sale_eur
  from public.charges c
  join public.merchants m on m.id = c.merchant_id
  where m.medical_center_id = p_center_id
    and (p_merchant_id is null or c.merchant_id = p_merchant_id)
    and (c.status in ('confirmed', 'pending', 'declined', 'expired', 'awaiting_down_payment')
         or (c.status = 'reverted' and c.down_payment_expired_at is not null))
    and (p_from is null or c.business_date >= p_from)
    and (p_to is null or c.business_date <= p_to)
    and (v_gerente or c.requested_by = v_me);

  select coalesce(sum(sc.amount_usd), 0::numeric)
  into v_commissions_usd
  from public.staff_commissions sc
  join public.charges c on c.id = sc.charge_id
  join public.merchants m on m.id = c.merchant_id
  where m.medical_center_id = p_center_id
    and (p_merchant_id is null or c.merchant_id = p_merchant_id)
    and c.status = 'confirmed'
    and sc.status <> 'revertida'
    and (p_from is null or c.business_date >= p_from)
    and (p_to is null or c.business_date <= p_to)
    and (v_gerente or c.requested_by = v_me);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'merchant_id', x.merchant_id,
        'doctor_name', x.doctor_name,
        'count',       x.cnt,
        'sale_usd',    x.sale_usd,
        'sale_eur',    x.sale_eur
      )
      order by x.sale_usd desc, x.doctor_name
    ),
    '[]'::jsonb
  )
  into v_por_medico
  from (
    select
      m.id as merchant_id,
      m.name as doctor_name,
      count(*)::integer as cnt,
      round(coalesce(sum(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)), 0::numeric), 2) as sale_usd,
      round(coalesce(sum(coalesce(c.base_cur, 0::numeric)) filter (where c.currency = 'EUR'), 0::numeric), 2) as sale_eur
    from public.charges c
    join public.merchants m on m.id = c.merchant_id
    where m.medical_center_id = p_center_id
      and (p_merchant_id is null or c.merchant_id = p_merchant_id)
      and c.status = 'confirmed'
      and (p_from is null or c.business_date >= p_from)
      and (p_to is null or c.business_date <= p_to)
      and (v_gerente or c.requested_by = v_me)
    group by m.id, m.name
  ) x;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'user_id',  x.user_id,
        'name',     x.nombre,
        'role',     x.role,
        'count',    x.cnt,
        'sale_usd', x.sale_usd
      )
      order by x.sale_usd desc, x.nombre
    ),
    '[]'::jsonb
  )
  into v_por_personal
  from (
    select
      c.requested_by as user_id,
      public.helios_staff_name(c.requested_by) as nombre,
      coalesce(
        (select mcu.role::text
         from public.medical_center_users mcu
         where mcu.user_id = c.requested_by
           and mcu.medical_center_id = p_center_id
         order by mcu.is_active desc, (mcu.role = 'gerente') desc, mcu.created_at desc
         limit 1),
        (select mu.role::text
         from public.merchant_users mu
         join public.merchants m2 on m2.id = mu.merchant_id
         where mu.user_id = c.requested_by
           and m2.medical_center_id = p_center_id
         order by mu.is_active desc, (mu.role = 'gerente') desc, mu.created_at desc
         limit 1)
      ) as role,
      count(*)::integer as cnt,
      round(coalesce(sum(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)), 0::numeric), 2) as sale_usd
    from public.charges c
    join public.merchants m on m.id = c.merchant_id
    where m.medical_center_id = p_center_id
      and (p_merchant_id is null or c.merchant_id = p_merchant_id)
      and c.status = 'confirmed'
      and (p_from is null or c.business_date >= p_from)
      and (p_to is null or c.business_date <= p_to)
      and (v_gerente or c.requested_by = v_me)
    group by c.requested_by
  ) x;

  return jsonb_build_object(
    'total_count',                 v_total_count,
    'confirmed_count',             v_confirmed_count,
    'pending_count',               v_pending_count,
    'awaiting_down_payment_count', v_awaiting_count,
    'total_sale_usd',              round(v_sale_usd, 2),
    'total_sale_usd_part',         round(v_sale_usd_part, 2),
    'total_sale_eur',              round(v_sale_eur, 2),
    'total_commissions_usd',       round(v_commissions_usd, 2),
    'por_medico',                  v_por_medico,
    'por_personal',                v_por_personal
  );
end;
$$;

comment on function public.center_transactions_summary(uuid, date, date, uuid) is
  'Resumen de pagos en cuotas del centro médico en un rango, sin incluir la Comisión Helios en ningún total, desglosado por especialista y por personal.';

revoke all on function public.center_transactions_summary(uuid, date, date, uuid) from public, anon;
grant execute on function public.center_transactions_summary(uuid, date, date, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. center_charge_detail(p_center_id uuid, p_charge_id uuid)
-- ---------------------------------------------------------------------------

create or replace function public.center_charge_detail(
  p_center_id uuid,
  p_charge_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role        public.merchant_role;
  v_gerente     boolean;
  v_me          uuid := auth.uid();
  v_charge      public.charges%rowtype;
  v_doctor_name text;
  v_center_of   uuid;
  v_out         jsonb;
begin
  v_role    := public.helios_assert_center_access(p_center_id, false);
  v_gerente := (v_role = 'gerente');
  perform public.helios_assert_center_ve_el_historial(p_center_id);

  select * into v_charge from public.charges where id = p_charge_id;

  if found then
    select m.name, m.medical_center_id
      into v_doctor_name, v_center_of
    from public.merchants m
    where m.id = v_charge.merchant_id;
  end if;

  -- El mismo error exista o no la orden o pertenezca a otro centro.
  if v_charge.id is null or v_center_of is distinct from p_center_id then
    raise exception 'No existe esa orden' using errcode = 'P0002';
  end if;

  if not v_gerente and v_charge.requested_by is distinct from v_me then
    raise exception 'No existe esa orden' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
    'charge_id',               c.id,
    'merchant_id',             c.merchant_id,
    'doctor_name',             v_doctor_name,
    'order_number',            c.order_number,
    'status',                  c.status::text,
    'business_date',           c.business_date,
    'created_at',              c.created_at,
    'confirmed_at',            c.confirmed_at,
    'down_payment_pct',        c.down_payment_pct,
    'down_payment_due_at',     c.down_payment_due_at,
    'activated_at',            c.activated_at,
    'down_payment_expired_at', c.down_payment_expired_at,
    'void_reason',             c.void_reason,
    'is_test',                 c.is_test,
    -- Solo el nombre del paciente (ni deuda, ni mora, ni pagos de cuotas).
    'customer_name',           p.full_name,
    'staff_name',              public.helios_staff_name(c.requested_by),
    'merchant_sale_usd',       public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd),
    'base_usd',                c.base_usd,
    'vat_usd',                 c.vat_usd,
    'amount_usd',              c.amount_usd,
    'consumer_fee_usd',        c.consumer_fee_usd,
    'consumer_fee_vat_usd',    c.consumer_fee_vat_usd,
    'merchant_fee_usd',        case when v_gerente then c.merchant_fee_usd end,
    'merchant_fee_vat_usd',    case when v_gerente then c.merchant_fee_vat_usd end,
    'merchant_net_usd',        case when v_gerente then c.merchant_net_usd end,
    'currency',                c.currency,
    'merchant_sale_cur',       coalesce(c.base_cur, public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)),
    'base_cur',                c.base_cur,
    'consumer_fee_cur',        c.consumer_fee_cur,
    'consumer_fee_vat_cur',    c.consumer_fee_vat_cur,
    'merchant_net_cur',        case when v_gerente then c.merchant_net_cur end,
    'is_gerente',              v_gerente,
    'branch',                  case when b.id is null then null else jsonb_build_object(
                                 'id', b.id, 'name', b.name, 'address', b.address
                               ) end,
    'concept',                 c.concept,
    'beneficiary_name',        c.beneficiary_name,
    'receipt',                 public.helios_charge_receipt(c.id),
    'staff_commission_usd',    c.staff_commission_usd,
    'commission_staff_name',   case when c.commission_staff_id is not null
                                    then public.helios_staff_name(c.commission_staff_id) end,
    'payer_count',             1
  )
  into v_out
  from public.charges c
  left join public.merchant_branches b on b.id = c.branch_id
  left join public.profiles p on p.id = c.user_id
  where c.id = p_charge_id;

  v_out := v_out || jsonb_build_object('items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'name',           ci.name,
      'quantity',       ci.quantity,
      'unit_price_usd', ci.unit_price_usd,
      'line_total_usd', ci.line_total_usd,
      'line_total_cur', round(ci.line_total_usd * coalesce(v_charge.base_cur, v_charge.base_usd)
                              / nullif(v_charge.base_usd, 0), 2)
    ) order by ci.position, ci.created_at)
    from public.charge_items ci
    where ci.charge_id = p_charge_id
  ), '[]'::jsonb));

  -- Solo las fechas de cuotas (`sequence > 0`) y cuándo se le pagó al centro/especialista;
  -- nunca si el paciente pagó.
  v_out := v_out || jsonb_build_object('installments', coalesce((
    select jsonb_agg(jsonb_build_object(
      'sequence',            m.seq,
      'due_date',            m.due,
      'run_date',            public.helios_settlement_run_for(m.cobro),
      'paid_to_merchant_on', (
        select max(coalesce(mp.paid_on, mp.business_date))
        from public.settlements s
        join public.merchant_payout_items it on it.settlement_id = s.id
        join public.merchant_payouts mp on mp.id = it.payout_id
        where s.charge_id = p_charge_id
          and s.reason = 'scheduled_installment'
          and s.business_date = m.cobro
          and s.status = 'paid'
      )
    ) order by m.seq)
    from (
      select i.sequence as seq, min(i.due_date) as due, min(i.settlement_due_date) as cobro
      from public.installments i
      where i.charge_id = p_charge_id
        and i.sequence > 0
      group by i.sequence
    ) m
  ), '[]'::jsonb));

  -- Plan de liquidación de cada parte (adelanto, mitades y comisión).
  v_out := v_out || jsonb_build_object('payouts', coalesce((
    select jsonb_agg(jsonb_build_object(
      'kind',       x.kind,
      'sequence',   x.seq,
      'due_date',   x.due,
      'run_date',   public.helios_settlement_run_for(x.due),
      'amount_usd', case when v_gerente or x.kind = 'staff_commission' then x.amount end,
      'paid_usd',   case when v_gerente or x.kind = 'staff_commission' then x.paid end,
      'status',     case when v_gerente or x.kind = 'staff_commission' then x.status end,
      'currency',   x.moneda,
      'amount_cur', case when v_gerente or x.kind = 'staff_commission' then x.amount_c end,
      'paid_cur',   case when v_gerente or x.kind = 'staff_commission' then x.paid_c end
    ) order by x.due, x.seq nulls first)
    from (
      select 'advance'::text as kind,
             null::smallint  as seq,
             s.due_date      as due,
             s.amount_usd    as amount,
             s.paid_usd      as paid,
             s.status::text  as status,
             s.currency      as moneda,
             s.amount_cur    as amount_c,
             s.paid_cur      as paid_c
      from public.settlements s
      where s.charge_id = p_charge_id
        and s.reason = 'advance'

      union all

      select 'installment',
             m.seq,
             m.cobro,
             s.amount_usd,
             s.paid_usd,
             s.status::text,
             coalesce(s.currency, v_charge.currency),
             s.amount_cur,
             s.paid_cur
      from (
        select i.sequence as seq, min(i.settlement_due_date) as cobro
        from public.installments i
        where i.charge_id = p_charge_id
          and i.sequence > 0
        group by i.sequence
      ) m
      left join public.settlements s
        on s.charge_id = p_charge_id
       and s.reason = 'scheduled_installment'
       and s.business_date = m.cobro

      union all

      select 'staff_commission',
             null::smallint,
             s.due_date,
             s.amount_usd,
             s.paid_usd,
             s.status::text,
             s.currency,
             s.amount_cur,
             s.paid_cur
      from public.settlements s
      where s.charge_id = p_charge_id
        and s.reason = 'staff_commission'
    ) x
  ), '[]'::jsonb));

  return v_out;
end;
$$;

comment on function public.center_charge_detail(uuid, uuid) is
  'Detalle de una orden perteneciente a un especialista del centro médico, con el mismo contrato de `merchant_charge_detail` más `merchant_id`, `doctor_name` e `is_gerente`.';

revoke all on function public.center_charge_detail(uuid, uuid) from public, anon;
grant execute on function public.center_charge_detail(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. center_overview(p_center_id, p_days, p_merchant_id)
-- ---------------------------------------------------------------------------

create or replace function public.center_overview(
  p_center_id   uuid,
  p_days        integer default 30,
  p_merchant_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_days           integer := greatest(least(coalesce(p_days, 30), 365), 1);
  v_today          date    := public.helios_business_date(now());
  v_from           date;
  v_count          integer := 0;
  v_gross          numeric := 0;
  v_net            numeric := 0;
  v_active_doctors integer := 0;
  v_best_day       date;
  v_best_day_usd   numeric := 0;
  v_por_medico     jsonb;
begin
  perform public.helios_assert_center_access(p_center_id, true);
  perform public.helios_assert_center_merchant(p_center_id, p_merchant_id);

  v_from := v_today - (v_days - 1);

  select
    count(*)::integer,
    coalesce(sum(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)), 0::numeric),
    coalesce(sum(coalesce(c.merchant_net_usd,
      public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd))), 0::numeric),
    count(distinct c.merchant_id)::integer
  into v_count, v_gross, v_net, v_active_doctors
  from public.charges c
  join public.merchants m on m.id = c.merchant_id
  where m.medical_center_id = p_center_id
    and (p_merchant_id is null or c.merchant_id = p_merchant_id)
    and c.status = 'confirmed'
    and c.business_date between v_from and v_today;

  select
    c.business_date,
    sum(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd))
  into v_best_day, v_best_day_usd
  from public.charges c
  join public.merchants m on m.id = c.merchant_id
  where m.medical_center_id = p_center_id
    and (p_merchant_id is null or c.merchant_id = p_merchant_id)
    and c.status = 'confirmed'
    and c.business_date between v_from and v_today
  group by c.business_date
  order by 2 desc, 1 desc
  limit 1;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'merchant_id',    x.merchant_id,
        'doctor_name',    x.doctor_name,
        'specialty',      x.specialty,
        'count',          x.cnt,
        'gross_usd',      round(x.gross_usd, 2),
        'avg_ticket_usd', public.helios_avg_ticket_usd(x.gross_usd, x.cnt)
      )
      order by x.gross_usd desc, x.doctor_name
    ),
    '[]'::jsonb
  )
  into v_por_medico
  from (
    select
      m.id as merchant_id,
      m.name as doctor_name,
      m.specialty as specialty,
      coalesce(ch.cnt, 0)::integer as cnt,
      coalesce(ch.gross_usd, 0::numeric) as gross_usd
    from public.merchants m
    left join lateral (
      select
        count(*)::integer as cnt,
        coalesce(sum(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)), 0::numeric) as gross_usd
      from public.charges c
      where c.merchant_id = m.id
        and c.status = 'confirmed'
        and c.business_date between v_from and v_today
    ) ch on true
    where m.medical_center_id = p_center_id
      and (p_merchant_id is null or m.id = p_merchant_id)
      and (m.status = 'active' or coalesce(ch.cnt, 0) > 0 or p_merchant_id is not null)
  ) x;

  return jsonb_build_object(
    'days',           v_days,
    'count',          v_count,
    'gross_usd',      round(v_gross, 2),
    'net_usd',        round(v_net, 2),
    'avg_ticket_usd', public.helios_avg_ticket_usd(v_gross, v_count),
    'best_day',       v_best_day,
    'best_day_usd',   round(coalesce(v_best_day_usd, 0::numeric), 2),
    'active_doctors', v_active_doctors,
    'por_medico',     v_por_medico
  );
end;
$$;

comment on function public.center_overview(uuid, integer, uuid) is
  'Resumen de actividad del centro médico en los últimos `p_days` días operativos (solo administrador del centro). Nunca incluye la Comisión Helios.';

revoke all on function public.center_overview(uuid, integer, uuid) from public, anon;
grant execute on function public.center_overview(uuid, integer, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. center_daily_series(p_center_id, p_days, p_merchant_id)
-- ---------------------------------------------------------------------------

create or replace function public.center_daily_series(
  p_center_id   uuid,
  p_days        integer default 30,
  p_merchant_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_days  integer := greatest(least(coalesce(p_days, 30), 365), 1);
  v_today date    := public.helios_business_date(now());
  v_from  date;
  v_rows  jsonb;
begin
  perform public.helios_assert_center_access(p_center_id, true);
  perform public.helios_assert_center_merchant(p_center_id, p_merchant_id);

  v_from := v_today - (v_days - 1);

  with days as (
    select generate_series(v_from, v_today, interval '1 day')::date as d
  ),
  por_dia as (
    select
      c.business_date as d,
      count(*)::integer as cnt,
      coalesce(sum(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)), 0::numeric) as gross_usd,
      coalesce(sum(coalesce(c.merchant_net_usd,
        public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd))), 0::numeric) as net_usd
    from public.charges c
    join public.merchants m on m.id = c.merchant_id
    where m.medical_center_id = p_center_id
      and (p_merchant_id is null or c.merchant_id = p_merchant_id)
      and c.status = 'confirmed'
      and c.business_date between v_from and v_today
    group by c.business_date
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'business_date', days.d,
        'count',         coalesce(pd.cnt, 0)::integer,
        'gross_usd',     round(coalesce(pd.gross_usd, 0::numeric), 2),
        'net_usd',       round(coalesce(pd.net_usd, 0::numeric), 2)
      )
      order by days.d
    ),
    '[]'::jsonb
  )
  into v_rows
  from days
  left join por_dia pd on pd.d = days.d;

  return v_rows;
end;
$$;

comment on function public.center_daily_series(uuid, integer, uuid) is
  'Serie diaria de órdenes confirmadas del centro médico (solo administrador del centro). Nunca incluye la Comisión Helios.';

revoke all on function public.center_daily_series(uuid, integer, uuid) from public, anon;
grant execute on function public.center_daily_series(uuid, integer, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. center_recurrence(p_center_id, p_days, p_merchant_id)
-- ---------------------------------------------------------------------------

create or replace function public.center_recurrence(
  p_center_id   uuid,
  p_days        integer default 30,
  p_merchant_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_days   integer := greatest(least(coalesce(p_days, 30), 365), 1);
  v_today  date    := public.helios_business_date(now());
  v_from   date;
  v_result jsonb;
begin
  perform public.helios_assert_center_access(p_center_id, true);
  perform public.helios_assert_center_merchant(p_center_id, p_merchant_id);

  v_from := v_today - (v_days - 1);

  with por_persona as (
    select
      c.user_id as uid,
      count(*)::integer as veces
    from public.charges c
    join public.merchants m on m.id = c.merchant_id
    where m.medical_center_id = p_center_id
      and (p_merchant_id is null or c.merchant_id = p_merchant_id)
      and c.status = 'confirmed'
      and c.business_date between v_from and v_today
    group by c.user_id
  )
  select jsonb_build_object(
    'days',               v_days,
    'unique_patients',    count(*)::integer,
    'returning_patients', (count(*) filter (where p.veces >= 2))::integer,
    'buckets', jsonb_build_object(
      'once',      (count(*) filter (where p.veces = 1))::integer,
      'twice',     (count(*) filter (where p.veces = 2))::integer,
      'three',     (count(*) filter (where p.veces = 3))::integer,
      'four_plus', (count(*) filter (where p.veces >= 4))::integer
    )
  )
  into v_result
  from por_persona p;

  return v_result;
end;
$$;

comment on function public.center_recurrence(uuid, integer, uuid) is
  'Recurrencia de pacientes en el centro médico (o en un especialista del centro) en los últimos `p_days` días operativos (solo administrador del centro).';

revoke all on function public.center_recurrence(uuid, integer, uuid) from public, anon;
grant execute on function public.center_recurrence(uuid, integer, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. center_sales_export(p_center_id, p_from, p_to, p_merchant_id)
-- ---------------------------------------------------------------------------

create or replace function public.center_sales_export(
  p_center_id   uuid,
  p_from        date,
  p_to          date,
  p_merchant_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_max   integer := 20000;
  v_count bigint;
  v_rows  jsonb;
begin
  perform public.helios_assert_center_access(p_center_id, true);
  perform public.helios_assert_center_merchant(p_center_id, p_merchant_id);

  select count(*)
  into v_count
  from public.charges c
  join public.merchants m on m.id = c.merchant_id
  where m.medical_center_id = p_center_id
    and (p_merchant_id is null or c.merchant_id = p_merchant_id)
    and c.business_date between p_from and p_to
    and c.status in ('confirmed', 'reverted')
    and not (coalesce(c.down_payment_pct, 0) > 0 and c.activated_at is null);

  perform public.helios_assert_sales_export(p_from, p_to, v_count, v_max);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'doctor_name',      m.name,
        'order_number',     c.order_number,
        'business_date',    c.business_date,
        'status',           c.status::text,
        'currency',         coalesce(c.currency, 'USD'),
        'base_cur',         round(coalesce(c.base_cur,
                              public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd)), 2),
        'base_usd',         round(public.helios_merchant_sale_usd(c.base_usd, c.vat_usd, c.amount_usd), 2),
        'concept',          c.concept,
        'patient_name',     coalesce(nullif(btrim(p.full_name), ''),
                              nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '')),
        'patient_document', public.helios_mask_document(p.document_number),
        'requested_by',     public.helios_staff_name(c.requested_by),
        'channel',          c.channel
      )
      order by c.business_date, c.confirmed_at, c.order_number
    ),
    '[]'::jsonb
  )
  into v_rows
  from public.charges c
  join public.merchants m on m.id = c.merchant_id
  left join public.profiles p on p.id = c.user_id
  where m.medical_center_id = p_center_id
    and (p_merchant_id is null or c.merchant_id = p_merchant_id)
    and c.business_date between p_from and p_to
    and c.status in ('confirmed', 'reverted')
    and not (coalesce(c.down_payment_pct, 0) > 0 and c.activated_at is null);

  return v_rows;
end;
$$;

comment on function public.center_sales_export(uuid, date, date, uuid) is
  'Filas listas para exportar a CSV los pagos en cuotas del centro médico en un rango de fechas (solo administrador del centro; cédula enmascarada y montos sin Comisión Helios).';

revoke all on function public.center_sales_export(uuid, date, date, uuid) from public, anon;
grant execute on function public.center_sales_export(uuid, date, date, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. center_commissions(p_center_id, p_from, p_to, p_merchant_id)
-- ---------------------------------------------------------------------------

create or replace function public.center_commissions(
  p_center_id   uuid,
  p_from        date default null,
  p_to          date default null,
  p_merchant_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.merchant_role;
  v_gerente boolean;
  v_me      uuid := auth.uid();
  v_result  jsonb;
begin
  -- Incluso una secretaria con `solo_registra` puede ver sus propias comisiones.
  v_role    := public.helios_assert_center_access(p_center_id, false);
  v_gerente := (v_role = 'gerente');
  perform public.helios_assert_center_merchant(p_center_id, p_merchant_id);

  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'El rango está al revés: «desde» es posterior a «hasta»'
      using errcode = '22023';
  end if;

  with base as (
    select
      sc.staff_user_id,
      m.id as merchant_id,
      m.name as doctor_name,
      date_trunc('week', c.business_date::timestamp)::date as week_start,
      sc.amount_usd,
      case
        when sc.status = 'pagada' then sc.amount_usd
        else least(coalesce(s.paid_usd, 0::numeric), sc.amount_usd)
      end as paid_usd
    from public.staff_commissions sc
    join public.charges c on c.id = sc.charge_id
    join public.merchants m on m.id = sc.merchant_id
    left join public.settlements s on s.id = sc.settlement_id
    where m.medical_center_id = p_center_id
      and (p_merchant_id is null or sc.merchant_id = p_merchant_id)
      and (v_gerente or sc.staff_user_id = v_me)
      and sc.status <> 'revertida'
      and (p_from is null or c.business_date >= p_from)
      and (p_to is null or c.business_date <= p_to)
  ),
  por_personal as (
    select
      b.staff_user_id as user_id,
      public.helios_staff_name(b.staff_user_id) as nombre,
      coalesce(
        (select mcu.role::text
         from public.medical_center_users mcu
         where mcu.user_id = b.staff_user_id
           and mcu.medical_center_id = p_center_id
         order by mcu.is_active desc, (mcu.role = 'gerente') desc, mcu.created_at desc
         limit 1),
        (select mu.role::text
         from public.merchant_users mu
         join public.merchants m2 on m2.id = mu.merchant_id
         where mu.user_id = b.staff_user_id
           and m2.medical_center_id = p_center_id
         order by mu.is_active desc, (mu.role = 'gerente') desc, mu.created_at desc
         limit 1)
      ) as role,
      count(*)::integer as cnt,
      round(coalesce(sum(b.amount_usd), 0::numeric), 2) as total_usd,
      round(coalesce(sum(b.amount_usd - b.paid_usd), 0::numeric), 2) as pending_usd,
      round(coalesce(sum(b.paid_usd), 0::numeric), 2) as paid_usd
    from base b
    group by b.staff_user_id
  ),
  por_semana as (
    select
      b.week_start,
      count(*)::integer as cnt,
      round(coalesce(sum(b.amount_usd), 0::numeric), 2) as total_usd,
      round(coalesce(sum(b.amount_usd - b.paid_usd), 0::numeric), 2) as pending_usd,
      round(coalesce(sum(b.paid_usd), 0::numeric), 2) as paid_usd
    from base b
    group by b.week_start
  ),
  por_medico as (
    select
      b.merchant_id,
      b.doctor_name,
      count(*)::integer as cnt,
      round(coalesce(sum(b.amount_usd), 0::numeric), 2) as total_usd,
      round(coalesce(sum(b.amount_usd - b.paid_usd), 0::numeric), 2) as pending_usd,
      round(coalesce(sum(b.paid_usd), 0::numeric), 2) as paid_usd
    from base b
    group by b.merchant_id, b.doctor_name
  )
  select jsonb_build_object(
    'summary', (
      select jsonb_build_object(
        'total_usd',   round(coalesce(sum(b.amount_usd), 0::numeric), 2),
        'pending_usd', round(coalesce(sum(b.amount_usd - b.paid_usd), 0::numeric), 2),
        'paid_usd',    round(coalesce(sum(b.paid_usd), 0::numeric), 2),
        'count',       count(*)::integer
      )
      from base b
    ),
    'by_staff', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'user_id',     ps.user_id,
          'name',        ps.nombre,
          'role',        ps.role,
          'count',       ps.cnt,
          'total_usd',   ps.total_usd,
          'pending_usd', ps.pending_usd,
          'paid_usd',    ps.paid_usd
        )
        order by ps.total_usd desc, ps.nombre
      )
      from por_personal ps
    ), '[]'::jsonb),
    'by_week', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'week_start',  pw.week_start,
          'count',       pw.cnt,
          'total_usd',   pw.total_usd,
          'pending_usd', pw.pending_usd,
          'paid_usd',    pw.paid_usd
        )
        order by pw.week_start desc
      )
      from por_semana pw
    ), '[]'::jsonb),
    'by_doctor', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'merchant_id', pm.merchant_id,
          'doctor_name', pm.doctor_name,
          'count',       pm.cnt,
          'total_usd',   pm.total_usd,
          'pending_usd', pm.pending_usd,
          'paid_usd',    pm.paid_usd
        )
        order by pm.total_usd desc, pm.doctor_name
      )
      from por_medico pm
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$$;

comment on function public.center_commissions(uuid, date, date, uuid) is
  'Comisiones del personal del centro médico agrupadas por total, por persona, por semana y por especialista. La secretaria solo ve sus propias comisiones.';

revoke all on function public.center_commissions(uuid, date, date, uuid) from public, anon;
grant execute on function public.center_commissions(uuid, date, date, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10. center_commission_items(p_center_id, p_from, p_to, p_staff_user_id, p_merchant_id)
-- ---------------------------------------------------------------------------

create or replace function public.center_commission_items(
  p_center_id     uuid,
  p_from          date default null,
  p_to            date default null,
  p_staff_user_id uuid default null,
  p_merchant_id   uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.merchant_role;
  v_gerente boolean;
  v_me      uuid := auth.uid();
  v_rows    jsonb;
begin
  -- Incluso una secretaria con `solo_registra` puede ver el detalle de sus propias comisiones.
  v_role    := public.helios_assert_center_access(p_center_id, false);
  v_gerente := (v_role = 'gerente');
  perform public.helios_assert_center_merchant(p_center_id, p_merchant_id);

  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'El rango está al revés: «desde» es posterior a «hasta»'
      using errcode = '22023';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',            sc.id,
        'charge_id',     sc.charge_id,
        'order_number',  c.order_number,
        'merchant_id',   sc.merchant_id,
        'doctor_name',   m.name,
        'business_date', c.business_date,
        'staff_user_id', sc.staff_user_id,
        'staff_name',    public.helios_staff_name(sc.staff_user_id),
        'amount_usd',    sc.amount_usd,
        'status',        sc.status,
        'concept',       c.concept,
        'pay_date',      case when s.due_date is not null
                              then public.helios_settlement_run_for(s.due_date) end,
        'paid_on',       case when sc.status = 'pagada' then po.paid_on end
      )
      order by sc.created_at desc, sc.id desc
    ),
    '[]'::jsonb
  )
  into v_rows
  from public.staff_commissions sc
  join public.charges c on c.id = sc.charge_id
  join public.merchants m on m.id = sc.merchant_id
  left join public.settlements s on s.id = sc.settlement_id
  left join lateral (
    select coalesce(mp.paid_on, mp.business_date) as paid_on
    from public.merchant_payout_items it
    join public.merchant_payouts mp on mp.id = it.payout_id
    where sc.settlement_id is not null
      and it.settlement_id = sc.settlement_id
    order by mp.created_at desc
    limit 1
  ) po on true
  where m.medical_center_id = p_center_id
    and (p_merchant_id is null or sc.merchant_id = p_merchant_id)
    and (v_gerente or sc.staff_user_id = v_me)
    and (p_staff_user_id is null or sc.staff_user_id = p_staff_user_id)
    and (p_from is null or c.business_date >= p_from)
    and (p_to is null or c.business_date <= p_to);

  return v_rows;
end;
$$;

comment on function public.center_commission_items(uuid, date, date, uuid, uuid) is
  'Detalle orden por orden de las comisiones del personal del centro médico. La secretaria solo ve las suyas.';

revoke all on function public.center_commission_items(uuid, date, date, uuid, uuid) from public, anon;
grant execute on function public.center_commission_items(uuid, date, date, uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 11. center_settlement_outlook(p_center_id uuid)
-- ---------------------------------------------------------------------------

create or replace function public.center_settlement_outlook(p_center_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today          date := public.helios_business_date(now());
  v_next_run       date := public.helios_next_settlement_run(now());
  v_paid_total     numeric := 0;
  v_last_payout_on date;
  v_last_payout_usd numeric;
  v_result         jsonb;
begin
  perform public.helios_assert_center_access(p_center_id, true);

  -- Total transferido y última transferencia: combina `center_payouts` y
  -- transferencias individuales previas (`merchant_payouts where center_payout_id is null`)
  -- sin contar doble las filas hijas de una transferencia consolidada.
  with todos_pagos as (
    select
      cp.paid_on as paid_on,
      cp.created_at,
      cp.amount_usd
    from public.center_payouts cp
    where cp.medical_center_id = p_center_id

    union all

    select
      coalesce(mp.paid_on, mp.business_date) as paid_on,
      mp.created_at,
      mp.amount_usd
    from public.merchant_payouts mp
    join public.merchants m on m.id = mp.merchant_id
    where m.medical_center_id = p_center_id
      and mp.center_payout_id is null
  )
  select
    coalesce(sum(tp.amount_usd), 0::numeric),
    (select tp2.paid_on from todos_pagos tp2 order by tp2.paid_on desc nulls last, tp2.created_at desc limit 1),
    (select tp2.amount_usd from todos_pagos tp2 order by tp2.paid_on desc nulls last, tp2.created_at desc limit 1)
  into v_paid_total, v_last_payout_on, v_last_payout_usd
  from todos_pagos tp;

  with por_doc as (
    select
      m.id as merchant_id,
      m.name as doctor_name,
      m.specialty,
      o.next_run_usd,
      o.accrued_usd,
      o.accrued_count,
      o.overdue_usd,
      o.oldest_due_date,
      o.upcoming_usd,
      o.total_pending_usd,
      o.accrued_consultas_usd,
      o.accrued_comisiones_usd,
      o.next_run_consultas_usd,
      o.next_run_comisiones_usd
    from public.merchants m
    cross join lateral public.helios_settlement_outlook(m.id) o
    where m.medical_center_id = p_center_id
  )
  select jsonb_build_object(
    'today_date',              v_today,
    'next_run_date',           v_next_run,
    'next_run_usd',            coalesce(sum(d.next_run_usd), 0::numeric),
    'accrued_usd',             coalesce(sum(d.accrued_usd), 0::numeric),
    'accrued_count',           coalesce(sum(d.accrued_count), 0)::integer,
    'overdue_usd',             coalesce(sum(d.overdue_usd), 0::numeric),
    'oldest_due_date',         min(d.oldest_due_date),
    'upcoming_usd',            coalesce(sum(d.upcoming_usd), 0::numeric),
    'total_pending_usd',       coalesce(sum(d.total_pending_usd), 0::numeric),
    'accrued_consultas_usd',   coalesce(sum(d.accrued_consultas_usd), 0::numeric),
    'accrued_comisiones_usd',  coalesce(sum(d.accrued_comisiones_usd), 0::numeric),
    'next_run_consultas_usd',  coalesce(sum(d.next_run_consultas_usd), 0::numeric),
    'next_run_comisiones_usd', coalesce(sum(d.next_run_comisiones_usd), 0::numeric),
    'paid_total_usd',          v_paid_total,
    'last_payout_on',          v_last_payout_on,
    'last_payout_usd',         v_last_payout_usd,
    'por_medico', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'merchant_id',       d2.merchant_id,
          'doctor_name',       d2.doctor_name,
          'specialty',         d2.specialty,
          'accrued_usd',       d2.accrued_usd,
          'upcoming_usd',      d2.upcoming_usd,
          'total_pending_usd', d2.total_pending_usd,
          'pending_count',     d2.accrued_count
        )
        order by d2.total_pending_usd desc, d2.accrued_usd desc, d2.doctor_name
      )
      from por_doc d2
    ), '[]'::jsonb)
  )
  into v_result
  from por_doc d;

  return v_result;
end;
$$;

comment on function public.center_settlement_outlook(uuid) is
  'Previsión consolidada de pagos por cobrar y ya transferidos al centro médico, con desglose por especialista (solo administrador del centro).';

revoke all on function public.center_settlement_outlook(uuid) from public, anon;
grant execute on function public.center_settlement_outlook(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 12. center_payout_history(p_center_id uuid, p_limit integer default 100)
-- ---------------------------------------------------------------------------

create or replace function public.center_payout_history(
  p_center_id uuid,
  p_limit     integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit   integer := greatest(least(coalesce(p_limit, 100), 500), 1);
  v_payouts jsonb;
  v_pending jsonb;
begin
  perform public.helios_assert_center_access(p_center_id, true);

  with combinado as (
    select
      cp.id,
      'center'::text as kind,
      cp.paid_on,
      cp.business_date,
      cp.created_at,
      cp.amount_usd,
      cp.consultas_usd,
      cp.comisiones_usd,
      cp.saldo_usd,
      cp.amount_ves,
      cp.fx_rate,
      cp.amount_eur,
      cp.fx_rate_eur,
      cp.method,
      cp.reference,
      cp.note,
      coalesce((
        select count(distinct mp.merchant_id)::integer
        from public.merchant_payouts mp
        where mp.center_payout_id = cp.id
      ), 0) as doctors_count,
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'settlement_id', s.id,
            'merchant_id',   s.merchant_id,
            'doctor_name',   m.name,
            'order_number',  c.order_number,
            'reason',        s.reason::text,
            'applied_usd',   it.amount_usd,
            'currency',      coalesce(it.currency, s.currency, 'USD'),
            'applied_cur',   coalesce(it.amount_cur, it.amount_usd),
            'due_date',      s.due_date
          )
          order by s.due_date nulls last, m.name, c.order_number nulls last, s.id
        )
        from public.merchant_payouts mp
        join public.merchant_payout_items it on it.payout_id = mp.id
        join public.settlements s on s.id = it.settlement_id
        join public.merchants m on m.id = s.merchant_id
        left join public.charges c on c.id = s.charge_id
        where mp.center_payout_id = cp.id
      ), '[]'::jsonb) as items
    from public.center_payouts cp
    where cp.medical_center_id = p_center_id

    union all

    select
      mp.id,
      'merchant'::text as kind,
      coalesce(mp.paid_on, mp.business_date) as paid_on,
      mp.business_date,
      mp.created_at,
      mp.amount_usd,
      coalesce(mp.consultas_usd, (
        select coalesce(sum(it.amount_usd), 0::numeric)
        from public.merchant_payout_items it
        join public.settlements s on s.id = it.settlement_id
        where it.payout_id = mp.id
          and s.reason <> 'staff_commission'
      )) as consultas_usd,
      coalesce(mp.comisiones_usd, (
        select coalesce(sum(it.amount_usd), 0::numeric)
        from public.merchant_payout_items it
        join public.settlements s on s.id = it.settlement_id
        where it.payout_id = mp.id
          and s.reason = 'staff_commission'
      )) as comisiones_usd,
      coalesce(mp.saldo_usd, 0::numeric) as saldo_usd,
      mp.amount_ves,
      mp.fx_rate,
      mp.amount_eur,
      mp.fx_rate_eur,
      mp.method,
      mp.reference,
      mp.note,
      1::integer as doctors_count,
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'settlement_id', s.id,
            'merchant_id',   s.merchant_id,
            'doctor_name',   m2.name,
            'order_number',  c.order_number,
            'reason',        s.reason::text,
            'applied_usd',   it.amount_usd,
            'currency',      coalesce(it.currency, s.currency, 'USD'),
            'applied_cur',   coalesce(it.amount_cur, it.amount_usd),
            'due_date',      s.due_date
          )
          order by s.due_date nulls last, m2.name, c.order_number nulls last, s.id
        )
        from public.merchant_payout_items it
        join public.settlements s on s.id = it.settlement_id
        join public.merchants m2 on m2.id = s.merchant_id
        left join public.charges c on c.id = s.charge_id
        where it.payout_id = mp.id
      ), '[]'::jsonb) as items
    from public.merchant_payouts mp
    join public.merchants m on m.id = mp.merchant_id
    where m.medical_center_id = p_center_id
      and mp.center_payout_id is null
  ),
  recortado as (
    select *
    from combinado
    order by paid_on desc nulls last, created_at desc, id desc
    limit v_limit
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',             r.id,
        'kind',           r.kind,
        'paid_on',        r.paid_on,
        'business_date',  r.business_date,
        'amount_usd',     r.amount_usd,
        'consultas_usd',  r.consultas_usd,
        'comisiones_usd', r.comisiones_usd,
        'saldo_usd',      r.saldo_usd,
        'amount_ves',     r.amount_ves,
        'fx_rate',        r.fx_rate,
        'amount_eur',     r.amount_eur,
        'fx_rate_eur',    r.fx_rate_eur,
        'method',         r.method,
        'reference',      r.reference,
        'note',           r.note,
        'doctors_count',  r.doctors_count,
        'items',          r.items
      )
      order by r.paid_on desc nulls last, r.created_at desc, r.id desc
    ),
    '[]'::jsonb
  )
  into v_payouts
  from recortado r;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',           s.id,
        'merchant_id',  s.merchant_id,
        'doctor_name',  m.name,
        'order_number', c.order_number,
        'reason',       s.reason::text,
        'status',       s.status::text,
        'amount_usd',   s.amount_usd,
        'paid_usd',     s.paid_usd,
        'pending_usd',  s.amount_usd - s.paid_usd,
        'currency',     coalesce(s.currency, 'USD'),
        'amount_cur',   coalesce(s.amount_cur, s.amount_usd),
        'paid_cur',     coalesce(s.paid_cur, s.paid_usd),
        'due_date',     s.due_date,
        'run_date',     public.helios_settlement_run_for(coalesce(s.due_date, s.business_date))
      )
      order by s.due_date asc nulls last, m.name asc, c.order_number asc nulls last, s.id asc
    ),
    '[]'::jsonb
  )
  into v_pending
  from public.settlements s
  join public.merchants m on m.id = s.merchant_id
  left join public.charges c on c.id = s.charge_id
  where m.medical_center_id = p_center_id
    and s.status in ('pending', 'partial');

  return jsonb_build_object(
    'payouts',             v_payouts,
    'pending_settlements', v_pending
  );
end;
$$;

comment on function public.center_payout_history(uuid, integer) is
  'Historial de transferencias recibidas (consolidadas del centro y pagos individuales previos) con su desglose por especialista, más las liquidaciones devengadas pendientes de transferir (solo administrador del centro).';

revoke all on function public.center_payout_history(uuid, integer) from public, anon;
grant execute on function public.center_payout_history(uuid, integer) to authenticated, service_role;
