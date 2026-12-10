-- ============================================================================
-- Helios — Centros Médicos: Cimientos, Afiliación, Directorio y Personal
-- (2026-12-10)
--
-- Introduce los centros médicos como entidades que agrupan múltiples médicos
-- especialistas bajo una cuenta de pago compartida, un teléfono/WhatsApp de
-- contacto común en el directorio público y un panel propio (`/centro/*`) con
-- personal dedicado (`gerente` / `cajero`), preservando intacta la contabilidad
-- por `merchant_id` en el libro (`merchant_payable`).
--
-- Contenido:
--   1. Tablas `medical_centers`, `medical_center_payout_accounts`,
--      `medical_center_users` y columna `merchants.medical_center_id`.
--   2. RLS, privilegios mínimos y helpers de autorización de centros.
--   3. Integración con el registro y gestión de órdenes (`helios_staff_role_in`,
--      `helios_assert_merchant_operating`, `create_patient_charge`,
--      `helios_charge_for_staff`, `staff_resend_confirmation`,
--      `staff_resend_receipt`).
--   4. Herencia de cuenta de pago (`helios_effective_payout_account`,
--      `admin_merchant_payout_account`, `admin_set_merchant_payout_account`,
--      `admin_merchant_contract_data`) y del directorio público
--      (`helios_directorio_fichas`, `helios_directorio`,
--      `helios_directorio_medico`, `helios_directorio_consultas`,
--      `admin_directorio`, `admin_directorio_guardar`,
--      `helios_directorio_contacto`, `bot_directorio_interesado`).
--   5. Afiliación y asignación de médicos a centros (`helios_datos_de_alta`,
--      `helios_crear_clinica`, `admin_set_merchant_medical_center`, vista
--      `merchant_directory`, `admin_merchant_detail`).
--   6. RPCs de administración de centros médicos, gestión de personal del
--      centro y contexto de sesión (`helios_my_center_context`).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tablas nuevas y alteraciones en `public.merchants`
-- ---------------------------------------------------------------------------

create table if not exists public.medical_centers (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (char_length(btrim(name)) between 2 and 120),
  legal_name     text,
  tax_id         text unique,
  status         public.merchant_status not null default 'active',
  is_test        boolean not null default false,
  phone          text not null check (btrim(phone) <> ''),
  email          text check (email is null or (email = lower(btrim(email)) and public.helios_valid_email(email))),
  address        text not null check (char_length(btrim(address)) between 5 and 300),
  city           text,
  logo_url       text,
  social_network text check (social_network is null or social_network = any (public.helios_redes_sociales())),
  social_user    text check (social_user is null or (length(social_user) >= 1 and length(social_user) <= 150)),
  created_by     uuid references auth.users(id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

comment on table  public.medical_centers is 'Centros médicos que agrupan múltiples especialistas en Helios con cuenta de pago, contacto en directorio y panel administrativo compartidos.';
comment on column public.medical_centers.phone is 'Teléfono/WhatsApp de contacto del centro médico (E.164 VE), heredado en el directorio público por sus especialistas.';
comment on column public.medical_centers.is_test is 'Marca de prueba del centro médico: oculta a sus especialistas del directorio público y lo separa en reportes.';

create index if not exists medical_centers_status_idx
  on public.medical_centers (status)
  where status = 'active';

drop trigger if exists medical_centers_touch_updated_at on public.medical_centers;
create trigger medical_centers_touch_updated_at
  before update on public.medical_centers
  for each row execute function public.touch_updated_at();

drop trigger if exists medical_centers_red_social_limpia on public.medical_centers;
create trigger medical_centers_red_social_limpia
  before insert or update of social_user on public.medical_centers
  for each row execute function public.helios_red_social_limpia();

create table if not exists public.medical_center_payout_accounts (
  medical_center_id uuid primary key references public.medical_centers(id) on delete cascade,
  bank              text,
  account_holder    text not null check (btrim(account_holder) <> ''),
  holder_document   text not null check (btrim(holder_document) <> ''),
  account_number    text check (account_number is null or account_number ~ '^[0-9]{20}$'),
  pago_movil_phone  text,
  pago_movil_bank   text,
  updated_by        uuid references auth.users(id),
  updated_at        timestamptz not null default now(),
  constraint medical_center_payout_accounts_algun_destino
    check (account_number is not null or pago_movil_phone is not null)
);

comment on table public.medical_center_payout_accounts is 'Cuenta bancaria o Pago Móvil compartida donde Helios liquida las consultas de todos los especialistas del centro médico.';

drop trigger if exists medical_center_payout_accounts_touch_updated_at on public.medical_center_payout_accounts;
create trigger medical_center_payout_accounts_touch_updated_at
  before update on public.medical_center_payout_accounts
  for each row execute function public.touch_updated_at();

create table if not exists public.medical_center_users (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users(id) on delete cascade,
  medical_center_id uuid not null references public.medical_centers(id) on delete cascade,
  role              public.merchant_role not null default 'gerente' check (role in ('gerente', 'cajero')),
  solo_registra     boolean not null default false,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  unique (user_id, medical_center_id),
  constraint medical_center_users_solo_registra_es_de_secretaria
    check (not solo_registra or role = 'cajero')
);

comment on table  public.medical_center_users is 'Personal administrativo (gerente) y secretarias (cajero) con acceso al panel consolidado del centro médico.';
comment on column public.medical_center_users.solo_registra is 'Si es true (solo aplica a rol cajero), la secretaria únicamente registra órdenes y consulta sus comisiones.';

create index if not exists medical_center_users_user_active_idx
  on public.medical_center_users (user_id)
  where is_active;

create index if not exists medical_center_users_center_active_idx
  on public.medical_center_users (medical_center_id)
  where is_active;

create index if not exists medical_center_users_center_idx
  on public.medical_center_users (medical_center_id);

alter table public.merchants
  add column if not exists medical_center_id uuid references public.medical_centers(id);

comment on column public.merchants.medical_center_id is 'Centro médico al que pertenece el especialista (null si opera de forma independiente).';

create index if not exists merchants_medical_center_id_idx
  on public.merchants (medical_center_id)
  where medical_center_id is not null;

-- Privilegios mínimos sobre las tablas nuevas: todas las mutaciones pasan por RPC.
revoke all on public.medical_centers from public, anon, authenticated;
grant select on public.medical_centers to authenticated;
grant all on public.medical_centers to service_role;

revoke all on public.medical_center_payout_accounts from public, anon, authenticated;
grant select on public.medical_center_payout_accounts to authenticated;
grant all on public.medical_center_payout_accounts to service_role;

revoke all on public.medical_center_users from public, anon, authenticated;
grant select on public.medical_center_users to authenticated;
grant all on public.medical_center_users to service_role;

-- ---------------------------------------------------------------------------
-- 2. Helpers de autorización y políticas RLS
-- ---------------------------------------------------------------------------

create or replace function public.my_medical_center_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select medical_center_id
  from public.medical_center_users
  where user_id = auth.uid()
    and is_active;
$$;

revoke all on function public.my_medical_center_ids() from public, anon;
grant execute on function public.my_medical_center_ids() to authenticated, service_role;

create or replace function public.my_medical_center_ids_with_role(p_roles public.merchant_role[])
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select medical_center_id
  from public.medical_center_users
  where user_id = auth.uid()
    and is_active
    and role = any (p_roles);
$$;

revoke all on function public.my_medical_center_ids_with_role(public.merchant_role[]) from public, anon;
grant execute on function public.my_medical_center_ids_with_role(public.merchant_role[]) to authenticated, service_role;

create or replace function public.my_medical_center_id_as_gerente()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select medical_center_id
  from public.medical_center_users
  where user_id = auth.uid()
    and is_active
    and role = 'gerente'
  order by created_at
  limit 1;
$$;

revoke all on function public.my_medical_center_id_as_gerente() from public, anon;
grant execute on function public.my_medical_center_id_as_gerente() to authenticated, service_role;

create or replace function public.helios_center_role_in(p_center_id uuid)
returns public.merchant_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select mcu.role
  from public.medical_center_users mcu
  where mcu.user_id = auth.uid()
    and mcu.medical_center_id = p_center_id
    and mcu.is_active
    and mcu.role in ('gerente', 'cajero')
  order by (mcu.role = 'gerente') desc, mcu.created_at
  limit 1;
$$;

revoke all on function public.helios_center_role_in(uuid) from public, anon;
grant execute on function public.helios_center_role_in(uuid) to authenticated, service_role;

create or replace function public.helios_can_manage_center_staff(p_center_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    coalesce(public.is_platform_admin(), false)
    or coalesce(public.helios_center_role_in(p_center_id) = 'gerente', false);
$$;

revoke all on function public.helios_can_manage_center_staff(uuid) from public, anon;
grant execute on function public.helios_can_manage_center_staff(uuid) to authenticated, service_role;

create or replace function public.helios_assert_center_staff_manager(
  p_center_id uuid,
  p_user_id   uuid default null
)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not coalesce(public.helios_can_manage_center_staff(p_center_id), false) then
    raise exception 'Solo el equipo de Helios o el administrador del centro médico pueden gestionar su personal'
      using errcode = '42501';
  end if;

  if p_user_id is null then
    return;
  end if;

  -- Un administrador de centro nunca puede alterar cuentas del equipo de Helios.
  if not coalesce(public.is_platform_admin(), false)
     and exists (
       select 1 from public.platform_admins
       where user_id = p_user_id and is_active
     ) then
    raise exception 'Esa cuenta es del equipo de Helios: solo ellos pueden cambiarla'
      using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.helios_assert_center_staff_manager(uuid, uuid) from public, anon;
grant execute on function public.helios_assert_center_staff_manager(uuid, uuid) to authenticated, service_role;

-- RLS en las tres tablas nuevas y política adicional en `public.merchants`.
alter table public.medical_centers enable row level security;
alter table public.medical_center_payout_accounts enable row level security;
alter table public.medical_center_users enable row level security;

drop policy if exists medical_centers_read_admin on public.medical_centers;
create policy medical_centers_read_admin
  on public.medical_centers
  for select
  to authenticated
  using ((select public.helios_puede_ver_clinicas()));

drop policy if exists medical_centers_read_staff on public.medical_centers;
create policy medical_centers_read_staff
  on public.medical_centers
  for select
  to authenticated
  using (id in (select public.my_medical_center_ids()));

drop policy if exists medical_centers_read_affiliated_doctor on public.medical_centers;
create policy medical_centers_read_affiliated_doctor
  on public.medical_centers
  for select
  to authenticated
  using (
    id in (
      select m.medical_center_id
      from public.merchants m
      where m.id in (select public.my_merchant_ids())
        and m.medical_center_id is not null
    )
  );

drop policy if exists medical_center_payout_accounts_read_admin on public.medical_center_payout_accounts;
create policy medical_center_payout_accounts_read_admin
  on public.medical_center_payout_accounts
  for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists medical_center_payout_accounts_read_gerente on public.medical_center_payout_accounts;
create policy medical_center_payout_accounts_read_gerente
  on public.medical_center_payout_accounts
  for select
  to authenticated
  using (
    medical_center_id in (
      select public.my_medical_center_ids_with_role(array['gerente'::public.merchant_role])
    )
  );

drop policy if exists medical_center_users_read_admin on public.medical_center_users;
create policy medical_center_users_read_admin
  on public.medical_center_users
  for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists medical_center_users_read_own on public.medical_center_users;
create policy medical_center_users_read_own
  on public.medical_center_users
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists merchants_read_center_staff on public.merchants;
create policy merchants_read_center_staff
  on public.merchants
  for select
  to authenticated
  using (medical_center_id in (select public.my_medical_center_ids()));

-- ---------------------------------------------------------------------------
-- 3. Integración con el registro y gestión de órdenes (Decisión A2)
-- ---------------------------------------------------------------------------

create or replace function public.helios_staff_role_in(p_merchant_id uuid)
returns public.merchant_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (
      select mu.role
      from public.merchant_users mu
      where mu.user_id = auth.uid()
        and mu.merchant_id = p_merchant_id
        and mu.is_active
        and mu.role in ('gerente', 'cajero')
      order by (mu.role = 'gerente') desc, mu.created_at
      limit 1
    ),
    (
      select mcu.role
      from public.medical_center_users mcu
      join public.merchants m on m.medical_center_id = mcu.medical_center_id
      where m.id = p_merchant_id
        and mcu.user_id = auth.uid()
        and mcu.is_active
        and mcu.role in ('gerente', 'cajero')
      order by (mcu.role = 'gerente') desc, mcu.created_at
      limit 1
    )
  );
$$;

revoke all on function public.helios_staff_role_in(uuid) from public, anon, authenticated;
grant execute on function public.helios_staff_role_in(uuid) to service_role;

create or replace function public.helios_assert_merchant_operating(p_merchant_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_status        public.merchant_status;
  v_center_status public.merchant_status;
  v_stop          jsonb;
begin
  select m.status, mc.status
    into v_status, v_center_status
  from public.merchants m
  left join public.medical_centers mc on mc.id = m.medical_center_id
  where m.id = p_merchant_id;

  if not found then
    raise exception 'Clínica no encontrada' using errcode = 'P0002';
  end if;

  -- Sin paciente, `helios_spend_block` solo puede devolver el mantenimiento.
  v_stop := public.helios_spend_block(null::uuid);
  if coalesce((v_stop->>'blocks_balance')::boolean, false) then
    raise exception '%', v_stop->>'message' using errcode = '55000';
  end if;

  if v_status = 'paused' then
    raise exception 'La clínica está pausada' using errcode = '55000';
  elsif v_status <> 'active' then
    raise exception 'La clínica ya no opera con Helios' using errcode = '55000';
  end if;

  if v_center_status = 'paused' then
    raise exception 'El centro médico está pausado' using errcode = '55000';
  elsif v_center_status is not null and v_center_status <> 'active' then
    raise exception 'El centro médico ya no opera con Helios' using errcode = '55000';
  end if;
end;
$$;

revoke all on function public.helios_assert_merchant_operating(uuid) from public, anon, authenticated;
grant execute on function public.helios_assert_merchant_operating(uuid) to service_role;

create or replace function public.create_patient_charge(
  p_merchant_id      uuid,
  p_branch_id        uuid,
  p_patient          jsonb,
  p_amount           numeric,
  p_concept          text,
  p_beneficiary_name text,
  p_idempotency_key  text,
  p_currency         text default 'USD'::text
)
returns jsonb
language plpgsql
security definer
set search_path = public, ledger, audit, pg_temp
as $$
declare
  v_staff         uuid := auth.uid();
  v_key           text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_confirm       boolean := public.helios_patient_confirmation_required();
  v_canal         text := coalesce(nullif(current_setting('helios.canal', true), ''), 'panel');
  v_cur           text;
  v_fx            numeric;
  v_base_usd      numeric(18,4);
  v_existing      public.charges%rowtype;
  v_role          public.merchant_role;
  v_direct_cajero boolean;
  v_branch        uuid;
  v_concept       text;
  v_benef         text;
  v_doc           text;
  v_in            jsonb;
  v_profile       public.profiles%rowtype;
  v_new           boolean := false;
  v_changes       jsonb := '{}'::jsonb;
  v_field         text;
  v_actual        text;
  v_limit         numeric(18,4);
  v_used          numeric(18,4);
  v_avail         numeric(18,4);
  v_min           numeric := public.helios_min_charge_usd();
  v_terms         public.merchant_terms%rowtype;
  v_amt           jsonb;
  v_b             jsonb;
  v_bc            jsonb;
  v_bdate         date;
  v_charge        public.charges%rowtype;
  v_commission    numeric(18,4);
  v_over_msg      text;
begin
  if v_staff is null then
    raise exception 'No autenticado' using errcode = '28000';
  end if;

  if v_key is null or length(v_key) > 200 then
    raise exception 'Falta la clave de idempotencia del formulario' using errcode = '22023';
  end if;

  if v_canal not in ('panel', 'whatsapp') then
    v_canal := 'panel';
  end if;

  -- 1. Idempotencia. El doble clic y la recarga devuelven la misma orden sin
  --    tocar nada. Serializado por clave.
  perform pg_advisory_xact_lock(hashtextextended('create_patient_charge:' || v_key, 0));

  select * into v_existing from public.charges where idempotency_key = v_key;
  if found then
    if v_existing.merchant_id = p_merchant_id and public.helios_staff_role_in(p_merchant_id) is not null then
      return public.helios_charge_for_staff(v_existing.id);
    end if;
    raise exception 'Esa clave de idempotencia ya se usó en otra orden' using errcode = '22023';
  end if;

  -- 2. Autorización. Gerente (de la clínica o del centro) y secretaria del
  --    centro: cualquier sede activa del médico (sin sede, la principal).
  --    Secretaria directa de la clínica: solo la suya.
  v_role := public.helios_staff_role_in(p_merchant_id);
  if v_role is null then
    raise exception 'No tienes permiso para registrar en esta clínica' using errcode = '42501';
  end if;

  perform public.helios_assert_merchant_operating(p_merchant_id);

  -- Con la confirmación del paciente, sin WhatsApp no hay a quién preguntar.
  if v_confirm and not public.helios_whatsapp_api_ready() then
    raise exception 'No podemos escribirle a este paciente por WhatsApp. Escribe a Helios'
      using errcode = '22023';
  end if;

  v_direct_cajero := v_role = 'cajero' and exists (
    select 1 from public.merchant_users mu
    where mu.user_id = v_staff
      and mu.merchant_id = p_merchant_id
      and mu.is_active
      and mu.role = 'cajero'
  );

  if v_role = 'gerente' or not v_direct_cajero then
    v_branch := coalesce(
      p_branch_id,
      (select b.id from public.merchant_branches b
        where b.merchant_id = p_merchant_id and b.is_active
        order by b.is_default desc, b.created_at
        limit 1));
  elsif p_branch_id is not null then
    if not exists (
      select 1 from public.merchant_users mu
      where mu.user_id = v_staff and mu.merchant_id = p_merchant_id and mu.is_active
        and mu.role = 'cajero' and mu.branch_id = p_branch_id
    ) then
      raise exception 'No tienes permiso para registrar en esa sede' using errcode = '42501';
    end if;
    v_branch := p_branch_id;
  else
    if (select count(distinct mu.branch_id) from public.merchant_users mu
         where mu.user_id = v_staff and mu.merchant_id = p_merchant_id and mu.is_active
           and mu.role = 'cajero') > 1 then
      raise exception 'Elige la sede donde se registra el pago en cuotas' using errcode = '22023';
    end if;
    select mu.branch_id into v_branch
    from public.merchant_users mu
    where mu.user_id = v_staff and mu.merchant_id = p_merchant_id and mu.is_active and mu.role = 'cajero'
    limit 1;
  end if;

  if v_branch is null or not exists (
    select 1 from public.merchant_branches b
    where b.id = v_branch and b.merchant_id = p_merchant_id and b.is_active
  ) then
    raise exception 'La sede no es de esta clínica o está inactiva' using errcode = '22023';
  end if;

  -- 3. Moneda, monto, concepto y paciente atendido. El monto se escribe en la
  --    moneda de la orden; el libro, el mínimo y el cupo, en dólares con la
  --    tasa cruzada de hoy.
  v_bdate    := public.helios_business_date(now());
  v_cur      := public.helios_charge_currency(p_currency);
  v_fx       := public.helios_usd_per_unit(v_cur, v_bdate);
  perform public.helios_assert_charge_amount_in(p_amount, v_cur, v_fx);
  v_base_usd := round(p_amount * v_fx, 2);

  v_concept := nullif(regexp_replace(btrim(coalesce(p_concept, '')), '\s+', ' ', 'g'), '');
  if length(v_concept) > 80 then
    raise exception 'El concepto admite como mucho 80 caracteres' using errcode = '22023';
  end if;
  v_concept := coalesce(v_concept, 'Consulta');

  v_benef := nullif(regexp_replace(btrim(coalesce(p_beneficiary_name, '')), '\s+', ' ', 'g'), '');
  if length(v_benef) > 120 then
    raise exception 'El nombre del paciente atendido admite como mucho 120 caracteres' using errcode = '22023';
  end if;

  -- 4. El paciente, por cédula.
  if p_patient is null or jsonb_typeof(p_patient) <> 'object' then
    raise exception 'Faltan los datos del paciente' using errcode = '22023';
  end if;

  v_doc := public.helios_document_key(p_patient->>'document');
  perform public.helios_assert_document_looked_up(p_merchant_id, v_doc);

  select * into v_profile from public.profiles where document_key = v_doc for update;

  if not found then
    -- Nuevo: se validan todos los datos y nace activo, nivel 1. Con la
    -- confirmación, se crea ya aquí: hace falta su teléfono para preguntarle.
    v_in := public.helios_patient_input(p_patient, true);

    insert into public.profiles (
      document_number, first_name, last_name, full_name, birth_date, sex,
      phone_e164, email, state, city, address,
      address_sector, address_street, address_building, address_floor_apt, address_reference,
      occupation, reference_name, reference_phone, reference_relationship,
      registered_by, registered_merchant_id
    ) values (
      v_doc, v_in->>'first_name', v_in->>'last_name',
      (v_in->>'first_name') || ' ' || (v_in->>'last_name'),
      (v_in->>'birth_date')::date, v_in->>'sex',
      v_in->>'phone', v_in->>'email', v_in->>'state', v_in->>'city', v_in->>'address',
      v_in->>'address_sector', v_in->>'address_street', v_in->>'address_building',
      v_in->>'address_floor_apt', v_in->>'address_reference',
      v_in->>'occupation', v_in->>'reference_name', v_in->>'reference_phone',
      v_in->>'reference_relationship', v_staff, p_merchant_id
    )
    on conflict (document_key) do nothing
    returning * into v_profile;

    if v_profile.id is null then
      -- Otra sede lo registró entre la búsqueda y el INSERT: es un conocido.
      select * into v_profile from public.profiles where document_key = v_doc for update;
    else
      v_new := true;
    end if;
  end if;

  if not v_new then
    -- Conocido: con la fila bloqueada. Mora, lista negra, bloqueo, expulsión:
    -- el mismo texto neutro que la elegibilidad.
    if v_profile.status <> 'active'
       or v_profile.is_blacklisted
       or public.helios_spend_blocked(v_profile.id)
       or not public.can_take_debt(v_profile.id) then
      raise exception '%', public.helios_not_available_message() using errcode = '22023';
    end if;

    -- Una sola orden esperando respuesta por paciente (sin decir de qué clínica).
    if exists (
      select 1 from public.charges c
      where c.user_id = v_profile.id and c.status = 'pending' and c.expires_at > now()
    ) then
      raise exception 'Este paciente tiene otra solicitud esperando su respuesta. Inténtalo cuando la responda o venza'
        using errcode = '22023';
    end if;

    -- Sus datos NO se sobrescriben: lo que venga distinto queda como
    -- propuesta para Helios.
    v_in := public.helios_patient_input(p_patient, false);
    for v_field in select jsonb_object_keys(v_in) loop
      v_actual := to_jsonb(v_profile) ->> (case when v_field = 'phone' then 'phone_e164' else v_field end);
      if v_actual is distinct from v_in->>v_field then
        v_changes := v_changes || jsonb_build_object(v_field,
          jsonb_build_object('antes', v_actual, 'propuesto', v_in->>v_field));
      end if;
    end loop;

    if v_changes <> '{}'::jsonb then
      insert into public.profile_change_requests (profile_id, merchant_id, requested_by, field_changes)
      values (v_profile.id, p_merchant_id, v_staff, v_changes);
    end if;
  end if;

  -- 5. El cupo, en dólares, con la fila bloqueada: la defensa contra el doble
  --    gasto. Cuenta lo reservado por órdenes pendientes. Lo disponible se
  --    dice en la moneda de la orden.
  select l.monthly_limit_usd into v_limit from public.levels l where l.level = v_profile.level;
  v_used  := public.helios_credit_used_usd(v_profile.id);
  v_avail := greatest(coalesce(v_limit, 0) - v_used, 0);

  if not v_new and v_avail < v_min then
    -- Cupo agotado es también «no disponible», sin decir por qué.
    raise exception '%', public.helios_not_available_message() using errcode = '22023';
  end if;

  v_over_msg := format('El monto supera lo disponible (%s).',
                       public.helios_money_cur_text(trunc(v_avail / v_fx, 2), v_cur));
  if v_base_usd > v_avail then
    raise exception '%', v_over_msg using errcode = '22023';
  end if;

  -- 6. Condiciones, desglose (en las dos monedas) y comisión.
  select * into v_terms from public.helios_terms_at(p_merchant_id, v_bdate);
  if v_terms.id is null then
    raise exception 'La clínica no tiene condiciones de liquidación: pídele a Helios que las configure'
      using errcode = '22023';
  end if;

  v_amt := public.helios_charge_amounts(p_amount, v_cur, v_fx, coalesce(v_terms.commission_pct, 0));
  v_b   := v_amt->'usd';
  v_bc  := v_amt->'cur';
  v_commission := public.helios_staff_commission_for(p_merchant_id, v_bdate);

  -- 7. La orden: pendiente (espera el «Sí») o, con el interruptor en 0,
  --    directamente confirmada.
  insert into public.charges (
    merchant_id, branch_id, requested_by, idempotency_key, user_id, status,
    business_date, confirmed_at, expires_at, channel,
    amount_usd, base_usd, vat_pct, vat_usd,
    consumer_fee_pct, consumer_fee_usd, consumer_fee_vat_usd,
    merchant_fee_pct, merchant_fee_usd, merchant_fee_vat_usd, merchant_net_usd,
    currency, fx_usd_per_unit,
    amount_cur, base_cur, consumer_fee_cur, consumer_fee_vat_cur, merchant_net_cur,
    concept, beneficiary_name, terms_version_id,
    staff_commission_usd, commission_staff_id
  ) values (
    p_merchant_id, v_branch, v_staff, v_key, v_profile.id,
    case when v_confirm then 'pending' else 'confirmed' end::public.charge_status,
    v_bdate,
    case when v_confirm then null else now() end,
    case when v_confirm then now() + make_interval(mins => public.helios_patient_confirmation_minutes())
         else now() end,
    v_canal,
    (v_b->>'consumer_total_usd')::numeric, (v_b->>'base_usd')::numeric,
    (v_b->>'vat_pct')::numeric, (v_b->>'vat_usd')::numeric,
    (v_b->>'consumer_fee_pct')::numeric, (v_b->>'consumer_fee_usd')::numeric,
    (v_b->>'consumer_fee_vat_usd')::numeric,
    (v_b->>'merchant_fee_pct')::numeric, (v_b->>'merchant_fee_usd')::numeric,
    (v_b->>'merchant_fee_vat_usd')::numeric, (v_b->>'merchant_net_usd')::numeric,
    v_cur, (v_amt->>'fx_usd_per_unit')::numeric,
    (v_bc->>'consumer_total_usd')::numeric, (v_bc->>'base_usd')::numeric,
    (v_bc->>'consumer_fee_usd')::numeric, (v_bc->>'consumer_fee_vat_usd')::numeric,
    (v_bc->>'merchant_net_usd')::numeric,
    v_concept, v_benef,
    (select t.id from public.terms_versions t where t.is_current order by t.published_at desc limit 1),
    nullif(v_commission, 0), case when v_commission > 0 then v_staff end
  )
  returning * into v_charge;

  -- Una sola línea libre (D-H4: sin catálogo).
  insert into public.charge_items (charge_id, product_id, name, unit_price_usd, quantity, position)
  values (v_charge.id, null, v_concept, v_charge.base_usd, 1, 0);

  if v_confirm then
    -- 8. La pregunta al paciente, por WhatsApp.
    perform public.helios_enqueue_confirmation(v_charge.id);
  else
    -- 8-12. Asiento, adelanto, cuotas, comisión, comprobante y bienvenida.
    perform public.helios_finalize_charge(v_charge.id, 'whatsapp_manual', v_over_msg);
  end if;

  -- 13. Bitácora.
  perform audit.log(v_staff, 'charge.created', v_charge.id, jsonb_build_object(
    'merchant_id', p_merchant_id,
    'branch_id', v_branch,
    'user_id', v_profile.id,
    'new_patient', v_new,
    'currency', v_cur,
    'fx_usd_per_unit', v_charge.fx_usd_per_unit,
    'base_cur', v_charge.base_cur,
    'base_usd', v_charge.base_usd,
    'amount_usd', v_charge.amount_usd,
    'concept', v_concept,
    'beneficiary_name', v_benef,
    'staff_commission_usd', v_charge.staff_commission_usd,
    'change_request', v_changes <> '{}'::jsonb,
    'business_date', v_bdate,
    'status', case when v_confirm then 'pending' else 'confirmed' end,
    'expires_at', case when v_confirm then v_charge.expires_at end,
    'canal', v_canal
  ));

  return public.helios_charge_for_staff(v_charge.id);
end;
$$;

revoke all on function public.create_patient_charge(uuid, uuid, jsonb, numeric, text, text, text, text) from public, anon;
grant execute on function public.create_patient_charge(uuid, uuid, jsonb, numeric, text, text, text, text) to authenticated, service_role;

create or replace function public.helios_charge_for_staff(p_charge_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me    uuid := auth.uid();
  v_c     public.charges%rowtype;
  v_p     public.profiles%rowtype;
  v_role  public.merchant_role;
  v_name  text;
  v_open  boolean;
  v_rate  numeric;
begin
  select * into v_c from public.charges where id = p_charge_id;

  -- El mismo error exista o no: probar ids a ciegas no dice cuáles son de otra
  -- clínica. El administrador (de la clínica o del centro) ve todos los de su
  -- ámbito; la secretaria, los que registró.
  if not found or not (
    public.is_platform_admin()
    or exists (
      select 1 from public.merchant_users mu
      where mu.user_id = v_me and mu.merchant_id = v_c.merchant_id and mu.is_active
        and (mu.role = 'gerente' or v_c.requested_by = v_me)
    )
    or exists (
      select 1
      from public.medical_center_users mcu
      join public.merchants m on m.medical_center_id = mcu.medical_center_id
      where m.id = v_c.merchant_id
        and mcu.user_id = v_me
        and mcu.is_active
        and (mcu.role = 'gerente' or v_c.requested_by = v_me)
    )
  ) then
    raise exception 'No existe esa orden' using errcode = 'P0002';
  end if;

  select * into v_p from public.profiles where id = v_c.user_id;

  select mu.role into v_role
  from public.merchant_users mu
  where mu.user_id = v_c.requested_by and mu.merchant_id = v_c.merchant_id
  order by mu.is_active desc, (mu.role = 'gerente') desc, mu.created_at desc
  limit 1;

  if v_role is null then
    select mcu.role into v_role
    from public.medical_center_users mcu
    join public.merchants m on m.medical_center_id = mcu.medical_center_id
    where m.id = v_c.merchant_id
      and mcu.user_id = v_c.requested_by
    order by mcu.is_active desc, (mcu.role = 'gerente') desc, mcu.created_at desc
    limit 1;
  end if;

  v_name := public.helios_staff_name(v_c.requested_by);
  v_open := v_c.status in ('pending', 'declined', 'expired', 'awaiting_down_payment');
  -- Bolívares de hoy por unidad de la moneda de la orden, para las cuotas.
  v_rate := public.helios_fx_rate(v_c.currency);

  return jsonb_build_object(
    'id', v_c.id,
    'order_number', v_c.order_number,
    'status', v_c.status::text,
    'channel', v_c.channel,
    'created_at', v_c.created_at,
    'confirmed_at', v_c.confirmed_at,
    'down_payment_pct', v_c.down_payment_pct,
    'down_payment_due_at', v_c.down_payment_due_at,
    'activated_at', v_c.activated_at,
    'down_payment_expired_at', v_c.down_payment_expired_at,
    'void_reason', v_c.void_reason,
    'expires_at', case when v_c.status in ('pending', 'expired') then v_c.expires_at end,
    'business_date', v_c.business_date,
    'merchant_id', v_c.merchant_id,
    'merchant_name', (select m.name from public.merchants m where m.id = v_c.merchant_id),
    'branch_id', v_c.branch_id,
    'branch_name', (select b.name from public.merchant_branches b where b.id = v_c.branch_id),
    'currency', v_c.currency,
    -- La base: lo que se le paga a la clínica. Nunca un total con la Comisión Helios.
    'merchant_sale_usd', public.helios_merchant_sale_usd(v_c.base_usd, v_c.vat_usd, v_c.amount_usd),
    'merchant_sale_cur', coalesce(v_c.base_cur, public.helios_merchant_sale_usd(v_c.base_usd, v_c.vat_usd, v_c.amount_usd)),
    'concept', v_c.concept,
    'beneficiary_name', v_c.beneficiary_name,
    'patient', jsonb_build_object(
      'nombre', coalesce(nullif(btrim(v_p.full_name), ''),
                         nullif(btrim(concat_ws(' ', v_p.first_name, v_p.last_name)), '')),
      'documento_enmascarado', public.helios_mask_document(v_p.document_number),
      'email_enmascarado', public.helios_mask_email(v_p.email)
    ),
    -- Las cuotas llevan la Comisión Helios dentro: es donde se permite verla.
    'installments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'sequence', (x->>'sequence')::integer,
               'due_date', (x->>'due_date')::date,
               'amount_usd', (x->>'amount_usd')::numeric,
               'amount_cur', (x->>'amount_cur')::numeric,
               'amount_ves', case when v_rate is not null
                                  then round((x->>'amount_cur')::numeric * v_rate, 2) end)
             order by (x->>'sequence')::integer)
      from jsonb_array_elements(public.helios_charge_planned_installments(v_c.id)) x
    ), '[]'::jsonb),
    'breakdown', jsonb_build_object(
      'base_usd', v_c.base_usd,
      'consumer_fee_pct', v_c.consumer_fee_pct,
      'consumer_fee_usd', v_c.consumer_fee_usd,
      'consumer_fee_vat_usd', v_c.consumer_fee_vat_usd,
      'base_cur', v_c.base_cur,
      'consumer_fee_cur', v_c.consumer_fee_cur,
      'consumer_fee_vat_cur', v_c.consumer_fee_vat_cur
    ),
    'tasa_bcv', v_rate,
    'receipt', case
      when v_open then jsonb_build_object(
        'status', 'sin_enviar', 'sent_at', null, 'last_event', null,
        'email_enmascarado', public.helios_mask_email(v_p.email))
      else public.helios_charge_receipt(v_c.id)
    end,
    'confirmation', public.helios_charge_confirmation(v_c.id),
    'decline_reason', v_c.decline_reason,
    'decline_message', case v_c.decline_reason
      when 'paciente' then 'El paciente rechazó el pago en cuotas'
      when 'no_disponible' then public.helios_not_available_message()
    end,
    'registered_by', case
      when v_name is null then null
      when v_role is null then v_name
      else v_name || ' (' || case v_role when 'gerente' then 'Administrador' else 'Secretaria' end || ')'
    end,
    'staff_commission_usd', v_c.staff_commission_usd
  );
end;
$$;

revoke all on function public.helios_charge_for_staff(uuid) from public, anon;
grant execute on function public.helios_charge_for_staff(uuid) to authenticated, service_role;

create or replace function public.staff_resend_confirmation(p_charge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_me     uuid := auth.uid();
  v_c      public.charges%rowtype;
  v_p      public.profiles%rowtype;
  v_first  uuid;
  v_n      integer;
  v_max    integer := public.helios_confirmation_resends_per_day();
  v_limit  numeric(18,4);
  v_avail  numeric(18,4);
  v_min    numeric := public.helios_min_charge_usd();
  v_terms  public.merchant_terms%rowtype;
  v_amt    jsonb;
  v_b      jsonb;
  v_bc     jsonb;
  v_bdate  date;
  v_comm   numeric(18,4);
  v_fx     numeric;
  v_base_c numeric(18,4);
  v_base   numeric(18,4);
  v_msg    uuid;
  v_reopen boolean := false;
begin
  if v_me is null then
    raise exception 'No autenticado' using errcode = '28000';
  end if;

  select * into v_c from public.charges where id = p_charge_id for update;

  -- La misma regla que el detalle: el administrador (clínica o centro), todas
  -- las órdenes de su ámbito; la secretaria, las que registró.
  if not found or not (
    exists (
      select 1 from public.merchant_users mu
      where mu.user_id = v_me and mu.merchant_id = v_c.merchant_id and mu.is_active
        and (mu.role = 'gerente' or (mu.role = 'cajero' and v_c.requested_by = v_me))
    )
    or exists (
      select 1
      from public.medical_center_users mcu
      join public.merchants m on m.medical_center_id = mcu.medical_center_id
      where m.id = v_c.merchant_id
        and mcu.user_id = v_me
        and mcu.is_active
        and (mcu.role = 'gerente' or (mcu.role = 'cajero' and v_c.requested_by = v_me))
    )
  ) then
    raise exception 'No existe esa orden' using errcode = 'P0002';
  end if;

  if v_c.status = 'pending' and v_c.expires_at <= now() then
    update public.charges set status = 'expired' where id = v_c.id returning * into v_c;
  end if;

  if v_c.status not in ('pending', 'expired') then
    raise exception 'Esta orden ya no se puede reenviar' using errcode = '22023';
  end if;

  if not public.helios_whatsapp_api_ready() then
    raise exception 'No podemos escribirle a este paciente por WhatsApp. Escribe a Helios'
      using errcode = '22023';
  end if;

  -- Reenvíos de hoy: las preguntas de hoy menos la primera de todas.
  select o.id into v_first
  from public.outbound_messages o
  where o.charge_id = p_charge_id and o.template_key in ('confirmar_financiamiento', 'confirmar_pago_con_inicial')
  order by o.created_at, o.id limit 1;

  select count(*) into v_n
  from public.outbound_messages o
  where o.charge_id = p_charge_id and o.template_key in ('confirmar_financiamiento', 'confirmar_pago_con_inicial')
    and o.created_at >= public.helios_business_day_start()
    and o.id is distinct from v_first;

  if v_n >= v_max then
    raise exception 'Ya reenviaste esta solicitud % veces hoy. Inténtalo mañana', v_max
      using errcode = '22023';
  end if;

  if v_c.status = 'expired' then
    v_reopen := true;

    perform public.helios_assert_merchant_operating(v_c.merchant_id);

    select * into v_p from public.profiles where id = v_c.user_id for update;
    if v_p.status <> 'active'
       or v_p.is_blacklisted
       or public.helios_spend_blocked(v_p.id)
       or not public.can_take_debt(v_p.id) then
      raise exception '%', public.helios_not_available_message() using errcode = '22023';
    end if;

    if exists (
      select 1 from public.charges c
      where c.user_id = v_p.id and c.id <> v_c.id and c.status = 'pending' and c.expires_at > now()
    ) then
      raise exception 'Este paciente tiene otra solicitud esperando su respuesta. Inténtalo cuando la responda o venza'
        using errcode = '22023';
    end if;

    -- El médico cobró en su moneda y eso no cambia; lo que cambia es la tasa
    -- con la que se pasa a dólares, que es la de hoy.
    v_bdate  := public.helios_business_date(now());
    v_fx     := public.helios_usd_per_unit(v_c.currency, v_bdate);
    v_base_c := coalesce(v_c.base_cur, v_c.base_usd, v_c.amount_usd);
    v_base   := round(v_base_c * v_fx, 2);

    select l.monthly_limit_usd into v_limit from public.levels l where l.level = v_p.level;
    v_avail := greatest(coalesce(v_limit, 0) - public.helios_credit_used_usd(v_p.id), 0);
    if v_avail < v_min then
      raise exception '%', public.helios_not_available_message() using errcode = '22023';
    end if;
    if v_base > v_avail then
      raise exception 'El monto supera lo disponible (%).',
        public.helios_money_cur_text(trunc(v_avail / v_fx, 2), v_c.currency) using errcode = '22023';
    end if;

    select * into v_terms from public.helios_terms_at(v_c.merchant_id, v_bdate);
    if v_terms.id is null then
      raise exception 'La clínica no tiene condiciones de liquidación: pídele a Helios que las configure'
        using errcode = '22023';
    end if;

    v_amt  := public.helios_charge_amounts(v_base_c, v_c.currency, v_fx, coalesce(v_terms.commission_pct, 0));
    v_b    := v_amt->'usd';
    v_bc   := v_amt->'cur';
    v_comm := public.helios_staff_commission_for(v_c.merchant_id, v_bdate);

    update public.charges
       set status = 'pending',
           business_date = v_bdate,
           down_payment_pct = public.helios_down_payment_pct_at(v_bdate),
           expires_at = now() + make_interval(mins => public.helios_patient_confirmation_minutes()),
           amount_usd = (v_b->>'consumer_total_usd')::numeric,
           base_usd = (v_b->>'base_usd')::numeric,
           vat_pct = (v_b->>'vat_pct')::numeric,
           vat_usd = (v_b->>'vat_usd')::numeric,
           consumer_fee_pct = (v_b->>'consumer_fee_pct')::numeric,
           consumer_fee_usd = (v_b->>'consumer_fee_usd')::numeric,
           consumer_fee_vat_usd = (v_b->>'consumer_fee_vat_usd')::numeric,
           merchant_fee_pct = (v_b->>'merchant_fee_pct')::numeric,
           merchant_fee_usd = (v_b->>'merchant_fee_usd')::numeric,
           merchant_fee_vat_usd = (v_b->>'merchant_fee_vat_usd')::numeric,
           merchant_net_usd = (v_b->>'merchant_net_usd')::numeric,
           fx_usd_per_unit = (v_amt->>'fx_usd_per_unit')::numeric,
           amount_cur = (v_bc->>'consumer_total_usd')::numeric,
           base_cur = (v_bc->>'base_usd')::numeric,
           consumer_fee_cur = (v_bc->>'consumer_fee_usd')::numeric,
           consumer_fee_vat_cur = (v_bc->>'consumer_fee_vat_usd')::numeric,
           merchant_net_cur = (v_bc->>'merchant_net_usd')::numeric,
           terms_version_id = (select t.id from public.terms_versions t
                                where t.is_current order by t.published_at desc limit 1),
           staff_commission_usd = nullif(v_comm, 0),
           commission_staff_id = case when v_comm > 0 then v_c.requested_by end
     where id = v_c.id;
  end if;

  v_msg := public.helios_enqueue_confirmation(v_c.id);

  perform audit.log(v_me, 'charge.confirmation_resent', p_charge_id,
    jsonb_build_object('message_id', v_msg, 'merchant_id', v_c.merchant_id, 'reopened', v_reopen));

  return public.helios_charge_for_staff(p_charge_id);
end;
$$;

revoke all on function public.staff_resend_confirmation(uuid) from public, anon;
grant execute on function public.staff_resend_confirmation(uuid) to authenticated, service_role;

create or replace function public.staff_resend_receipt(p_charge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_me    uuid := auth.uid();
  v_c     public.charges%rowtype;
  v_n     integer;
  v_max   integer := public.helios_receipt_resends_per_day();
  v_msg   uuid;
  v_r     jsonb;
begin
  if v_me is null then
    raise exception 'No autenticado' using errcode = '28000';
  end if;

  select * into v_c from public.charges where id = p_charge_id for update;

  -- La misma regla que el detalle: el administrador (clínica o centro), todas
  -- las órdenes de su ámbito; la secretaria, las que registró.
  if not found or not (
    exists (
      select 1 from public.merchant_users mu
      where mu.user_id = v_me and mu.merchant_id = v_c.merchant_id and mu.is_active
        and (mu.role = 'gerente' or (mu.role = 'cajero' and v_c.requested_by = v_me))
    )
    or exists (
      select 1
      from public.medical_center_users mcu
      join public.merchants m on m.medical_center_id = mcu.medical_center_id
      where m.id = v_c.merchant_id
        and mcu.user_id = v_me
        and mcu.is_active
        and (mcu.role = 'gerente' or (mcu.role = 'cajero' and v_c.requested_by = v_me))
    )
  ) then
    raise exception 'No existe esa orden' using errcode = 'P0002';
  end if;

  if v_c.status <> 'confirmed' then
    raise exception 'Esta orden ya no está vigente' using errcode = '22023';
  end if;

  -- Reenvíos de hoy: los comprobantes de hoy menos el original.
  select count(*) into v_n
  from public.outbound_messages o
  where o.charge_id = p_charge_id
    and o.template_key = 'comprobante_financiamiento'
    and o.created_at >= public.helios_business_day_start()
    and o.id <> (select o2.id from public.outbound_messages o2
                 where o2.charge_id = p_charge_id and o2.template_key = 'comprobante_financiamiento'
                 order by o2.created_at, o2.id limit 1);

  if v_n >= v_max then
    raise exception 'Ya reenviaste este comprobante % veces hoy. Inténtalo mañana', v_max
      using errcode = '22023';
  end if;

  v_msg := public.helios_enqueue_charge_receipt(p_charge_id);
  v_r   := public.helios_charge_receipt(p_charge_id);

  perform audit.log(v_me, 'charge.receipt_resent', p_charge_id,
    jsonb_build_object('message_id', v_msg, 'merchant_id', v_c.merchant_id));

  return jsonb_build_object(
    'ok', true,
    'email_enmascarado', v_r->>'email_enmascarado',
    'status', v_r->>'status'
  );
end;
$$;

revoke all on function public.staff_resend_receipt(uuid) from public, anon;
grant execute on function public.staff_resend_receipt(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Herencia de cuenta de pago y del directorio público
-- ---------------------------------------------------------------------------

create or replace function public.helios_effective_payout_account(p_merchant_id uuid)
returns table (
  merchant_id         uuid,
  medical_center_id   uuid,
  medical_center_name text,
  from_center         boolean,
  bank                text,
  account_holder      text,
  holder_document     text,
  account_number      text,
  pago_movil_phone    text,
  pago_movil_bank     text,
  updated_by          uuid,
  updated_at          timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    m.id                                        as merchant_id,
    mc.id                                       as medical_center_id,
    mc.name                                     as medical_center_name,
    (m.medical_center_id is not null)           as from_center,
    case when m.medical_center_id is not null then ca.bank             else ma.bank             end as bank,
    case when m.medical_center_id is not null then ca.account_holder   else ma.account_holder   end as account_holder,
    case when m.medical_center_id is not null then ca.holder_document  else ma.holder_document  end as holder_document,
    case when m.medical_center_id is not null then ca.account_number   else ma.account_number   end as account_number,
    case when m.medical_center_id is not null then ca.pago_movil_phone else ma.pago_movil_phone end as pago_movil_phone,
    case when m.medical_center_id is not null then ca.pago_movil_bank  else ma.pago_movil_bank  end as pago_movil_bank,
    case when m.medical_center_id is not null then ca.updated_by       else ma.updated_by       end as updated_by,
    case when m.medical_center_id is not null then ca.updated_at       else ma.updated_at       end as updated_at
  from public.merchants m
  left join public.medical_centers mc on mc.id = m.medical_center_id
  left join public.medical_center_payout_accounts ca on ca.medical_center_id = m.medical_center_id
  left join public.merchant_payout_accounts ma on ma.merchant_id = m.id
  where m.id = p_merchant_id
    and (
      (m.medical_center_id is not null and ca.medical_center_id is not null)
      or (m.medical_center_id is null and ma.merchant_id is not null)
    );
$$;

revoke all on function public.helios_effective_payout_account(uuid) from public, anon, authenticated;
grant execute on function public.helios_effective_payout_account(uuid) to service_role;

create or replace function public.admin_merchant_payout_account(p_merchant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_row record;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  select * into v_row from public.helios_effective_payout_account(p_merchant_id);
  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'merchant_id',         v_row.merchant_id,
    'bank',                v_row.bank,
    'account_holder',      v_row.account_holder,
    'holder_document',     v_row.holder_document,
    'account_number',      v_row.account_number,
    'pago_movil_phone',    v_row.pago_movil_phone,
    'pago_movil_bank',     v_row.pago_movil_bank,
    'updated_at',          v_row.updated_at,
    'updated_by_name',     (select full_name from public.platform_admins where user_id = v_row.updated_by),
    'from_center',         v_row.from_center,
    'medical_center_id',   v_row.medical_center_id,
    'medical_center_name', v_row.medical_center_name
  );
end;
$$;

revoke all on function public.admin_merchant_payout_account(uuid) from public, anon;
grant execute on function public.admin_merchant_payout_account(uuid) to authenticated, service_role;

create or replace function public.admin_set_merchant_payout_account(p_merchant_id uuid, p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor     uuid := public.helios_assert_super_admin('cambiar la cuenta de pago de una clínica');
  v_center_id uuid;
  v_antes     jsonb;
  v_holder    text := nullif(btrim(coalesce(p->>'account_holder', '')), '');
  v_doc       text := nullif(btrim(coalesce(p->>'holder_document', '')), '');
  v_account   text := nullif(regexp_replace(coalesce(p->>'account_number', ''), '\D', '', 'g'), '');
  v_phone     text := nullif(btrim(coalesce(p->>'pago_movil_phone', '')), '');
  v_pm        text;
begin
  select medical_center_id into v_center_id from public.merchants where id = p_merchant_id;
  if not found then
    raise exception 'Clínica no encontrada' using errcode = 'P0002';
  end if;

  if v_center_id is not null then
    raise exception 'Este médico pertenece a un centro médico: cambia la cuenta de pago desde la ficha del centro.'
      using errcode = '22023';
  end if;

  if v_holder is null or v_doc is null then
    raise exception 'El titular y su RIF o cédula son obligatorios' using errcode = '22023';
  end if;

  -- RIF (J-123456789) o cédula (V12345678).
  if upper(v_doc) ~ '^[JGP]' then
    v_doc := public.normalize_tax_id(v_doc);
  else
    v_doc := public.normalize_document(v_doc);
  end if;

  if v_account is not null and v_account !~ '^[0-9]{20}$' then
    raise exception 'El número de cuenta tiene 20 dígitos' using errcode = '22023';
  end if;

  if v_phone is not null then
    v_pm := public.helios_normalize_ve_mobile(v_phone);
    if v_pm is null then
      raise exception 'Teléfono de Pago Móvil inválido' using errcode = '22023';
    end if;
  end if;

  if v_account is null and v_pm is null then
    raise exception 'Hace falta una cuenta bancaria o un Pago Móvil' using errcode = '22023';
  end if;

  select to_jsonb(a) - 'updated_by' - 'updated_at' into v_antes
  from public.merchant_payout_accounts a where a.merchant_id = p_merchant_id;

  insert into public.merchant_payout_accounts as a (
    merchant_id, bank, account_holder, holder_document, account_number,
    pago_movil_phone, pago_movil_bank, updated_by, updated_at
  ) values (
    p_merchant_id,
    nullif(btrim(coalesce(p->>'bank', '')), ''),
    v_holder, v_doc, v_account, v_pm,
    nullif(btrim(coalesce(p->>'pago_movil_bank', '')), ''),
    v_actor, now()
  )
  on conflict (merchant_id) do update
    set bank             = excluded.bank,
        account_holder   = excluded.account_holder,
        holder_document  = excluded.holder_document,
        account_number   = excluded.account_number,
        pago_movil_phone = excluded.pago_movil_phone,
        pago_movil_bank  = excluded.pago_movil_bank,
        updated_by       = excluded.updated_by,
        updated_at       = excluded.updated_at;

  perform audit.log(v_actor, 'merchant.payout_account_set', p_merchant_id, jsonb_build_object(
    'antes', v_antes,
    'despues', (select to_jsonb(a) - 'updated_by' - 'updated_at'
                from public.merchant_payout_accounts a where a.merchant_id = p_merchant_id)
  ));

  return public.admin_merchant_payout_account(p_merchant_id);
end;
$$;

revoke all on function public.admin_set_merchant_payout_account(uuid, jsonb) from public, anon;
grant execute on function public.admin_set_merchant_payout_account(uuid, jsonb) to authenticated, service_role;

create or replace function public.admin_merchant_contract_data(p_merchant_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_filas jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  if p_merchant_id is not null
     and not exists (select 1 from public.merchants where id = p_merchant_id) then
    raise exception 'Esa clínica no existe' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(fila order by fila->>'name', fila->>'merchant_id'), '[]'::jsonb)
  into v_filas
  from (
    select jsonb_build_object(
      'merchant_id',         m.id,
      -- La clínica
      'name',                m.name,
      'consultorio',         m.consultorio,
      'legal_name',          m.legal_name,
      'tax_id',              m.tax_id,
      'category',            m.category,
      'specialty',           m.specialty,
      'mpps_number',         m.mpps_number,
      'phone',               m.phone,
      'email',               m.email,
      'address',             m.address,
      'city',                m.city,
      'status',              m.status,
      'is_test',             m.is_test,
      'created_at',          m.created_at,
      -- Centro médico al que pertenece (null si es independiente)
      'medical_center_id',   mc.id,
      'medical_center_name', mc.name,
      -- El médico titular
      'owner_name',          m.owner_name,
      'owner_document',      m.owner_document,
      'college_number',      m.college_number,
      -- Su cuenta de pago efectiva (propia o heredada del centro; null si no tiene)
      'bank',                pa.bank,
      'account_holder',      pa.account_holder,
      'holder_document',     pa.holder_document,
      'account_number',      pa.account_number,
      'pago_movil_bank',     pa.pago_movil_bank,
      'pago_movil_phone',    pa.pago_movil_phone,
      -- La solicitud de la portada de la que nació (null si se dio de alta
      -- desde el panel). Si hubiera más de una, la última aprobada.
      'applied_at',          ap.created_at,
      'approved_at',         ap.reviewed_at
    ) as fila
    from public.merchants m
    left join public.medical_centers mc on mc.id = m.medical_center_id
    left join lateral public.helios_effective_payout_account(m.id) pa on true
    left join lateral (
      select a.created_at, a.reviewed_at
      from public.merchant_applications a
      where a.merchant_id = m.id and a.status = 'approved'
      order by a.reviewed_at desc nulls last
      limit 1
    ) ap on true
    where p_merchant_id is null or m.id = p_merchant_id
  ) t;

  return v_filas;
end;
$$;

revoke all on function public.admin_merchant_contract_data(uuid) from public, anon;
grant execute on function public.admin_merchant_contract_data(uuid) to authenticated, service_role;

-- Directorio: se recrean en orden inverso para añadir `medical_center_id` y
-- `medical_center_name` al final del `RETURNS TABLE` sin romper contratos.
drop function if exists public.helios_directorio_consultas();
drop function if exists public.helios_directorio_medico(text);
drop function if exists public.helios_directorio();
drop function if exists public.helios_directorio_fichas();

create function public.helios_directorio_fichas()
returns table (
  merchant_id            uuid,
  clinic_name            text,
  status                 public.merchant_status,
  is_test                boolean,
  is_visible             boolean,
  published_at           timestamptz,
  updated_at             timestamptz,
  base_name              text,
  base_specialty         text,
  base_specialty_key     text,
  base_address           text,
  base_city              text,
  base_whatsapp          text,
  base_social_network    text,
  base_social_user       text,
  name                   text,
  specialty              text,
  specialty_key          text,
  address                text,
  city                   text,
  whatsapp               text,
  social_network         text,
  social_user            text,
  consultation_price_cur numeric,
  consultation_currency  text,
  blocked_reason         text,
  other_specialty_keys   text[],
  other_specialty_names  text[],
  medical_center_id      uuid,
  medical_center_name    text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.id, m.name, m.status, m.is_test,
         coalesce(l.is_visible, false), l.published_at, l.updated_at,
         b.name, b.specialty, b.specialty_key, b.address, b.city, b.whatsapp,
         b.social_network, b.social_user,
         coalesce(l.display_name, b.name),
         coalesce(l.specialty, b.specialty),
         coalesce(l.specialty_key, b.specialty_key),
         coalesce(l.address, b.address),
         coalesce(l.city, b.city),
         coalesce(l.whatsapp, b.whatsapp),
         coalesce(l.social_network, b.social_network),
         coalesce(l.social_user, b.social_user),
         l.consultation_price_cur,
         coalesce(l.consultation_currency, 'USD'),
         case
           when m.status = 'terminated' or mc.status = 'terminated' then 'terminada'
           when m.status = 'paused' or mc.status = 'paused' then 'pausada'
           when m.is_test or coalesce(mc.is_test, false) then 'prueba'
           when coalesce(l.whatsapp, b.whatsapp) is null then 'sin_whatsapp'
         end,
         -- Las otras especialidades, en orden y sin repetir la principal.
         array(select k
                 from unnest(coalesce(l.other_specialty_keys, '{}'::text[])) with ordinality as u(k, n)
                where k is distinct from coalesce(l.specialty_key, b.specialty_key)
                order by n),
         coalesce(l.other_specialty_names, '{}'::text[]),
         mc.id,
         mc.name
    from public.merchants m
    left join public.medical_centers mc on mc.id = m.medical_center_id
    left join public.directory_listings l on l.merchant_id = m.id
    cross join lateral (
      select public.helios_doctor_name(m.id) as name,
             public.helios_directorio_texto(m.specialty) as specialty,
             public.helios_directorio_especialidad_sugerida(m.specialty, m.category) as specialty_key,
             coalesce(nullif(btrim(coalesce(m.address, '')), ''), nullif(btrim(coalesce(mc.address, '')), '')) as address,
             coalesce(nullif(btrim(coalesce(m.city, '')), ''), nullif(btrim(coalesce(mc.city, '')), '')) as city,
             -- Si pertenece a un centro médico, el WhatsApp del directorio hereda el del centro.
             coalesce(public.helios_normalize_ve_phone(mc.phone), m.contact_phone, public.helios_normalize_ve_phone(m.phone)) as whatsapp,
             -- La red y el usuario van juntos: sin usuario, no hay red.
             case when nullif(btrim(coalesce(m.social_user, '')), '') is not null then m.social_network end as social_network,
             case when m.social_network is not null then nullif(btrim(coalesce(m.social_user, '')), '') end as social_user
    ) b;
$$;

revoke all on function public.helios_directorio_fichas() from public, anon, authenticated;
grant execute on function public.helios_directorio_fichas() to service_role;

create function public.helios_directorio()
returns table (
  merchant_id            uuid,
  name                   text,
  specialty              text,
  specialty_key          text,
  address                text,
  city                   text,
  whatsapp               text,
  social_network         text,
  social_user            text,
  lead_code              text,
  slug                   text,
  updated_at             timestamptz,
  consultation_price_cur numeric,
  consultation_currency  text,
  other_specialty_keys   text[],
  other_specialty_names  text[],
  medical_center_id      uuid,
  medical_center_name    text
)
language sql
security definer
set search_path = public, pg_temp
as $$
  select f.merchant_id, f.name, f.specialty, f.specialty_key, f.address, f.city, f.whatsapp,
         f.social_network, f.social_user, l.lead_code, l.slug, l.updated_at,
         f.consultation_price_cur, f.consultation_currency,
         f.other_specialty_keys, f.other_specialty_names,
         f.medical_center_id, f.medical_center_name
    from public.helios_directorio_fichas() f
    join public.directory_listings l on l.merchant_id = f.merchant_id
    left join lateral (
      select count(*) as clics
        from public.directory_contact_clicks c
       where c.merchant_id = f.merchant_id
         and c.origin = 'publico'
         and c.created_at > now() - interval '7 days'
    ) k on true
   where f.is_visible and f.blocked_reason is null
   -- Sorteo ponderado en logaritmos: menos clics, más probable salir arriba.
   order by (1 + coalesce(k.clics, 0)) * ln(greatest(random(), 1e-300)) desc;
$$;

revoke all on function public.helios_directorio() from public;
grant execute on function public.helios_directorio() to anon, authenticated, service_role;

create function public.helios_directorio_medico(p_slug text)
returns table (
  merchant_id            uuid,
  name                   text,
  specialty              text,
  specialty_key          text,
  address                text,
  city                   text,
  whatsapp               text,
  social_network         text,
  social_user            text,
  lead_code              text,
  slug                   text,
  updated_at             timestamptz,
  consultation_price_cur numeric,
  consultation_currency  text,
  other_specialty_keys   text[],
  other_specialty_names  text[],
  medical_center_id      uuid,
  medical_center_name    text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select f.merchant_id, f.name, f.specialty, f.specialty_key, f.address, f.city, f.whatsapp,
         f.social_network, f.social_user, l.lead_code, l.slug, l.updated_at,
         f.consultation_price_cur, f.consultation_currency,
         f.other_specialty_keys, f.other_specialty_names,
         f.medical_center_id, f.medical_center_name
    from public.directory_listings l
    join public.helios_directorio_fichas() f on f.merchant_id = l.merchant_id
   where l.slug = lower(btrim(coalesce(p_slug, '')))
     and f.is_visible and f.blocked_reason is null;
$$;

revoke all on function public.helios_directorio_medico(text) from public;
grant execute on function public.helios_directorio_medico(text) to anon, authenticated, service_role;

create function public.helios_directorio_consultas()
returns table (
  merchant_id            uuid,
  name                   text,
  specialty              text,
  specialty_key          text,
  address                text,
  city                   text,
  whatsapp               text,
  social_network         text,
  social_user            text,
  lead_code              text,
  slug                   text,
  updated_at             timestamptz,
  consultation_price_cur numeric,
  consultation_currency  text,
  consultation_price_usd numeric,
  other_specialty_keys   text[],
  other_specialty_names  text[],
  medical_center_id      uuid,
  medical_center_name    text
)
language sql
security definer
set search_path = public, pg_temp
as $$
  select d.merchant_id, d.name, d.specialty, d.specialty_key, d.address, d.city, d.whatsapp,
         d.social_network, d.social_user, d.lead_code, d.slug, d.updated_at,
         d.consultation_price_cur, d.consultation_currency, x.usd,
         d.other_specialty_keys, d.other_specialty_names,
         d.medical_center_id, d.medical_center_name
    from public.helios_directorio() with ordinality as d(
           merchant_id, name, specialty, specialty_key, address, city, whatsapp,
           social_network, social_user, lead_code, slug, updated_at,
           consultation_price_cur, consultation_currency,
           other_specialty_keys, other_specialty_names,
           medical_center_id, medical_center_name, n)
    cross join lateral (
      select public.helios_directorio_precio_usd(d.consultation_price_cur, d.consultation_currency) as usd
    ) x
   where public.helios_consultas_entra(x.usd)
   order by d.n;
$$;

revoke all on function public.helios_directorio_consultas() from public;
grant execute on function public.helios_directorio_consultas() to anon, authenticated, service_role;

create or replace function public.admin_directorio()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_hoy      date := public.helios_business_date(now());
  v_desde    date := public.helios_business_date(now()) - 29;
  v_desde_ts timestamptz := ((public.helios_business_date(now()) - 29)::timestamp at time zone 'America/Caracas');
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'hoy', v_hoy,
    'desde', v_desde,
    'totales', (
      select jsonb_build_object(
        'clics_total', count(*),
        'clics_7d', count(*) filter (where d.dia > v_hoy - 7),
        'clics_30d', count(*) filter (where d.dia >= v_desde),
        'clics_30d_anteriores', count(*) filter (where d.dia between v_desde - 30 and v_desde - 1),
        'visitantes_30d', count(distinct c.visitor_id) filter (where d.dia >= v_desde),
        'medicos_contactados_30d', count(distinct c.merchant_id) filter (where d.dia >= v_desde)
      )
      from public.directory_contact_clicks c
      cross join lateral (select public.helios_business_date(c.created_at) as dia) d
      where c.origin = 'publico'
    ) || (
      select jsonb_build_object(
        'clics_internos_30d', count(*),
        'ultimo_interno', max(c.created_at)
      )
      from public.directory_contact_clicks c
      where c.origin <> 'publico'
        and c.created_at >= v_desde_ts
    ) || (
      select jsonb_build_object(
        'interesados_total', count(*),
        'interesados_30d', count(*) filter (where l.first_at >= v_desde_ts),
        'convertidos_total', count(cv.charge_id),
        'convertidos_30d', count(cv.charge_id) filter (where l.first_at >= v_desde_ts)
      )
      from public.directory_leads l
      left join lateral public.helios_directorio_conversion(l.merchant_id, l.phone_e164, l.first_at) cv on true
    ),
    'por_dia', (
      select jsonb_agg(jsonb_build_object(
               'dia', s.dia,
               'clics', coalesce(x.clics, 0),
               'visitantes', coalesce(x.visitantes, 0)
             ) order by s.dia)
        from (select generate_series(v_desde, v_hoy, interval '1 day')::date as dia) s
        left join lateral (
          select count(*) as clics, count(distinct c.visitor_id) as visitantes
            from public.directory_contact_clicks c
           where c.origin = 'publico'
             and c.created_at >= (s.dia::timestamp at time zone 'America/Caracas')
             and c.created_at <  ((s.dia + 1)::timestamp at time zone 'America/Caracas')
        ) x on true
    ),
    'medicos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'merchant_id', f.merchant_id,
               'clinic_name', f.clinic_name,
               'medical_center_id', f.medical_center_id,
               'medical_center_name', f.medical_center_name,
               'status', f.status,
               'is_test', f.is_test,
               'is_visible', f.is_visible,
               'blocked_reason', f.blocked_reason,
               'published_at', f.published_at,
               'updated_at', f.updated_at,
               'listing', jsonb_build_object(
                 'name', f.name, 'specialty', f.specialty, 'specialty_key', f.specialty_key,
                 'address', f.address, 'city', f.city, 'whatsapp', f.whatsapp,
                 'social_network', f.social_network, 'social_user', f.social_user,
                 'consultation_price_cur', f.consultation_price_cur,
                 'consultation_currency', f.consultation_currency,
                 'other_specialty_keys', to_jsonb(f.other_specialty_keys),
                 'other_specialty_names', to_jsonb(f.other_specialty_names)),
               'base', jsonb_build_object(
                 'name', f.base_name, 'specialty', f.base_specialty, 'specialty_key', f.base_specialty_key,
                 'address', f.base_address, 'city', f.base_city, 'whatsapp', f.base_whatsapp,
                 'social_network', f.base_social_network, 'social_user', f.base_social_user,
                 'other_specialty_keys', '[]'::jsonb,
                 'other_specialty_names', '[]'::jsonb),
               'clics', jsonb_build_object(
                 'total', coalesce(k.total, 0),
                 'd7', coalesce(k.d7, 0),
                 'd30', coalesce(k.d30, 0),
                 'visitantes_30d', coalesce(k.visitantes_30d, 0),
                 'ultimo', k.ultimo,
                 'por_dia', (
                   select jsonb_agg(coalesce(p.n, 0) order by s.dia)
                     from (select generate_series(v_desde, v_hoy, interval '1 day')::date as dia) s
                     left join (
                       select public.helios_business_date(c.created_at) as dia, count(*) as n
                         from public.directory_contact_clicks c
                        where c.merchant_id = f.merchant_id and c.origin = 'publico'
                          and c.created_at >= v_desde_ts
                        group by 1
                     ) p on p.dia = s.dia
                 )
               ),
               'interesados', jsonb_build_object(
                 'total', coalesce(li.total, 0),
                 'd30', coalesce(li.d30, 0),
                 'convertidos', coalesce(li.convertidos, 0),
                 'ultimo', li.ultimo
               )
             ) order by f.is_visible desc, coalesce(k.d30, 0) desc, f.name)
        from public.helios_directorio_fichas() f
        left join lateral (
          select count(*) as total,
                 count(*) filter (where d.dia > v_hoy - 7) as d7,
                 count(*) filter (where d.dia >= v_desde) as d30,
                 count(distinct c.visitor_id) filter (where d.dia >= v_desde) as visitantes_30d,
                 max(c.created_at) as ultimo
            from public.directory_contact_clicks c
            cross join lateral (select public.helios_business_date(c.created_at) as dia) d
           where c.merchant_id = f.merchant_id and c.origin = 'publico'
        ) k on true
        left join lateral (
          select count(*) as total,
                 count(*) filter (where l.first_at >= v_desde_ts) as d30,
                 count(cv.charge_id) as convertidos,
                 max(l.last_at) as ultimo
            from public.directory_leads l
            left join lateral public.helios_directorio_conversion(l.merchant_id, l.phone_e164, l.first_at) cv on true
           where l.merchant_id = f.merchant_id
        ) li on true
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.admin_directorio() from public, anon;
grant execute on function public.admin_directorio() to authenticated, service_role;

create or replace function public.admin_directorio_guardar(p_merchant_id uuid, p_cambios jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor  uuid := auth.uid();
  v_f      record;
  v_antes  public.directory_listings;
  v_l      public.directory_listings;
  v_valor  text;
  v_clave  text;
  v_motivo text;
  v_otras  text[];
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  select * into v_f from public.helios_directorio_fichas() f where f.merchant_id = p_merchant_id;
  if not found then
    raise exception 'Clínica no encontrada' using errcode = 'P0002';
  end if;

  if p_cambios is null or jsonb_typeof(p_cambios) <> 'object' then
    raise exception 'No hay nada que guardar' using errcode = '22023';
  end if;
  for v_clave in select jsonb_object_keys(p_cambios) loop
    if v_clave not in ('visible', 'name', 'specialty', 'specialty_key', 'address', 'city', 'whatsapp',
                       'social_network', 'social_user', 'consultation_price_cur', 'consultation_currency',
                       'other_specialty_keys') then
      raise exception 'Dato desconocido: %', v_clave using errcode = '22023';
    end if;
  end loop;

  select * into v_antes from public.directory_listings where merchant_id = p_merchant_id;
  if v_antes.merchant_id is null then
    v_l.merchant_id := p_merchant_id;
    v_l.is_visible := false;
  else
    v_l := v_antes;
  end if;

  if p_cambios ? 'name' then
    v_valor := nullif(regexp_replace(btrim(coalesce(p_cambios ->> 'name', '')), '\s+', ' ', 'g'), '');
    if v_valor is not null and char_length(v_valor) not between 3 and 120 then
      raise exception 'El nombre debe tener entre 3 y 120 caracteres' using errcode = '22023';
    end if;
    v_l.display_name := nullif(v_valor, v_f.base_name);
  end if;

  if p_cambios ? 'specialty' then
    v_valor := nullif(regexp_replace(btrim(coalesce(p_cambios ->> 'specialty', '')), '\s+', ' ', 'g'), '');
    if v_valor is not null and char_length(v_valor) not between 2 and 120 then
      raise exception 'La especialidad debe tener entre 2 y 120 caracteres' using errcode = '22023';
    end if;
    v_l.specialty := nullif(v_valor, v_f.base_specialty);
  end if;

  if p_cambios ? 'specialty_key' then
    v_valor := nullif(btrim(coalesce(p_cambios ->> 'specialty_key', '')), '');
    if v_valor is not null and not (v_valor = any (public.helios_directorio_especialidades())) then
      raise exception 'Especialidad desconocida: %', v_valor using errcode = '22023';
    end if;
    v_l.specialty_key := nullif(v_valor, v_f.base_specialty_key);
  end if;

  if p_cambios ? 'other_specialty_keys' then
    if jsonb_typeof(p_cambios -> 'other_specialty_keys') not in ('array', 'null') then
      raise exception 'Las otras especialidades van en una lista' using errcode = '22023';
    end if;
    v_otras := '{}';
    for v_valor in
      select btrim(e.v)
        from jsonb_array_elements_text(coalesce(nullif(p_cambios -> 'other_specialty_keys', 'null'::jsonb), '[]'::jsonb))
             with ordinality as e(v, n)
       order by e.n
    loop
      if not (v_valor = any (public.helios_directorio_especialidades())) or v_valor = 'otra' then
        raise exception 'Especialidad desconocida: %', v_valor using errcode = '22023';
      end if;
      if not (v_valor = any (v_otras))
         and v_valor is distinct from coalesce(v_l.specialty_key, v_f.base_specialty_key) then
        v_otras := v_otras || v_valor;
      end if;
    end loop;
    if cardinality(v_otras) > 3 then
      raise exception 'Como mucho tres especialidades además de la principal' using errcode = '22023';
    end if;
    v_l.other_specialty_keys := v_otras;
  end if;

  if p_cambios ? 'address' then
    v_valor := nullif(regexp_replace(btrim(coalesce(p_cambios ->> 'address', '')), '\s+', ' ', 'g'), '');
    if v_valor is not null and char_length(v_valor) not between 3 and 300 then
      raise exception 'La dirección debe tener entre 3 y 300 caracteres' using errcode = '22023';
    end if;
    v_l.address := nullif(v_valor, v_f.base_address);
  end if;

  if p_cambios ? 'city' then
    v_valor := nullif(regexp_replace(btrim(coalesce(p_cambios ->> 'city', '')), '\s+', ' ', 'g'), '');
    if v_valor is not null and char_length(v_valor) not between 2 and 80 then
      raise exception 'La ciudad debe tener entre 2 y 80 caracteres' using errcode = '22023';
    end if;
    v_l.city := nullif(v_valor, v_f.base_city);
  end if;

  if p_cambios ? 'whatsapp' then
    v_valor := nullif(btrim(coalesce(p_cambios ->> 'whatsapp', '')), '');
    if v_valor is not null then
      v_valor := public.helios_normalize_ve_phone(v_valor);
      if v_valor is null then
        raise exception 'El WhatsApp debe ser un número venezolano, como 0414-1234567' using errcode = '22023';
      end if;
    end if;
    v_l.whatsapp := nullif(v_valor, v_f.base_whatsapp);
  end if;

  if p_cambios ? 'social_network' then
    v_valor := nullif(lower(btrim(coalesce(p_cambios ->> 'social_network', ''))), '');
    if v_valor is not null and not (v_valor = any (public.helios_redes_sociales())) then
      raise exception 'Red social desconocida: %', v_valor using errcode = '22023';
    end if;
    v_l.social_network := nullif(v_valor, v_f.base_social_network);
  end if;

  if p_cambios ? 'social_user' then
    v_valor := nullif(regexp_replace(btrim(coalesce(p_cambios ->> 'social_user', '')), '\s+', ' ', 'g'), '');
    if v_valor is not null and char_length(v_valor) > 150 then
      raise exception 'El usuario de la red social no puede pasar de 150 caracteres' using errcode = '22023';
    end if;
    v_l.social_user := nullif(v_valor, v_f.base_social_user);
  end if;

  if p_cambios ? 'consultation_price_cur' then
    v_valor := nullif(btrim(coalesce(p_cambios ->> 'consultation_price_cur', '')), '');
    if v_valor is not null and v_valor !~ '^[0-9]{1,5}(\.[0-9]{1,2})?$' then
      raise exception 'El precio de la consulta debe ser un monto entre 1 y 10.000' using errcode = '22023';
    end if;
    if v_valor is not null and v_valor::numeric not between 1 and 10000 then
      raise exception 'El precio de la consulta debe ser un monto entre 1 y 10.000' using errcode = '22023';
    end if;
    v_l.consultation_price_cur := v_valor::numeric(18,4);
  end if;

  if p_cambios ? 'consultation_currency' then
    v_valor := upper(btrim(coalesce(p_cambios ->> 'consultation_currency', '')));
    if v_valor not in ('USD', 'EUR') then
      raise exception 'La moneda del precio debe ser dólares o euros' using errcode = '22023';
    end if;
    v_l.consultation_currency := v_valor;
  end if;

  if v_l.consultation_price_cur is null or v_l.consultation_currency is null then
    v_l.consultation_currency := 'USD';
  end if;

  if coalesce(v_l.social_user, v_f.base_social_user) is not null
     and coalesce(v_l.social_network, v_f.base_social_network) is null then
    raise exception 'Elige qué red social es' using errcode = '22023';
  end if;

  if p_cambios ? 'visible' then
    if jsonb_typeof(p_cambios -> 'visible') <> 'boolean' then
      raise exception 'visible debe ser verdadero o falso' using errcode = '22023';
    end if;
    v_l.is_visible := (p_cambios ->> 'visible')::boolean;
  end if;

  -- Impide publicar si el médico o su centro médico están bloqueados.
  if v_l.is_visible then
    v_motivo := case
      when v_f.status = 'terminated' then 'la clínica está terminada'
      when v_f.status = 'paused' then 'la clínica está pausada'
      when v_f.is_test then 'es una clínica de prueba'
      when v_f.blocked_reason = 'terminada' then 'el centro médico está terminado'
      when v_f.blocked_reason = 'pausada' then 'el centro médico está pausado'
      when v_f.blocked_reason = 'prueba' then 'es un centro médico de prueba'
      when coalesce(v_l.whatsapp, v_f.base_whatsapp) is null then 'no tiene WhatsApp'
    end;
    if v_motivo is not null then
      raise exception 'No se puede publicar: %', v_motivo using errcode = '22023';
    end if;
    if not coalesce(v_antes.is_visible, false) then
      v_l.published_at := now();
    end if;
  end if;

  v_l.updated_by := v_actor;
  v_l.updated_at := now();

  insert into public.directory_listings as d
    (merchant_id, is_visible, display_name, specialty, specialty_key, address, city, whatsapp,
     social_network, social_user, consultation_price_cur, consultation_currency, other_specialty_keys, published_at, updated_by, updated_at)
  values
    (p_merchant_id, v_l.is_visible, v_l.display_name, v_l.specialty, v_l.specialty_key, v_l.address,
     v_l.city, v_l.whatsapp, v_l.social_network, v_l.social_user, v_l.consultation_price_cur, v_l.consultation_currency,
     coalesce(v_l.other_specialty_keys, '{}'), v_l.published_at, v_l.updated_by,
     v_l.updated_at)
  on conflict (merchant_id) do update set
    is_visible = excluded.is_visible,
    display_name = excluded.display_name,
    specialty = excluded.specialty,
    specialty_key = excluded.specialty_key,
    address = excluded.address,
    city = excluded.city,
    whatsapp = excluded.whatsapp,
    social_network = excluded.social_network,
    social_user = excluded.social_user,
    consultation_price_cur = excluded.consultation_price_cur,
    consultation_currency = excluded.consultation_currency,
    other_specialty_keys = excluded.other_specialty_keys,
    published_at = excluded.published_at,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at;

  perform audit.log(v_actor, 'directory.listing.update', p_merchant_id, jsonb_build_object(
    'merchant_name', v_f.clinic_name,
    'cambios', p_cambios,
    'antes', case when v_antes.merchant_id is null then null else to_jsonb(v_antes) - 'merchant_id' - 'updated_by' end,
    'despues', to_jsonb(v_l) - 'merchant_id' - 'updated_by'
  ));
end;
$$;

revoke all on function public.admin_directorio_guardar(uuid, jsonb) from public, anon;
grant execute on function public.admin_directorio_guardar(uuid, jsonb) to authenticated, service_role;

create or replace function public.helios_directorio_contacto(
  p_merchant_id uuid,
  p_visitante   text default null,
  p_origen      jsonb default null,
  p_variante    text default 'a'
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_visitante text := case when p_visitante ~ '^[A-Za-z0-9-]{8,64}$' then p_visitante end;
  v_variante  text := case when lower(btrim(coalesce(p_variante, ''))) = 'b' then 'b' else 'a' end;
  v_uid       uuid := auth.uid();
  v_origen    text := 'publico';
  v_o         jsonb := case when jsonb_typeof(p_origen) = 'object' then p_origen else '{}'::jsonb end;
  v_fuente    text := lower(v_o ->> 'fuente');
  v_dominio   text := lower(v_o ->> 'dominio');
  v_entrada   text := v_o ->> 'entrada';
  v_pagina    text := v_o ->> 'pagina';
begin
  if not exists (
    select 1 from public.helios_directorio_fichas() f
     where f.merchant_id = p_merchant_id and f.is_visible and f.blocked_reason is null
  ) then
    return false;
  end if;

  if v_visitante is not null then
    if exists (
      select 1 from public.directory_contact_clicks c
       where c.visitor_id = v_visitante and c.merchant_id = p_merchant_id
         and c.created_at > now() - interval '30 seconds'
    ) then
      return false;
    end if;
    if (select count(*) from public.directory_contact_clicks c
         where c.visitor_id = v_visitante and c.created_at > now() - interval '1 day') >= 30 then
      return false;
    end if;
  end if;

  if v_uid is not null then
    if exists (select 1 from public.platform_admins pa where pa.user_id = v_uid) then
      v_origen := 'equipo';
    elsif exists (select 1 from public.merchant_users mu where mu.user_id = v_uid and mu.is_active)
       or exists (select 1 from public.medical_center_users mcu where mcu.user_id = v_uid and mcu.is_active) then
      v_origen := 'clinica';
    end if;
  end if;

  insert into public.directory_contact_clicks (
    merchant_id, visitor_id, origin, variant,
    source, referrer_host, landing_path, page_path, utm_source, utm_medium, utm_campaign
  )
  values (
    p_merchant_id, v_visitante, v_origen, v_variante,
    case when v_fuente ~ '^[a-z0-9.-]{1,40}$' then v_fuente end,
    case when v_dominio ~ '^[a-z0-9.-]{1,100}$' then v_dominio end,
    case when v_entrada ~ '^/' and char_length(v_entrada) <= 200 then v_entrada end,
    case when v_pagina ~ '^/' and char_length(v_pagina) <= 200 then v_pagina end,
    nullif(left(btrim(v_o ->> 'utm_source'), 100), ''),
    nullif(left(btrim(v_o ->> 'utm_medium'), 100), ''),
    nullif(left(btrim(v_o ->> 'utm_campaign'), 100), '')
  );

  return true;
end;
$$;

revoke all on function public.helios_directorio_contacto(uuid, text, jsonb, text) from public;
grant execute on function public.helios_directorio_contacto(uuid, text, jsonb, text) to anon, authenticated, service_role;

create or replace function public.bot_directorio_interesado(
  p_phone      text,
  p_code       text,
  p_message_id text,
  p_variante   text default 'a'::text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tel      text := public.helios_wa_e164(p_phone);
  v_codigo   text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  v_mid      text := nullif(btrim(coalesce(p_message_id, '')), '');
  v_variante text := case when lower(btrim(coalesce(p_variante, ''))) = 'b' then 'b' else 'a' end;
  v_merchant uuid;
  v_f        record;
  v_id       uuid;
  v_mensajes integer;
  v_nuevo    boolean;
  v_guardada text;
begin
  if v_tel is null then
    raise exception 'Teléfono inválido: %', p_phone using errcode = '22023';
  end if;

  select l.merchant_id into v_merchant from public.directory_listings l where l.lead_code = v_codigo;
  if v_merchant is null then
    return jsonb_build_object('ok', false, 'motivo', 'codigo_desconocido');
  end if;

  select * into v_f from public.helios_directorio_fichas() f where f.merchant_id = v_merchant;
  if v_f.merchant_id is null or not v_f.is_visible or v_f.blocked_reason is not null then
    return jsonb_build_object('ok', false, 'motivo', 'no_publicado');
  end if;

  insert into public.directory_leads as d (merchant_id, phone_e164, first_message_id, variant)
  values (v_merchant, v_tel, v_mid, v_variante)
  on conflict (merchant_id, phone_e164) do update set
    messages = d.messages + case when excluded.first_message_id = d.first_message_id then 0 else 1 end,
    last_at = now()
  returning d.id, d.messages, (d.xmax = 0), d.variant into v_id, v_mensajes, v_nuevo, v_guardada;

  return jsonb_build_object(
    'ok', true,
    'nuevo', v_nuevo,
    'lead_id', v_id,
    'messages', v_mensajes,
    'merchant_id', v_merchant,
    'name', v_f.name,
    'specialty', v_f.specialty,
    'address', v_f.address,
    'city', v_f.city,
    'whatsapp', v_f.whatsapp,
    'variante', v_guardada,
    'medical_center_id', v_f.medical_center_id,
    'medical_center_name', v_f.medical_center_name
  );
end;
$$;

revoke all on function public.bot_directorio_interesado(text, text, text, text) from public, anon, authenticated;
grant execute on function public.bot_directorio_interesado(text, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Afiliación y asignación de médicos a centros médicos
-- ---------------------------------------------------------------------------

create or replace function public.helios_datos_de_alta(p jsonb)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_center_raw text := nullif(btrim(coalesce(p->>'medical_center_id', '')), '');
  v_center_id  uuid;
  v_en_centro  boolean := v_center_raw is not null;
  v_nombre     text := nullif(btrim(regexp_replace(coalesce(p->>'owner_name', ''), '\s+', ' ', 'g')), '');
  v_titulo     text := nullif(btrim(coalesce(p->>'doctor_title', '')), '');
  v_doc        text := public.helios_documento(p->>'owner_document', 'VEP');
  v_rif        text;
  v_esp        text := nullif(btrim(coalesce(p->>'specialty', '')), '');
  v_colegio    text := nullif(btrim(coalesce(p->>'college_number', '')), '');
  v_mpps       text := nullif(btrim(coalesce(p->>'mpps_number', '')), '');
  v_clinica    text := nullif(btrim(regexp_replace(coalesce(p->>'clinic_name', ''), '\s+', ' ', 'g')), '');
  v_dir        text := nullif(btrim(coalesce(p->>'address', '')), '');
  v_tel        text;
  v_correo     text := nullif(lower(btrim(coalesce(p->>'email', ''))), '');
  v_red        text := nullif(lower(btrim(coalesce(p->>'social_network', ''))), '');
  v_usuario    text := public.helios_usuario_de_red(p->>'social_user');
  v_titular    text := nullif(btrim(regexp_replace(coalesce(p->>'account_holder', ''), '\s+', ' ', 'g')), '');
  v_tit_doc    text := public.helios_documento(p->>'holder_document', 'VEJGP');
  v_banco      text := nullif(btrim(coalesce(p->>'bank', '')), '');
  v_cuenta     text := nullif(regexp_replace(coalesce(p->>'account_number', ''), '\D', '', 'g'), '');
  v_pm_bank    text := nullif(btrim(coalesce(p->>'pago_movil_bank', '')), '');
  v_pm_raw     text := nullif(btrim(coalesce(p->>'pago_movil_phone', '')), '');
  v_pm_tel     text;
begin
  if v_en_centro then
    begin
      v_center_id := v_center_raw::uuid;
    exception when others then
      raise exception 'El centro médico elegido no es válido.' using errcode = '22023';
    end;
  end if;

  if v_nombre is null or length(v_nombre) < 3 or length(v_nombre) > 120 then
    raise exception 'Escribe tu nombre completo.' using errcode = '22023';
  end if;
  if v_titulo is null then
    raise exception 'Elige cómo te nombran tus pacientes: Dr., Dra., Lcdo., Lcda. u Od.' using errcode = '22023';
  end if;
  if not (v_titulo = any (public.helios_titulos_del_medico())) then
    raise exception 'Elige el título de la lista: Dr., Dra., Lcdo., Lcda. u Od.' using errcode = '22023';
  end if;
  if v_doc is null then
    raise exception 'La cédula o el pasaporte no parecen válidos: elige V, E o P y escribe solo los números.'
      using errcode = '22023';
  end if;

  if nullif(btrim(coalesce(p->>'tax_id', '')), '') is not null then
    v_rif := public.helios_documento(p->>'tax_id', 'JGVEP');
    if v_rif is null or v_rif !~ '^[JGVEP]-?[0-9]{8,9}$' then
      raise exception 'El RIF no parece válido: elige la letra y escribe sus 8 o 9 números.' using errcode = '22023';
    end if;
    v_rif := public.normalize_tax_id(v_rif);
  end if;

  if v_esp is null or length(v_esp) > 80 then
    raise exception 'Escribe tu especialidad.' using errcode = '22023';
  end if;
  if v_colegio is not null and length(v_colegio) > 30 then
    raise exception 'El número del Colegio o la Federación es demasiado largo.' using errcode = '22023';
  end if;
  if v_mpps is not null and length(v_mpps) > 30 then
    raise exception 'La matrícula o el MPPS es demasiado largo.' using errcode = '22023';
  end if;

  -- Consultorio y dirección: opcionales cuando el médico se afilia a un centro
  -- (helios_crear_clinica los completa desde el centro).
  if not v_en_centro then
    if v_clinica is null or length(v_clinica) < 2 or length(v_clinica) > 120 then
      raise exception 'Escribe el nombre del consultorio o centro médico.' using errcode = '22023';
    end if;
    if v_dir is null or length(v_dir) < 5 or length(v_dir) > 300 then
      raise exception 'Escribe la dirección del consultorio.' using errcode = '22023';
    end if;
  else
    if v_clinica is not null and (length(v_clinica) < 2 or length(v_clinica) > 120) then
      raise exception 'El nombre del consultorio debe tener entre 2 y 120 caracteres.' using errcode = '22023';
    end if;
    if v_dir is not null and (length(v_dir) < 5 or length(v_dir) > 300) then
      raise exception 'La dirección del consultorio debe tener entre 5 y 300 caracteres.' using errcode = '22023';
    end if;
  end if;

  -- El teléfono personal del médico sigue siendo obligatorio para el bot de WhatsApp.
  v_tel := public.helios_normalize_ve_phone(p->>'phone');
  if v_tel is null then
    raise exception 'El teléfono no parece venezolano: 0212 5551234 o 0414 1234567.' using errcode = '22023';
  end if;
  if v_correo is null or not public.helios_valid_email(v_correo) then
    raise exception 'El correo no parece un correo.' using errcode = '22023';
  end if;

  -- La red social: opcional, pero la red y el usuario van juntos.
  if v_red is not null and not (v_red = any (public.helios_redes_sociales())) then
    raise exception 'Elige la red social de la lista.' using errcode = '22023';
  end if;
  if v_usuario is not null and v_red is null then
    raise exception 'Elige qué red social es.' using errcode = '22023';
  end if;
  if v_red is not null and v_usuario is null then
    raise exception 'Escribe el usuario o el enlace de la red social.' using errcode = '22023';
  end if;
  if v_usuario is not null and length(v_usuario) > 150 then
    raise exception 'El usuario o el enlace de la red social es demasiado largo.' using errcode = '22023';
  end if;
  if v_usuario is not null and not public.helios_red_social_tiene_enlace(v_red, v_usuario) then
    if v_red = 'otra' then
      raise exception 'Pega el enlace a tu perfil en esa red.' using errcode = '22023';
    end if;
    raise exception 'Revisa la red social: escribe tu usuario, como @draperez, o el enlace a tu perfil.' using errcode = '22023';
  end if;

  -- Los datos de pago solo se exigen a médicos independientes; en un centro se
  -- hereda la cuenta compartida del centro médico.
  if not v_en_centro then
    if v_titular is null or length(v_titular) < 3 or length(v_titular) > 120 then
      raise exception 'Escribe el titular de la cuenta.' using errcode = '22023';
    end if;
    if v_tit_doc is null then
      raise exception 'La cédula o el RIF del titular no parecen válidos: elige la letra y escribe solo los números.'
        using errcode = '22023';
    end if;

    if v_cuenta is not null then
      if v_cuenta !~ '^[0-9]{20}$' then
        raise exception 'El número de cuenta tiene 20 dígitos.' using errcode = '22023';
      end if;
      if v_banco is null or length(v_banco) > 60 then
        raise exception 'Elige el banco de la cuenta.' using errcode = '22023';
      end if;
    else
      v_banco := null;
    end if;

    if v_pm_raw is not null then
      v_pm_tel := public.helios_normalize_ve_mobile(v_pm_raw);
      if v_pm_tel is null then
        raise exception 'El teléfono del Pago Móvil tiene que ser un celular: 0414 1234567.' using errcode = '22023';
      end if;
      if v_pm_bank is null or length(v_pm_bank) > 60 then
        raise exception 'Elige el banco del Pago Móvil.' using errcode = '22023';
      end if;
    else
      v_pm_bank := null;
    end if;

    if v_cuenta is null and v_pm_tel is null then
      raise exception 'Pon los datos de la transferencia.' using errcode = '22023';
    end if;
  else
    v_titular := null;
    v_tit_doc := null;
    v_banco   := null;
    v_cuenta  := null;
    v_pm_bank := null;
    v_pm_tel  := null;
  end if;

  return jsonb_build_object(
    'medical_center_id', v_center_id,
    'owner_name',        v_nombre,
    'doctor_title',      v_titulo,
    'owner_document',    v_doc,
    'tax_id',            v_rif,
    'specialty',         v_esp,
    'college_number',    v_colegio,
    'mpps_number',       v_mpps,
    'clinic_name',       v_clinica,
    'address',           v_dir,
    'phone',             v_tel,
    'email',             v_correo,
    'social_network',    v_red,
    'social_user',       v_usuario,
    'account_holder',    v_titular,
    'holder_document',   v_tit_doc,
    'bank',              v_banco,
    'account_number',    v_cuenta,
    'pago_movil_bank',   v_pm_bank,
    'pago_movil_phone',  v_pm_tel
  );
end;
$$;

revoke all on function public.helios_datos_de_alta(jsonb) from public, anon, authenticated;
grant execute on function public.helios_datos_de_alta(jsonb) to service_role;

create or replace function public.helios_crear_clinica(p jsonb, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  d            jsonb := public.helios_datos_de_alta(p);
  v_id         uuid;
  v_center_id  uuid := nullif(d->>'medical_center_id', '')::uuid;
  v_center     public.medical_centers%rowtype;
  v_clinic     text := d->>'clinic_name';
  v_address    text := d->>'address';
  v_city       text := nullif(btrim(coalesce(p->>'city', '')), '');
  v_logo       text := nullif(btrim(coalesce(p->>'logo_url', '')), '');
  v_cto_raw    text := nullif(btrim(coalesce(p->>'contact_phone', '')), '');
  v_cto        text := public.helios_normalize_ve_phone(nullif(btrim(coalesce(p->>'contact_phone', '')), ''));
  v_precio_raw text := nullif(btrim(coalesce(p->>'consultation_price_cur', '')), '');
  v_moneda     text := upper(coalesce(nullif(btrim(coalesce(p->>'consultation_currency', '')), ''), 'USD'));
  v_precio     numeric(18,4);
begin
  if v_center_id is not null then
    select * into v_center from public.medical_centers where id = v_center_id;
    if not found then
      raise exception 'Centro médico no encontrado' using errcode = 'P0002';
    end if;
    if v_center.status <> 'active' then
      raise exception 'El centro médico no está activo' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.medical_center_payout_accounts
      where medical_center_id = v_center.id
    ) then
      raise exception 'El centro médico no tiene cuenta de pago configurada' using errcode = '22023';
    end if;

    v_clinic  := coalesce(v_clinic, v_center.name);
    v_address := coalesce(v_address, v_center.address);
    v_city    := coalesce(v_city, v_center.city);
    -- En un centro médico, el directorio siempre hereda el teléfono del centro.
    v_cto     := null;
  else
    if v_cto_raw is not null and v_cto is null then
      raise exception 'El teléfono de contacto no parece venezolano: 0212 5551234 o 0414 1234567.' using errcode = '22023';
    end if;
  end if;

  if v_precio_raw is not null then
    if v_precio_raw !~ '^[0-9]{1,5}(\.[0-9]{1,2})?$' then
      raise exception 'El precio de la consulta debe ser un monto entre 1 y 10.000.' using errcode = '22023';
    end if;
    if v_precio_raw::numeric not between 1 and 10000 then
      raise exception 'El precio de la consulta debe ser un monto entre 1 y 10.000.' using errcode = '22023';
    end if;
    if v_moneda not in ('USD', 'EUR') then
      raise exception 'La moneda del precio debe ser dólares o euros.' using errcode = '22023';
    end if;
    v_precio := v_precio_raw::numeric(18,4);
  end if;

  if d->>'tax_id' is not null and exists (select 1 from public.merchants where tax_id = d->>'tax_id') then
    raise exception 'Ya hay una clínica dada de alta con el RIF %', d->>'tax_id' using errcode = '23505';
  end if;

  insert into public.merchants
    (name, tax_id, category, logo_url, specialty, mpps_number, phone, contact_phone, email, address, city,
     owner_name, owner_document, college_number, doctor_title, social_network, social_user, medical_center_id)
  values (
    v_clinic, d->>'tax_id', public.helios_categoria_por_especialidad(d->>'specialty'), v_logo,
    d->>'specialty', d->>'mpps_number', d->>'phone', v_cto, d->>'email', v_address, v_city,
    d->>'owner_name', d->>'owner_document', d->>'college_number', d->>'doctor_title',
    d->>'social_network', d->>'social_user', v_center.id
  )
  returning id into v_id;

  -- Solo médicos independientes guardan cuenta propia; los de un centro
  -- heredan la cuenta del centro vía `helios_effective_payout_account`.
  if v_center.id is null then
    insert into public.merchant_payout_accounts
      (merchant_id, account_holder, holder_document, bank, account_number,
       pago_movil_phone, pago_movil_bank, updated_by)
    values (
      v_id, d->>'account_holder', d->>'holder_document', d->>'bank', d->>'account_number',
      d->>'pago_movil_phone', d->>'pago_movil_bank', p_actor
    );
  end if;

  -- La ficha del directorio nace habilitada (con o sin precio).
  insert into public.directory_listings
    (merchant_id, is_visible, published_at, consultation_price_cur, consultation_currency, updated_by, updated_at)
  values (v_id, true, now(), v_precio, case when v_precio is not null then v_moneda else 'USD' end, p_actor, now());

  perform audit.log(p_actor, 'merchant.created', v_id, jsonb_build_object(
    'name', v_clinic, 'tax_id', d->>'tax_id', 'specialty', d->>'specialty',
    'owner_name', d->>'owner_name', 'owner_document', d->>'owner_document',
    'doctor_title', d->>'doctor_title',
    'mpps_number', d->>'mpps_number', 'college_number', d->>'college_number',
    'social_network', d->>'social_network', 'social_user', d->>'social_user',
    'contact_phone', v_cto,
    'consultation_price_cur', v_precio,
    'consultation_currency', case when v_precio is not null then v_moneda end,
    'directory_visible', true,
    'medical_center_id', v_center.id,
    'medical_center_name', v_center.name));

  if v_center.id is null then
    perform audit.log(p_actor, 'merchant.payout_account_set', v_id, jsonb_build_object(
      'antes', null,
      'despues', (select to_jsonb(a) - 'updated_by' - 'updated_at'
                  from public.merchant_payout_accounts a where a.merchant_id = v_id)));
  end if;

  return v_id;
end;
$$;

revoke all on function public.helios_crear_clinica(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.helios_crear_clinica(jsonb, uuid) to service_role;

create or replace function public.admin_set_merchant_medical_center(
  p_merchant_id       uuid,
  p_medical_center_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor      uuid := public.helios_assert_super_admin('asignar el centro médico de una clínica');
  v_m          public.merchants%rowtype;
  v_center     public.medical_centers%rowtype;
  v_has_own    boolean;
begin
  select * into v_m from public.merchants where id = p_merchant_id for update;
  if not found then
    raise exception 'Clínica no encontrada' using errcode = 'P0002';
  end if;

  if p_medical_center_id is not null then
    select * into v_center from public.medical_centers where id = p_medical_center_id;
    if not found then
      raise exception 'Centro médico no encontrado' using errcode = 'P0002';
    end if;
    if v_center.status <> 'active' then
      raise exception 'El centro médico no está activo' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.medical_center_payout_accounts
      where medical_center_id = v_center.id
    ) then
      raise exception 'El centro médico no tiene cuenta de pago configurada' using errcode = '22023';
    end if;

    update public.merchants
       set medical_center_id = v_center.id,
           consultorio       = coalesce(consultorio, v_center.name),
           contact_phone     = null,
           updated_at        = now()
     where id = p_merchant_id;
  else
    update public.merchants
       set medical_center_id = null,
           updated_at        = now()
     where id = p_merchant_id;
  end if;

  v_has_own := exists (
    select 1 from public.merchant_payout_accounts
    where merchant_id = p_merchant_id
  );

  perform audit.log(v_actor, 'merchant.set_medical_center', p_merchant_id, jsonb_build_object(
    'before_medical_center_id', v_m.medical_center_id,
    'medical_center_id',        v_center.id,
    'medical_center_name',      v_center.name,
    'has_own_payout_account',   v_has_own
  ));

  return jsonb_build_object(
    'ok',                     true,
    'medical_center_id',      v_center.id,
    'medical_center_name',    v_center.name,
    'has_own_payout_account', v_has_own
  );
end;
$$;

revoke all on function public.admin_set_merchant_medical_center(uuid, uuid) from public, anon;
grant execute on function public.admin_set_merchant_medical_center(uuid, uuid) to authenticated, service_role;

-- Vista `merchant_directory`: añade columnas nuevas al final preservando
-- `security_invoker = true` y el orden exacto de las columnas existentes.
create or replace view public.merchant_directory
with (security_invoker = true) as
  select
    m.id,
    m.name,
    m.legal_name,
    m.tax_id,
    m.status,
    m.created_at,
    (select count(*) from public.merchant_users mu
      where mu.merchant_id = m.id and mu.is_active) as staff_count,
    (select count(*) from public.charges c
      where c.merchant_id = m.id and c.status = 'confirmed'::public.charge_status and not c.is_test) as sales_count,
    m.category,
    m.city,
    m.handle,
    m.logo_url,
    m.social_url,
    m.is_test,
    (select count(*) from public.charges c
      where c.merchant_id = m.id and c.status = 'confirmed'::public.charge_status and not c.is_test
        and c.business_date > (public.helios_business_date(now()) - 30)) as sales_30d,
    (select coalesce(sum(coalesce(c.base_usd, c.amount_usd)), 0::numeric) from public.charges c
      where c.merchant_id = m.id and c.status = 'confirmed'::public.charge_status and not c.is_test
        and c.business_date > (public.helios_business_date(now()) - 30)) as financed_30d,
    m.owner_name,
    m.consultorio,
    m.phone,
    m.medical_center_id,
    mc.name  as medical_center_name,
    mc.phone as medical_center_phone,
    m.contact_phone
  from public.merchants m
  left join public.medical_centers mc on mc.id = m.medical_center_id;

create or replace function public.admin_merchant_detail(p_merchant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_merchant public.merchants%rowtype;
  v_center   public.medical_centers%rowtype;
  v_terms    public.merchant_settlement_terms%rowtype;
  v_staff    jsonb;
  v_owed     numeric(18,4);
  -- El capacitador ve el perfil, no el dinero.
  v_dinero   boolean := public.is_platform_admin();
begin
  if not public.helios_puede_ver_clinicas() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select * into v_merchant from public.merchants where id = p_merchant_id;
  if not found then
    raise exception 'Clínica no encontrada' using errcode = 'P0002';
  end if;

  if v_merchant.medical_center_id is not null then
    select * into v_center from public.medical_centers where id = v_merchant.medical_center_id;
  end if;

  select * into v_terms from public.merchant_settlement_terms
  where merchant_id = p_merchant_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'user_id', mu.user_id,
    'name', coalesce(nullif(trim(au.raw_user_meta_data ->> 'full_name'), ''), au.email),
    'email', au.email,
    'phone', au.phone,
    'role', mu.role,
    'branch', b.name
  ) order by mu.created_at), '[]'::jsonb) into v_staff
  from public.merchant_users mu
  join auth.users au on au.id = mu.user_id
  left join public.merchant_branches b on b.id = mu.branch_id
  where mu.merchant_id = p_merchant_id and mu.is_active;

  select coalesce(sum(amount_usd - paid_usd), 0) into v_owed
  from public.settlements
  where merchant_id = p_merchant_id and status in ('pending', 'partial');

  return jsonb_build_object(
    'profile', jsonb_build_object(
      'category', v_merchant.category,
      'city', v_merchant.city,
      'handle', v_merchant.handle,
      'logo_url', v_merchant.logo_url,
      'social_url', v_merchant.social_url,
      'tax_id', v_merchant.tax_id,
      'specialty', v_merchant.specialty,
      'mpps_number', v_merchant.mpps_number,
      'phone', v_merchant.phone,
      'contact_phone', v_merchant.contact_phone,
      'email', v_merchant.email,
      'address', v_merchant.address,
      'consultorio', v_merchant.consultorio,
      'owner_name', v_merchant.owner_name,
      'owner_document', v_merchant.owner_document,
      'college_number', v_merchant.college_number,
      'doctor_title', v_merchant.doctor_title,
      'doctor_name', public.helios_doctor_name(v_merchant.id),
      'medical_center_id', v_merchant.medical_center_id,
      'medical_center_name', v_center.name,
      'medical_center_phone', v_center.phone
    ),
    'terms', case when v_dinero then jsonb_build_object(
      'upfront_pct', v_terms.upfront_pct,
      'per_installment_pct', v_terms.per_installment_pct,
      'commission_pct', v_terms.commission_pct,
      'policy', v_terms.policy,
      'staff_commission_usd', (select t.staff_commission_usd
                                 from public.helios_terms_at(p_merchant_id, public.helios_business_date(now())) t),
      'staff_commission_effective_usd', public.helios_staff_commission_for(p_merchant_id, public.helios_business_date(now()))
    ) end,
    'staff', v_staff,
    'pending_usd', case when v_dinero then v_owed end,
    'payout_account', case when v_dinero then public.admin_merchant_payout_account(p_merchant_id) end
  );
end;
$$;

revoke all on function public.admin_merchant_detail(uuid) from public, anon;
grant execute on function public.admin_merchant_detail(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. RPCs de Admin para Centros Médicos, Personal del Centro y Sesión
-- ---------------------------------------------------------------------------

create or replace function public.admin_medical_centers()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_dinero boolean := public.is_platform_admin();
  v_hoy    date    := public.helios_business_date(now());
  v_rows   jsonb;
begin
  if not public.helios_puede_ver_clinicas() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',                   mc.id,
        'name',                 mc.name,
        'legal_name',           mc.legal_name,
        'tax_id',               mc.tax_id,
        'status',               mc.status::text,
        'is_test',              mc.is_test,
        'phone',                mc.phone,
        'email',                mc.email,
        'address',              mc.address,
        'city',                 mc.city,
        'logo_url',             mc.logo_url,
        'social_network',       mc.social_network,
        'social_user',          mc.social_user,
        'doctors_count',        coalesce(doc.total_count, 0)::int,
        'active_doctors_count', coalesce(doc.active_count, 0)::int,
        'staff_count',          coalesce(st.cnt, 0)::int,
        'sales_30d',            coalesce(s30.sales_30d, 0)::int,
        'financed_30d',         case when v_dinero then coalesce(s30.financed_30d, 0) end,
        'pending_usd',          case when v_dinero then coalesce(pen.pending_usd, 0) end,
        'created_at',           mc.created_at
      )
      order by (mc.status = 'active') desc, mc.name, mc.id
    ),
    '[]'::jsonb
  ) into v_rows
  from public.medical_centers mc
  left join lateral (
    select
      count(*) as total_count,
      count(*) filter (where m.status = 'active') as active_count
    from public.merchants m
    where m.medical_center_id = mc.id
  ) doc on true
  left join lateral (
    select count(*) as cnt
    from public.medical_center_users mcu
    where mcu.medical_center_id = mc.id
      and mcu.is_active
  ) st on true
  left join lateral (
    select
      count(*) as sales_30d,
      coalesce(sum(coalesce(c.base_usd, c.amount_usd)), 0::numeric) as financed_30d
    from public.charges c
    join public.merchants m on m.id = c.merchant_id
    where m.medical_center_id = mc.id
      and c.status = 'confirmed'
      and not c.is_test
      and c.business_date > v_hoy - 30
  ) s30 on true
  left join lateral (
    select coalesce(sum(s.amount_usd - s.paid_usd), 0::numeric) as pending_usd
    from public.settlements s
    join public.merchants m on m.id = s.merchant_id
    where m.medical_center_id = mc.id
      and s.status in ('pending', 'partial')
  ) pen on true;

  return v_rows;
end;
$$;

revoke all on function public.admin_medical_centers() from public, anon;
grant execute on function public.admin_medical_centers() to authenticated, service_role;

create or replace function public.admin_medical_center_detail(p_center_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_dinero  boolean := public.is_platform_admin();
  v_hoy     date    := public.helios_business_date(now());
  v_center  public.medical_centers%rowtype;
  v_payout  jsonb;
  v_doctors jsonb;
  v_staff   jsonb;
  v_owed    numeric(18,4);
  v_stats   jsonb;
begin
  if not public.helios_puede_ver_clinicas() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select * into v_center from public.medical_centers where id = p_center_id;
  if not found then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  if v_dinero then
    select jsonb_build_object(
      'medical_center_id', a.medical_center_id,
      'bank',              a.bank,
      'account_holder',    a.account_holder,
      'holder_document',   a.holder_document,
      'account_number',    a.account_number,
      'pago_movil_phone',  a.pago_movil_phone,
      'pago_movil_bank',   a.pago_movil_bank,
      'updated_at',        a.updated_at,
      'updated_by_name',   (select pa.full_name from public.platform_admins pa where pa.user_id = a.updated_by)
    )
    into v_payout
    from public.medical_center_payout_accounts a
    where a.medical_center_id = p_center_id;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',           m.id,
        'name',         m.name,
        'owner_name',   m.owner_name,
        'doctor_title', m.doctor_title,
        'specialty',    m.specialty,
        'status',       m.status::text,
        'phone',        m.phone,
        'email',        m.email,
        'is_test',      m.is_test,
        'sales_30d',    coalesce(ch.sales_30d, 0)::int,
        'financed_30d', case when v_dinero then coalesce(ch.financed_30d, 0) end,
        'pending_usd',  case when v_dinero then coalesce(st.pending_usd, 0) end,
        'has_access',   exists (
                          select 1 from public.merchant_users mu
                          where mu.merchant_id = m.id and mu.is_active
                        ),
        'has_bot',      exists (
                          select 1 from public.staff_whatsapp_numbers w
                          where w.merchant_id = m.id and w.revoked_at is null
                        )
      )
      order by (m.status = 'active') desc, m.name, m.id
    ),
    '[]'::jsonb
  ) into v_doctors
  from public.merchants m
  left join lateral (
    select
      count(*) as sales_30d,
      coalesce(sum(coalesce(c.base_usd, c.amount_usd)), 0::numeric) as financed_30d
    from public.charges c
    where c.merchant_id = m.id
      and c.status = 'confirmed'
      and not c.is_test
      and c.business_date > v_hoy - 30
  ) ch on true
  left join lateral (
    select coalesce(sum(s.amount_usd - s.paid_usd), 0::numeric) as pending_usd
    from public.settlements s
    where s.merchant_id = m.id
      and s.status in ('pending', 'partial')
  ) st on true
  where m.medical_center_id = p_center_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'user_id',       mcu.user_id,
        'name',          coalesce(nullif(btrim(p.full_name), ''),
                                  nullif(btrim(au.raw_user_meta_data ->> 'full_name'), ''),
                                  au.email),
        'email',         au.email,
        'role',          mcu.role::text,
        'solo_registra', mcu.solo_registra,
        'created_at',    mcu.created_at
      )
      order by mcu.created_at
    ),
    '[]'::jsonb
  ) into v_staff
  from public.medical_center_users mcu
  join auth.users au on au.id = mcu.user_id
  left join public.profiles p on p.id = mcu.user_id
  where mcu.medical_center_id = p_center_id
    and mcu.is_active;

  if v_dinero then
    select coalesce(sum(s.amount_usd - s.paid_usd), 0)
      into v_owed
    from public.settlements s
    join public.merchants m on m.id = s.merchant_id
    where m.medical_center_id = p_center_id
      and s.status in ('pending', 'partial');

    select jsonb_build_object(
      'sales_7d',     count(*) filter (where c.business_date > v_hoy - 7)::int,
      'financed_7d',  coalesce(sum(coalesce(c.base_usd, c.amount_usd)) filter (where c.business_date > v_hoy - 7), 0::numeric),
      'sales_30d',    count(*) filter (where c.business_date > v_hoy - 30)::int,
      'financed_30d', coalesce(sum(coalesce(c.base_usd, c.amount_usd)) filter (where c.business_date > v_hoy - 30), 0::numeric),
      'sales_90d',    count(*) filter (where c.business_date > v_hoy - 90)::int,
      'financed_90d', coalesce(sum(coalesce(c.base_usd, c.amount_usd)) filter (where c.business_date > v_hoy - 90), 0::numeric)
    )
    into v_stats
    from public.charges c
    join public.merchants m on m.id = c.merchant_id
    where m.medical_center_id = p_center_id
      and c.status = 'confirmed'
      and not c.is_test
      and c.business_date > v_hoy - 90;
  end if;

  return jsonb_build_object(
    'center', jsonb_build_object(
      'id',             v_center.id,
      'name',           v_center.name,
      'legal_name',     v_center.legal_name,
      'tax_id',         v_center.tax_id,
      'status',         v_center.status::text,
      'is_test',        v_center.is_test,
      'phone',          v_center.phone,
      'email',          v_center.email,
      'address',        v_center.address,
      'city',           v_center.city,
      'logo_url',       v_center.logo_url,
      'social_network', v_center.social_network,
      'social_user',    v_center.social_user,
      'created_at',     v_center.created_at,
      'updated_at',     v_center.updated_at
    ),
    'payout_account', v_payout,
    'doctors',        v_doctors,
    'staff',          v_staff,
    'pending_usd',    case when v_dinero then v_owed end,
    'stats',          v_stats
  );
end;
$$;

revoke all on function public.admin_medical_center_detail(uuid) from public, anon;
grant execute on function public.admin_medical_center_detail(uuid) to authenticated, service_role;

create or replace function public.admin_create_medical_center(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor    uuid := public.helios_assert_super_admin('crear centros médicos');
  v_id       uuid;
  v_name     text;
  v_legal    text;
  v_rif      text;
  v_tel      text;
  v_email    text;
  v_addr     text;
  v_city     text;
  v_logo     text;
  v_red      text;
  v_usuario  text;
  v_holder   text;
  v_doc_raw  text;
  v_doc      text;
  v_banco    text;
  v_cuenta   text;
  v_pm_bank  text;
  v_pm_raw   text;
  v_pm_tel   text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Faltan los datos del centro médico.' using errcode = '22023';
  end if;

  v_name    := nullif(btrim(regexp_replace(coalesce(p->>'name', ''), '\s+', ' ', 'g')), '');
  v_legal   := nullif(btrim(regexp_replace(coalesce(p->>'legal_name', ''), '\s+', ' ', 'g')), '');
  v_addr    := nullif(btrim(coalesce(p->>'address', '')), '');
  v_city    := nullif(btrim(regexp_replace(coalesce(p->>'city', ''), '\s+', ' ', 'g')), '');
  v_logo    := nullif(btrim(coalesce(p->>'logo_url', '')), '');
  v_email   := nullif(lower(btrim(coalesce(p->>'email', ''))), '');
  v_red     := nullif(lower(btrim(coalesce(p->>'social_network', ''))), '');
  v_usuario := public.helios_usuario_de_red(p->>'social_user');

  if v_name is null or char_length(v_name) not between 2 and 120 then
    raise exception 'Escribe el nombre del centro médico (entre 2 y 120 caracteres).' using errcode = '22023';
  end if;
  if v_legal is not null and char_length(v_legal) > 160 then
    raise exception 'La razón social es demasiado larga.' using errcode = '22023';
  end if;

  if nullif(btrim(coalesce(p->>'tax_id', '')), '') is not null then
    v_rif := public.helios_documento(p->>'tax_id', 'JGVEP');
    if v_rif is null or v_rif !~ '^[JGVEP]-?[0-9]{8,9}$' then
      raise exception 'El RIF no parece válido: elige la letra y escribe sus 8 o 9 números.' using errcode = '22023';
    end if;
    v_rif := public.normalize_tax_id(v_rif);
    if exists (select 1 from public.medical_centers where tax_id = v_rif) then
      raise exception 'Ya existe un centro médico con el RIF %', v_rif using errcode = '23505';
    end if;
  end if;

  v_tel := public.helios_normalize_ve_phone(p->>'phone');
  if v_tel is null then
    raise exception 'El teléfono no parece venezolano: 0212 5551234 o 0414 1234567.' using errcode = '22023';
  end if;

  if v_email is null or not public.helios_valid_email(v_email) then
    raise exception 'El correo del centro médico no parece válido.' using errcode = '22023';
  end if;

  if v_addr is null or char_length(v_addr) not between 5 and 300 then
    raise exception 'Escribe la dirección del centro médico (entre 5 y 300 caracteres).' using errcode = '22023';
  end if;
  if v_city is not null and char_length(v_city) > 80 then
    raise exception 'La ciudad es demasiado larga.' using errcode = '22023';
  end if;

  if v_red is not null and not (v_red = any (public.helios_redes_sociales())) then
    raise exception 'Elige la red social de la lista.' using errcode = '22023';
  end if;
  if v_usuario is not null and v_red is null then
    raise exception 'Elige qué red social es.' using errcode = '22023';
  end if;
  if v_red is not null and v_usuario is null then
    raise exception 'Escribe el usuario o el enlace de la red social.' using errcode = '22023';
  end if;
  if v_usuario is not null and char_length(v_usuario) > 150 then
    raise exception 'El usuario o el enlace de la red social es demasiado largo.' using errcode = '22023';
  end if;
  if v_usuario is not null and not public.helios_red_social_tiene_enlace(v_red, v_usuario) then
    if v_red = 'otra' then
      raise exception 'Pega el enlace al perfil del centro en esa red.' using errcode = '22023';
    end if;
    raise exception 'Revisa la red social: escribe el usuario, como @centromedico, o el enlace al perfil.' using errcode = '22023';
  end if;

  -- Cuenta bancaria o Pago Móvil compartida del centro.
  v_holder  := nullif(btrim(regexp_replace(coalesce(p->>'account_holder', ''), '\s+', ' ', 'g')), '');
  v_doc_raw := nullif(btrim(coalesce(p->>'holder_document', '')), '');
  v_banco   := nullif(btrim(coalesce(p->>'bank', '')), '');
  v_cuenta  := nullif(regexp_replace(coalesce(p->>'account_number', ''), '\D', '', 'g'), '');
  v_pm_bank := nullif(btrim(coalesce(p->>'pago_movil_bank', '')), '');
  v_pm_raw  := nullif(btrim(coalesce(p->>'pago_movil_phone', '')), '');

  if v_holder is null or char_length(v_holder) not between 3 and 120 then
    raise exception 'Escribe el titular de la cuenta.' using errcode = '22023';
  end if;
  if v_doc_raw is null then
    raise exception 'La cédula o el RIF del titular son obligatorios.' using errcode = '22023';
  end if;
  v_doc := coalesce(
    public.helios_documento(v_doc_raw, 'VEJGP'),
    case when regexp_replace(v_doc_raw, '[^0-9]', '', 'g') = v_doc_raw and char_length(v_doc_raw) between 6 and 9
         then public.normalize_document(v_doc_raw) end
  );
  if v_doc is null then
    raise exception 'La cédula o el RIF del titular no parecen válidos: elige la letra y escribe solo los números.'
      using errcode = '22023';
  end if;

  if v_cuenta is not null then
    if v_cuenta !~ '^[0-9]{20}$' then
      raise exception 'El número de cuenta tiene 20 dígitos.' using errcode = '22023';
    end if;
    if v_banco is null or char_length(v_banco) > 60 then
      raise exception 'Elige el banco de la cuenta.' using errcode = '22023';
    end if;
  else
    v_banco := null;
  end if;

  if v_pm_raw is not null then
    v_pm_tel := public.helios_normalize_ve_mobile(v_pm_raw);
    if v_pm_tel is null then
      raise exception 'El teléfono del Pago Móvil tiene que ser un celular: 0414 1234567.' using errcode = '22023';
    end if;
    if v_pm_bank is null or char_length(v_pm_bank) > 60 then
      raise exception 'Elige el banco del Pago Móvil.' using errcode = '22023';
    end if;
  else
    v_pm_bank := null;
  end if;

  if v_cuenta is null and v_pm_tel is null then
    raise exception 'Hace falta una cuenta bancaria o un Pago Móvil.' using errcode = '22023';
  end if;

  insert into public.medical_centers (
    name, legal_name, tax_id, phone, email, address, city, logo_url,
    social_network, social_user, created_by
  ) values (
    v_name, v_legal, v_rif, v_tel, v_email, v_addr, v_city, v_logo,
    v_red, v_usuario, v_actor
  )
  returning id into v_id;

  insert into public.medical_center_payout_accounts (
    medical_center_id, bank, account_holder, holder_document,
    account_number, pago_movil_phone, pago_movil_bank, updated_by
  ) values (
    v_id, v_banco, v_holder, v_doc,
    v_cuenta, v_pm_tel, v_pm_bank, v_actor
  );

  perform audit.log(v_actor, 'medical_center.created', v_id, jsonb_build_object(
    'name',           v_name,
    'legal_name',     v_legal,
    'tax_id',         v_rif,
    'phone',          v_tel,
    'email',          v_email,
    'address',        v_addr,
    'city',           v_city,
    'social_network', v_red,
    'social_user',    v_usuario
  ));

  perform audit.log(v_actor, 'medical_center.payout_account_set', v_id, jsonb_build_object(
    'antes', null,
    'despues', (select to_jsonb(a) - 'updated_by' - 'updated_at'
                from public.medical_center_payout_accounts a where a.medical_center_id = v_id)
  ));

  return jsonb_build_object('ok', true, 'medical_center_id', v_id);
end;
$$;

revoke all on function public.admin_create_medical_center(jsonb) from public, anon;
grant execute on function public.admin_create_medical_center(jsonb) to authenticated, service_role;

create or replace function public.admin_update_medical_center(p_center_id uuid, p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor   uuid := public.helios_assert_super_admin('editar un centro médico');
  v_cur     public.medical_centers%rowtype;
  v_name    text;
  v_legal   text;
  v_rif     text;
  v_tel     text;
  v_email   text;
  v_addr    text;
  v_city    text;
  v_logo    text;
  v_red     text;
  v_usuario text;
  v_antes   jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Faltan los datos a guardar.' using errcode = '22023';
  end if;

  select * into v_cur from public.medical_centers where id = p_center_id for update;
  if not found then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  v_antes   := to_jsonb(v_cur) - 'updated_at' - 'created_at' - 'created_by';
  v_name    := v_cur.name;
  v_legal   := v_cur.legal_name;
  v_rif     := v_cur.tax_id;
  v_tel     := v_cur.phone;
  v_email   := v_cur.email;
  v_addr    := v_cur.address;
  v_city    := v_cur.city;
  v_logo    := v_cur.logo_url;
  v_red     := v_cur.social_network;
  v_usuario := v_cur.social_user;

  if p ? 'name' then
    v_name := nullif(btrim(regexp_replace(coalesce(p->>'name', ''), '\s+', ' ', 'g')), '');
    if v_name is null or char_length(v_name) not between 2 and 120 then
      raise exception 'Escribe el nombre del centro médico (entre 2 y 120 caracteres).' using errcode = '22023';
    end if;
  end if;

  if p ? 'legal_name' then
    v_legal := nullif(btrim(regexp_replace(coalesce(p->>'legal_name', ''), '\s+', ' ', 'g')), '');
    if v_legal is not null and char_length(v_legal) > 160 then
      raise exception 'La razón social es demasiado larga.' using errcode = '22023';
    end if;
  end if;

  if p ? 'tax_id' then
    if nullif(btrim(coalesce(p->>'tax_id', '')), '') is null then
      v_rif := null;
    else
      v_rif := public.helios_documento(p->>'tax_id', 'JGVEP');
      if v_rif is null or v_rif !~ '^[JGVEP]-?[0-9]{8,9}$' then
        raise exception 'El RIF no parece válido: elige la letra y escribe sus 8 o 9 números.' using errcode = '22023';
      end if;
      v_rif := public.normalize_tax_id(v_rif);
      if exists (select 1 from public.medical_centers where tax_id = v_rif and id <> p_center_id) then
        raise exception 'Ya existe un centro médico con el RIF %', v_rif using errcode = '23505';
      end if;
    end if;
  end if;

  if p ? 'phone' then
    v_tel := public.helios_normalize_ve_phone(p->>'phone');
    if v_tel is null then
      raise exception 'El teléfono no parece venezolano: 0212 5551234 o 0414 1234567.' using errcode = '22023';
    end if;
  end if;

  if p ? 'email' then
    v_email := nullif(lower(btrim(coalesce(p->>'email', ''))), '');
    if v_email is not null and not public.helios_valid_email(v_email) then
      raise exception 'El correo del centro médico no parece válido.' using errcode = '22023';
    end if;
  end if;

  if p ? 'address' then
    v_addr := nullif(btrim(coalesce(p->>'address', '')), '');
    if v_addr is null or char_length(v_addr) not between 5 and 300 then
      raise exception 'Escribe la dirección del centro médico (entre 5 y 300 caracteres).' using errcode = '22023';
    end if;
  end if;

  if p ? 'city' then
    v_city := nullif(btrim(regexp_replace(coalesce(p->>'city', ''), '\s+', ' ', 'g')), '');
    if v_city is not null and char_length(v_city) > 80 then
      raise exception 'La ciudad es demasiado larga.' using errcode = '22023';
    end if;
  end if;

  if p ? 'logo_url' then
    v_logo := nullif(btrim(coalesce(p->>'logo_url', '')), '');
  end if;

  if p ? 'social_network' then
    v_red := nullif(lower(btrim(coalesce(p->>'social_network', ''))), '');
    if v_red is not null and not (v_red = any (public.helios_redes_sociales())) then
      raise exception 'Elige la red social de la lista.' using errcode = '22023';
    end if;
  end if;

  if p ? 'social_user' then
    v_usuario := public.helios_usuario_de_red(p->>'social_user');
  end if;

  if v_usuario is not null and v_red is null then
    raise exception 'Elige qué red social es.' using errcode = '22023';
  end if;
  if v_red is not null and v_usuario is null then
    raise exception 'Escribe el usuario o el enlace de la red social.' using errcode = '22023';
  end if;
  if v_usuario is not null and char_length(v_usuario) > 150 then
    raise exception 'El usuario o el enlace de la red social es demasiado largo.' using errcode = '22023';
  end if;
  if v_usuario is not null and not public.helios_red_social_tiene_enlace(v_red, v_usuario) then
    if v_red = 'otra' then
      raise exception 'Pega el enlace al perfil del centro en esa red.' using errcode = '22023';
    end if;
    raise exception 'Revisa la red social: escribe el usuario, como @centromedico, o el enlace al perfil.' using errcode = '22023';
  end if;

  update public.medical_centers
     set name           = v_name,
         legal_name     = v_legal,
         tax_id         = v_rif,
         phone          = v_tel,
         email          = v_email,
         address        = v_addr,
         city           = v_city,
         logo_url       = v_logo,
         social_network = v_red,
         social_user    = v_usuario,
         updated_at     = now()
   where id = p_center_id
  returning * into v_cur;

  perform audit.log(v_actor, 'medical_center.updated', p_center_id, jsonb_build_object(
    'antes',   v_antes,
    'despues', to_jsonb(v_cur) - 'updated_at' - 'created_at' - 'created_by'
  ));

  return public.admin_medical_center_detail(p_center_id);
end;
$$;

revoke all on function public.admin_update_medical_center(uuid, jsonb) from public, anon;
grant execute on function public.admin_update_medical_center(uuid, jsonb) to authenticated, service_role;

create or replace function public.admin_set_medical_center_status(
  p_center_id uuid,
  p_status    public.merchant_status,
  p_note      text default null
)
returns void
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor          uuid := public.helios_assert_super_admin('cambiar el estado de un centro médico');
  v_today          date := public.helios_business_date(now());
  v_cur            public.medical_centers%rowtype;
  v_active_doctors integer;
  v_owed           numeric(18,4);
begin
  if p_status is null then
    raise exception 'Indica el nuevo estado del centro médico' using errcode = '22023';
  end if;

  select * into v_cur from public.medical_centers where id = p_center_id for update;
  if not found then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  if p_status = 'terminated' then
    select count(*) into v_active_doctors
    from public.merchants
    where medical_center_id = p_center_id
      and status = 'active';

    if v_active_doctors > 0 then
      raise exception 'No puedes terminar este centro médico: todavía tiene % especialista(s) activo(s) asignado(s).',
        v_active_doctors
        using errcode = '22023';
    end if;

    select coalesce(sum(s.amount_usd - s.paid_usd), 0) into v_owed
    from public.settlements s
    join public.merchants m on m.id = s.merchant_id
    where m.medical_center_id = p_center_id
      and s.status in ('pending', 'partial');

    v_owed := v_owed + coalesce((
      select sum(f.usd)
      from public.merchants m
      cross join lateral metricas.mitades_por_devengar(v_today, v_today + 60, m.id) f
      where m.medical_center_id = p_center_id
    ), 0);

    if v_owed > 0 then
      raise exception 'No puedes terminar este centro médico: le debes $% entre sus especialistas. Espera a pagarle.',
        to_char(v_owed, 'FM999999990.00')
        using errcode = '22023';
    end if;
  end if;

  update public.medical_centers
     set status = p_status, updated_at = now()
   where id = p_center_id;

  perform audit.log(v_actor, 'medical_center.status_changed', p_center_id, jsonb_build_object(
    'from_status', v_cur.status,
    'status',      p_status,
    'note',        nullif(btrim(coalesce(p_note, '')), '')
  ));
end;
$$;

revoke all on function public.admin_set_medical_center_status(uuid, public.merchant_status, text) from public, anon;
grant execute on function public.admin_set_medical_center_status(uuid, public.merchant_status, text) to authenticated, service_role;

create or replace function public.admin_set_medical_center_test(
  p_center_id uuid,
  p_is_test   boolean
)
returns void
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor uuid := public.helios_assert_super_admin('marcar un centro médico como de prueba');
  v_cur   public.medical_centers%rowtype;
begin
  if p_is_test is null then
    raise exception 'Indica si el centro médico es de prueba' using errcode = '22023';
  end if;

  select * into v_cur from public.medical_centers where id = p_center_id for update;
  if not found then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  update public.medical_centers
     set is_test = p_is_test, updated_at = now()
   where id = p_center_id;

  perform audit.log(v_actor, 'medical_center.set_test', p_center_id, jsonb_build_object(
    'name',         v_cur.name,
    'from_is_test', v_cur.is_test,
    'to_is_test',   p_is_test
  ));
end;
$$;

revoke all on function public.admin_set_medical_center_test(uuid, boolean) from public, anon;
grant execute on function public.admin_set_medical_center_test(uuid, boolean) to authenticated, service_role;

create or replace function public.admin_set_medical_center_payout_account(
  p_center_id uuid,
  p           jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor   uuid := public.helios_assert_super_admin('cambiar la cuenta de pago de un centro médico');
  v_antes   jsonb;
  v_holder  text := nullif(btrim(coalesce(p->>'account_holder', '')), '');
  v_doc_raw text := nullif(btrim(coalesce(p->>'holder_document', '')), '');
  v_doc     text;
  v_account text := nullif(regexp_replace(coalesce(p->>'account_number', ''), '\D', '', 'g'), '');
  v_phone   text := nullif(btrim(coalesce(p->>'pago_movil_phone', '')), '');
  v_pm      text;
  v_row     public.medical_center_payout_accounts%rowtype;
begin
  if not exists (select 1 from public.medical_centers where id = p_center_id) then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  if v_holder is null or v_doc_raw is null then
    raise exception 'El titular y su RIF o cédula son obligatorios' using errcode = '22023';
  end if;

  v_doc := coalesce(
    public.helios_documento(v_doc_raw, 'VEJGP'),
    case when regexp_replace(v_doc_raw, '[^0-9]', '', 'g') = v_doc_raw and char_length(v_doc_raw) between 6 and 9
         then public.normalize_document(v_doc_raw) end
  );
  if v_doc is null then
    raise exception 'La cédula o el RIF del titular no parecen válidos: elige la letra y escribe solo los números.'
      using errcode = '22023';
  end if;

  if v_account is not null and v_account !~ '^[0-9]{20}$' then
    raise exception 'El número de cuenta tiene 20 dígitos' using errcode = '22023';
  end if;

  if v_phone is not null then
    v_pm := public.helios_normalize_ve_mobile(v_phone);
    if v_pm is null then
      raise exception 'Teléfono de Pago Móvil inválido' using errcode = '22023';
    end if;
  end if;

  if v_account is null and v_pm is null then
    raise exception 'Hace falta una cuenta bancaria o un Pago Móvil' using errcode = '22023';
  end if;

  select to_jsonb(a) - 'updated_by' - 'updated_at' into v_antes
  from public.medical_center_payout_accounts a where a.medical_center_id = p_center_id;

  insert into public.medical_center_payout_accounts as a (
    medical_center_id, bank, account_holder, holder_document, account_number,
    pago_movil_phone, pago_movil_bank, updated_by, updated_at
  ) values (
    p_center_id,
    nullif(btrim(coalesce(p->>'bank', '')), ''),
    v_holder, v_doc, v_account, v_pm,
    nullif(btrim(coalesce(p->>'pago_movil_bank', '')), ''),
    v_actor, now()
  )
  on conflict (medical_center_id) do update
    set bank             = excluded.bank,
        account_holder   = excluded.account_holder,
        holder_document  = excluded.holder_document,
        account_number   = excluded.account_number,
        pago_movil_phone = excluded.pago_movil_phone,
        pago_movil_bank  = excluded.pago_movil_bank,
        updated_by       = excluded.updated_by,
        updated_at       = excluded.updated_at
  returning * into v_row;

  perform audit.log(v_actor, 'medical_center.payout_account_set', p_center_id, jsonb_build_object(
    'antes',   v_antes,
    'despues', to_jsonb(v_row) - 'updated_by' - 'updated_at'
  ));

  return jsonb_build_object(
    'medical_center_id', v_row.medical_center_id,
    'bank',              v_row.bank,
    'account_holder',    v_row.account_holder,
    'holder_document',   v_row.holder_document,
    'account_number',    v_row.account_number,
    'pago_movil_phone',  v_row.pago_movil_phone,
    'pago_movil_bank',   v_row.pago_movil_bank,
    'updated_at',        v_row.updated_at,
    'updated_by_name',   (select pa.full_name from public.platform_admins pa where pa.user_id = v_row.updated_by)
  );
end;
$$;

revoke all on function public.admin_set_medical_center_payout_account(uuid, jsonb) from public, anon;
grant execute on function public.admin_set_medical_center_payout_account(uuid, jsonb) to authenticated, service_role;

-- Personal del centro médico ------------------------------------------------

create or replace function public.center_staff_list(p_center_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows jsonb;
begin
  perform public.helios_assert_center_staff_manager(p_center_id);

  if not exists (select 1 from public.medical_centers where id = p_center_id) then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'user_id',       mcu.user_id,
        'full_name',     coalesce(nullif(btrim(p.full_name), ''),
                                  nullif(btrim(au.raw_user_meta_data ->> 'full_name'), ''),
                                  au.email),
        'email',         au.email,
        'role',          mcu.role::text,
        'solo_registra', mcu.solo_registra,
        'is_active',     mcu.is_active,
        'is_self',       mcu.user_id = auth.uid(),
        'created_at',    mcu.created_at
      )
      order by mcu.created_at
    ),
    '[]'::jsonb
  ) into v_rows
  from public.medical_center_users mcu
  join auth.users au on au.id = mcu.user_id
  left join public.profiles p on p.id = mcu.user_id
  where mcu.medical_center_id = p_center_id
    and mcu.is_active;

  return v_rows;
end;
$$;

revoke all on function public.center_staff_list(uuid) from public, anon;
grant execute on function public.center_staff_list(uuid) to authenticated, service_role;

create or replace function public.center_staff_add(
  p_center_id     uuid,
  p_email         text,
  p_password      text,
  p_full_name     text,
  p_role          public.merchant_role default 'gerente'::public.merchant_role,
  p_solo_registra boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_user  uuid;
  v_solo  boolean := p_role = 'cajero' and coalesce(p_solo_registra, false);
begin
  perform public.helios_assert_center_staff_manager(p_center_id);

  if not exists (select 1 from public.medical_centers where id = p_center_id) then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  if p_role is null or p_role not in ('gerente', 'cajero') then
    raise exception 'El rol no es válido en Helios: elige administrador o secretaria'
      using errcode = '22023';
  end if;

  v_user := public.admin_create_auth_account(p_email, p_password, p_full_name);

  insert into public.medical_center_users (user_id, medical_center_id, role, solo_registra)
  values (v_user, p_center_id, p_role, v_solo)
  on conflict (user_id, medical_center_id) do update
    set role          = excluded.role,
        solo_registra = excluded.solo_registra,
        is_active     = true;

  perform audit.log(v_actor, 'medical_center.staff_added', p_center_id, jsonb_build_object(
    'user_id',       v_user,
    'email',         v_email,
    'role',          p_role,
    'solo_registra', v_solo
  ));

  return jsonb_build_object(
    'ok',            true,
    'user_id',       v_user,
    'email',         v_email,
    'role',          p_role::text,
    'solo_registra', v_solo
  );
end;
$$;

revoke all on function public.center_staff_add(uuid, text, text, text, public.merchant_role, boolean) from public, anon;
grant execute on function public.center_staff_add(uuid, text, text, text, public.merchant_role, boolean) to authenticated, service_role;

create or replace function public.center_staff_update(
  p_center_id     uuid,
  p_user_id       uuid,
  p_full_name     text,
  p_role          public.merchant_role,
  p_solo_registra boolean default false
)
returns void
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor      uuid := auth.uid();
  v_antes      public.merchant_role;
  v_solo_antes boolean;
  v_solo       boolean;
  v_nombre     text := nullif(btrim(coalesce(p_full_name, '')), '');
begin
  perform public.helios_assert_center_staff_manager(p_center_id, p_user_id);

  select role, solo_registra into v_antes, v_solo_antes
  from public.medical_center_users
  where medical_center_id = p_center_id
    and user_id = p_user_id
    and is_active;

  if v_antes is null then
    raise exception 'Esa persona no es personal de este centro médico' using errcode = 'P0002';
  end if;

  if p_role is null or p_role not in ('gerente', 'cajero') then
    raise exception 'El rol no es válido en Helios: elige administrador o secretaria'
      using errcode = '22023';
  end if;

  -- Un administrador no puede cambiarse el rol a sí mismo.
  if p_user_id = v_actor and p_role is distinct from v_antes then
    raise exception 'No puedes cambiarte el rol a ti mismo. Que lo haga otro administrador o el equipo de Helios.'
      using errcode = '42501';
  end if;

  -- Si alguien del centro baja a un administrador, debe quedar otro activo.
  if not public.is_platform_admin() and v_antes = 'gerente' and p_role <> 'gerente' then
    if not exists (
      select 1 from public.medical_center_users
      where medical_center_id = p_center_id
        and is_active
        and role = 'gerente'
        and user_id <> p_user_id
    ) then
      raise exception 'El centro médico debe conservar al menos un administrador activo.'
        using errcode = '42501';
    end if;
  end if;

  v_solo := p_role = 'cajero' and coalesce(p_solo_registra, false);

  if v_nombre is not null then
    update auth.users
       set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
                                || jsonb_build_object('full_name', v_nombre),
           updated_at = now()
     where id = p_user_id;

    update public.profiles set full_name = v_nombre where id = p_user_id;
  end if;

  update public.medical_center_users
     set role          = p_role,
         solo_registra = v_solo
   where medical_center_id = p_center_id
     and user_id = p_user_id
     and is_active;

  perform audit.log(v_actor, 'medical_center.staff_updated', p_center_id, jsonb_build_object(
    'user_id',             p_user_id,
    'name',                v_nombre,
    'before',              v_antes,
    'after',               p_role,
    'solo_registra_antes', v_solo_antes,
    'solo_registra',       v_solo
  ));
end;
$$;

revoke all on function public.center_staff_update(uuid, uuid, text, public.merchant_role, boolean) from public, anon;
grant execute on function public.center_staff_update(uuid, uuid, text, public.merchant_role, boolean) to authenticated, service_role;

create or replace function public.center_staff_set_password(
  p_center_id uuid,
  p_user_id   uuid,
  p_password  text
)
returns void
language plpgsql
security definer
set search_path = public, audit, extensions, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
begin
  perform public.helios_assert_center_staff_manager(p_center_id, p_user_id);

  if not exists (
    select 1 from public.medical_center_users
    where medical_center_id = p_center_id
      and user_id = p_user_id
      and is_active
  ) then
    raise exception 'Esa persona no es personal de este centro médico' using errcode = 'P0002';
  end if;

  if p_password is null or length(p_password) < 8 then
    raise exception 'La contraseña debe tener al menos 8 caracteres' using errcode = '22023';
  end if;

  update auth.users
     set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
         updated_at = now()
   where id = p_user_id;

  perform audit.log(v_actor, 'medical_center.staff_password_reset', p_center_id,
    jsonb_build_object('user_id', p_user_id));
end;
$$;

revoke all on function public.center_staff_set_password(uuid, uuid, text) from public, anon;
grant execute on function public.center_staff_set_password(uuid, uuid, text) to authenticated, service_role;

create or replace function public.center_staff_remove(
  p_center_id uuid,
  p_user_id   uuid
)
returns void
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_role  public.merchant_role;
begin
  perform public.helios_assert_center_staff_manager(p_center_id, p_user_id);

  if p_user_id = v_actor then
    raise exception 'No puedes darte de baja a ti mismo. Que lo haga otro administrador o el equipo de Helios.'
      using errcode = '42501';
  end if;

  select role into v_role
  from public.medical_center_users
  where medical_center_id = p_center_id
    and user_id = p_user_id
    and is_active;

  if v_role is null then
    raise exception 'Esa persona no es personal de este centro médico' using errcode = 'P0002';
  end if;

  if not public.is_platform_admin() and v_role = 'gerente' then
    if not exists (
      select 1 from public.medical_center_users
      where medical_center_id = p_center_id
        and is_active
        and role = 'gerente'
        and user_id <> p_user_id
    ) then
      raise exception 'No puedes dar de baja al último administrador del centro médico.'
        using errcode = '42501';
    end if;
  end if;

  -- Se desactiva en vez de borrar para conservar el historial de órdenes registradas.
  update public.medical_center_users
     set is_active = false
   where medical_center_id = p_center_id
     and user_id = p_user_id;

  perform audit.log(v_actor, 'medical_center.staff_removed', p_center_id,
    jsonb_build_object('user_id', p_user_id));
end;
$$;

revoke all on function public.center_staff_remove(uuid, uuid) from public, anon;
grant execute on function public.center_staff_remove(uuid, uuid) to authenticated, service_role;

create or replace function public.helios_center_staff_welcome_email(
  p_center_id uuid,
  p_user_id   uuid,
  p_password  text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_email  text;
  v_nombre text;
  v_centro text;
  v_panel  text := 'https://conhelios.com/login';
  e        text;
begin
  select au.email, nullif(btrim(au.raw_user_meta_data->>'full_name'), '')
    into v_email, v_nombre
  from auth.users au
  where au.id = p_user_id;

  select mc.name into v_centro
  from public.medical_centers mc
  where mc.id = p_center_id;

  e := public.helios_html_escape(p_password);

  return jsonb_build_object(
    'to', v_email,
    'subject', format('Tu acceso a Helios · %s', v_centro),
    'text', format(
      E'Hola%s:\n\nYa tienes acceso al panel de %s en Helios. Desde el panel registras pagos en cuotas de los pacientes del centro médico y consultas sus órdenes.\n\nEntra en %s con:\n  Correo: %s\n  Contraseña: %s\n\nGuarda estos datos en un lugar seguro y no los compartas: cada pago en cuotas queda registrado a tu nombre.\n\nEl equipo de Helios',
      coalesce(', ' || v_nombre, ''), v_centro, v_panel, v_email, p_password),
    'html', format(
      '<!doctype html><html lang="es"><body style="margin:0;padding:0;background:#F4F6FA">'
      '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="background:#F4F6FA"><tr><td align="center" style="padding:24px 12px">'
      '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E3E8F1;border-radius:16px;font-family:''Source Sans 3'',''Segoe UI'',Arial,sans-serif;color:#050F2C;font-size:15px;line-height:1.5">'
      '<tr><td style="padding:24px 28px 8px"><img src="https://conhelios.com/correo/logo-helios.png" width="120" height="49" alt="Helios" style="display:block;border:0;color:#002770;font-weight:700;font-size:22px"></td></tr>'
      '<tr><td style="padding:8px 28px 28px">'
      '<h1 style="margin:0 0 12px;font-family:Outfit,''Segoe UI'',Arial,sans-serif;font-size:22px;color:#002770">Hola%s</h1>'
      '<p style="margin:0 0 12px">Ya tienes acceso al panel de <b>%s</b> en Helios. Desde el panel registras pagos en cuotas de los pacientes del centro médico y consultas sus órdenes.</p>'
      '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="background:#E8F3FF;border-radius:12px;margin:8px 0 16px"><tr><td style="padding:14px 18px">'
      '<p style="margin:0;color:#46526F;font-size:13px">Correo</p><p style="margin:0 0 8px;font-family:Consolas,Menlo,monospace;font-size:15px">%s</p>'
      '<p style="margin:0;color:#46526F;font-size:13px">Contraseña</p><p style="margin:0;font-family:Consolas,Menlo,monospace;font-size:15px;letter-spacing:.5px">%s</p>'
      '</td></tr></table>'
      '<p style="margin:0 0 20px"><a href="%s" style="display:inline-block;background:#002770;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:999px">Entrar al panel</a></p>'
      '<p style="margin:0;color:#6B7690;font-size:13px">Guarda estos datos en un lugar seguro y no los compartas: cada pago en cuotas queda registrado a tu nombre.</p>'
      '</td></tr></table>'
      '<p style="margin:16px 0 0;color:#6B7690;font-size:12px;font-family:Arial,sans-serif">El equipo de Helios</p>'
      '</td></tr></table></body></html>',
      coalesce(', ' || public.helios_html_escape(v_nombre), ''),
      public.helios_html_escape(v_centro),
      public.helios_html_escape(v_email),
      e,
      v_panel)
  );
end;
$$;

revoke all on function public.helios_center_staff_welcome_email(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.helios_center_staff_welcome_email(uuid, uuid, text) to service_role;

create or replace function public.center_staff_send_welcome(
  p_center_id uuid,
  p_user_id   uuid,
  p_password  text
)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, extensions, pg_temp
as $$
declare
  v_actor  uuid := auth.uid();
  v_hash   text;
  v_key    text;
  v_from   text;
  v_copia  text;
  v_correo jsonb;
  v_body   jsonb;
  v_resp   jsonb;
  v_sent   boolean := false;
  v_status text;
  v_reason text;
begin
  perform public.helios_assert_center_staff_manager(p_center_id, p_user_id);

  if not exists (
    select 1 from public.medical_center_users
    where medical_center_id = p_center_id
      and user_id = p_user_id
      and is_active
  ) then
    raise exception 'Esa persona no es personal de este centro médico' using errcode = 'P0002';
  end if;

  select encrypted_password into v_hash from auth.users where id = p_user_id;
  if v_hash is null or p_password is null or extensions.crypt(p_password, v_hash) <> v_hash then
    raise exception 'Esa no es la contraseña de la cuenta' using errcode = '22023';
  end if;

  v_correo := public.helios_center_staff_welcome_email(p_center_id, p_user_id, p_password);
  v_key    := public.helios_resend_api_key();
  v_from   := public.helios_email_sender();
  select nullif(btrim(staff_welcome_copy), '') into v_copia from public.platform_contact where id;

  if v_correo->>'to' is null then
    v_sent   := false;
    v_status := 'fallido';
    v_reason := 'La cuenta no tiene correo';
  elsif v_key is null or v_from is null then
    v_sent   := false;
    v_status := 'sin_configurar';
    v_reason := 'sin_configurar';
  else
    v_body := jsonb_build_object(
      'from',    v_from,
      'to',      jsonb_build_array(v_correo->>'to'),
      'subject', v_correo->>'subject',
      'text',    v_correo->>'text',
      'html',    v_correo->>'html');
    if v_copia is not null and lower(v_copia) <> lower(v_correo->>'to') then
      v_body := v_body || jsonb_build_object('bcc', jsonb_build_array(v_copia));
    end if;

    begin
      v_resp := public.helios_resend_request('POST', '/emails', v_key, v_body, gen_random_uuid()::text);
      if (v_resp->>'status')::int between 200 and 299 then
        v_sent   := true;
        v_status := 'enviado';
        v_reason := null;
      else
        v_sent   := false;
        v_status := 'fallido';
        v_reason := format('Resend respondió %s', v_resp->>'status');
      end if;
    exception when others then
      v_sent   := false;
      v_status := 'fallido';
      v_reason := 'Sin respuesta del servicio de correo';
    end;
  end if;

  perform audit.log(v_actor, 'medical_center.staff_welcome_sent', p_center_id, jsonb_build_object(
    'user_id', p_user_id,
    'email',   v_correo->>'to',
    'copia',   v_copia,
    'status',  v_status,
    'error',   v_reason
  ));

  return jsonb_build_object(
    'ok',     true,
    'sent',   v_sent,
    'reason', v_reason,
    'status', v_status
  );
end;
$$;

revoke all on function public.center_staff_send_welcome(uuid, uuid, text) from public, anon;
grant execute on function public.center_staff_send_welcome(uuid, uuid, text) to authenticated, service_role;

-- Contexto de sesión del centro médico --------------------------------------

create or replace function public.helios_my_center_context()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me  uuid := auth.uid();
  v_row record;
begin
  if v_me is null then
    return null;
  end if;

  select
    mcu.user_id,
    mc.id            as medical_center_id,
    mc.name          as center_name,
    mc.legal_name,
    mc.tax_id,
    mc.phone,
    mc.email,
    mc.address,
    mc.city,
    mc.logo_url,
    mc.status::text  as status,
    mcu.role::text   as role,
    (mcu.role = 'cajero' and mcu.solo_registra) as solo_registra,
    (select count(*)::int from public.merchants m where m.medical_center_id = mc.id) as doctors_count
  into v_row
  from public.medical_center_users mcu
  join public.medical_centers mc on mc.id = mcu.medical_center_id
  where mcu.user_id = v_me
    and mcu.is_active
    and mc.status <> 'terminated'
  order by (mc.status = 'active') desc, (mcu.role = 'gerente') desc, mcu.created_at
  limit 1;

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'user_id',           v_row.user_id,
    'medical_center_id', v_row.medical_center_id,
    'center_name',       v_row.center_name,
    'legal_name',        v_row.legal_name,
    'tax_id',            v_row.tax_id,
    'phone',             v_row.phone,
    'email',             v_row.email,
    'address',           v_row.address,
    'city',              v_row.city,
    'logo_url',          v_row.logo_url,
    'status',            v_row.status,
    'role',              v_row.role,
    'solo_registra',     v_row.solo_registra,
    'doctors_count',     v_row.doctors_count
  );
end;
$$;

revoke all on function public.helios_my_center_context() from public, anon;
grant execute on function public.helios_my_center_context() to authenticated, service_role;
