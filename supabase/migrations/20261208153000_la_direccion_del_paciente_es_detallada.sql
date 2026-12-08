-- ============================================================================
-- Helios — Dirección detallada del paciente para cobranza (2026-12-08)
--
-- Al afiliar un paciente, antes se pedía solo el estado y una línea libre de
-- dirección. Para tener datos útiles en cobranza, se desglosa la dirección en
-- campos específicos:
--
--   · state              Estado (obligatorio, ya existía)
--   · city               Ciudad o municipio (obligatorio en altas nuevas, ya existía)
--   · address_sector     Urbanización o sector (obligatorio en altas nuevas)
--   · address_street     Calle o avenida (obligatorio en altas nuevas)
--   · address_building   Edificio o casa (obligatorio en altas nuevas)
--   · address_floor_apt  Piso / apartamento (opcional, si aplica)
--   · address_reference  Punto de referencia (opcional)
--
-- `profiles.address` se conserva y se compone automáticamente a partir de los
-- campos desglosados cuando llegan, para mantener compatibilidad con fichas
-- anteriores, vistas existentes y llamadas antiguas (`state` + `address`).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Nuevas columnas en `public.profiles`
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists address_sector    text,
  add column if not exists address_street    text,
  add column if not exists address_building  text,
  add column if not exists address_floor_apt text,
  add column if not exists address_reference text;

comment on column public.profiles.address_sector    is 'Urbanización o sector de la dirección del paciente (para cobranza).';
comment on column public.profiles.address_street    is 'Calle o avenida de la dirección del paciente.';
comment on column public.profiles.address_building  is 'Edificio, residencia, quinta o casa del paciente.';
comment on column public.profiles.address_floor_apt is 'Piso y/o apartamento del paciente (si aplica).';
comment on column public.profiles.address_reference is 'Punto de referencia de la dirección del paciente (opcional).';

-- ---------------------------------------------------------------------------
-- 2. Componer una línea legible de dirección desde los campos desglosados
-- ---------------------------------------------------------------------------

create or replace function public.helios_compose_patient_address(
  p_sector    text,
  p_street    text,
  p_building  text,
  p_floor_apt text,
  p_reference text
)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_base text;
  v_ref  text := nullif(regexp_replace(btrim(coalesce(p_reference, '')), '\s+', ' ', 'g'), '');
begin
  v_base := nullif(
    concat_ws(
      ', ',
      nullif(regexp_replace(btrim(coalesce(p_sector, '')), '\s+', ' ', 'g'), ''),
      nullif(regexp_replace(btrim(coalesce(p_street, '')), '\s+', ' ', 'g'), ''),
      nullif(regexp_replace(btrim(coalesce(p_building, '')), '\s+', ' ', 'g'), ''),
      nullif(regexp_replace(btrim(coalesce(p_floor_apt, '')), '\s+', ' ', 'g'), '')
    ),
    ''
  );

  if v_base is not null and v_ref is not null then
    return v_base || ' (Ref: ' || v_ref || ')';
  end if;

  return coalesce(v_base, v_ref);
end;
$$;

revoke all on function public.helios_compose_patient_address(text, text, text, text, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Validación de campos del paciente (`helios_patient_field`, `helios_patient_input`, `bot_check_patient`)
-- ---------------------------------------------------------------------------

create or replace function public.helios_patient_field(p_key text, p_value text)
returns text
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v      text := nullif(regexp_replace(btrim(coalesce(p_value, '')), '\s+', ' ', 'g'), '');
  v_date date;
  v_age  integer;
  v_dig  text;
begin
  if v is null then
    return null;
  end if;

  case p_key
    when 'first_name', 'last_name' then
      if length(v) > 60 then
        raise exception 'Los nombres y apellidos admiten como mucho 60 caracteres' using errcode = '22023';
      end if;
      return v;

    when 'birth_date' then
      begin
        v_date := v::date;
      exception when others then
        raise exception 'Fecha de nacimiento inválida' using errcode = '22023';
      end;
      v_age := extract(year from age(public.helios_business_date(now())::timestamp, v_date::timestamp))::integer;
      if v_date > public.helios_business_date(now()) or v_age > 120 then
        raise exception 'Fecha de nacimiento inválida' using errcode = '22023';
      end if;
      if v_age < 18 then
        raise exception 'El titular debe ser mayor de edad. Si el paciente es menor, registra a su representante'
          using errcode = '22023';
      end if;
      return to_char(v_date, 'YYYY-MM-DD');

    when 'sex' then
      v := upper(v);
      if v not in ('F', 'M') then
        raise exception 'El sexo debe ser F o M' using errcode = '22023';
      end if;
      return v;

    when 'phone' then
      v := public.helios_normalize_ve_mobile(v);
      if v is null then
        raise exception 'Teléfono móvil inválido' using errcode = '22023';
      end if;
      return v;

    when 'email' then
      v := lower(v);
      if not public.helios_valid_email(v) then
        raise exception 'Correo inválido' using errcode = '22023';
      end if;
      return v;

    when 'reference_phone' then
      -- Un móvil, o un fijo venezolano (02xx): la referencia puede ser la casa.
      if public.helios_normalize_ve_mobile(v) is not null then
        return public.helios_normalize_ve_mobile(v);
      end if;
      v_dig := regexp_replace(v, '\D', '', 'g');
      if v_dig ~ '^58[0-9]{10}$' then v_dig := substr(v_dig, 3); end if;
      if v_dig ~ '^0[0-9]{10}$'  then v_dig := substr(v_dig, 2); end if;
      if v_dig !~ '^2[0-9]{9}$' then
        raise exception 'Teléfono del contacto de referencia inválido' using errcode = '22023';
      end if;
      return '+58' || v_dig;

    when 'address' then
      if length(v) > 400 then
        raise exception 'La dirección admite como mucho 400 caracteres' using errcode = '22023';
      end if;
      return v;

    when 'state', 'city', 'address_sector', 'address_street', 'address_building',
         'address_floor_apt', 'address_reference',
         'occupation', 'reference_name', 'reference_relationship' then
      if length(v) > 200 then
        raise exception 'Un dato del paciente admite como mucho 200 caracteres' using errcode = '22023';
      end if;
      return v;

    else
      raise exception 'Dato del paciente desconocido: %', p_key using errcode = '22023';
  end case;
end;
$$;

revoke all on function public.helios_patient_field(text, text) from public, anon, authenticated;

create or replace function public.helios_patient_input(p_patient jsonb, p_strict boolean)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $function$
declare
  v_out            jsonb := '{}'::jsonb;
  v_key            text;
  v_val            text;
  v_has_structured boolean := false;
  v_composed       text;
  v_keys           text[] := array[
    'first_name', 'last_name', 'birth_date', 'sex', 'phone', 'email',
    'state', 'city', 'address',
    'address_sector', 'address_street', 'address_building', 'address_floor_apt', 'address_reference',
    'occupation',
    'reference_name', 'reference_phone', 'reference_relationship'
  ];
begin
  foreach v_key in array v_keys loop
    if p_strict then
      v_val := public.helios_patient_field(v_key, p_patient->>v_key);
    else
      begin
        v_val := public.helios_patient_field(v_key, p_patient->>v_key);
      exception when others then
        v_val := null;
      end;
    end if;
    if v_val is not null then
      v_out := v_out || jsonb_build_object(v_key, v_val);
    end if;
  end loop;

  v_has_structured := (v_out ?| array[
    'address_sector', 'address_street', 'address_building', 'address_floor_apt', 'address_reference'
  ]);

  if v_has_structured then
    v_composed := public.helios_compose_patient_address(
      v_out->>'address_sector',
      v_out->>'address_street',
      v_out->>'address_building',
      v_out->>'address_floor_apt',
      v_out->>'address_reference'
    );
    if v_composed is not null then
      v_out := v_out || jsonb_build_object('address', left(v_composed, 400));
    end if;
  end if;

  if p_strict then
    if v_out->>'first_name' is null or v_out->>'last_name' is null then
      raise exception 'Faltan los nombres y apellidos del paciente' using errcode = '22023';
    end if;
    if v_out->>'birth_date' is null then
      raise exception 'Falta la fecha de nacimiento del paciente' using errcode = '22023';
    end if;
    if v_out->>'sex' is null then
      raise exception 'El sexo debe ser F o M' using errcode = '22023';
    end if;
    if v_out->>'phone' is null then
      raise exception 'Teléfono móvil inválido' using errcode = '22023';
    end if;
    if v_out->>'email' is null then
      raise exception 'Correo inválido' using errcode = '22023';
    end if;

    if v_has_structured then
      if v_out->>'state' is null or v_out->>'city' is null
         or v_out->>'address_sector' is null or v_out->>'address_street' is null
         or v_out->>'address_building' is null then
        raise exception 'Falta completar la dirección del paciente (estado, ciudad o municipio, urbanización o sector, calle o avenida y edificio o casa)'
          using errcode = '22023';
      end if;
    else
      if v_out->>'state' is null or v_out->>'address' is null then
        raise exception 'Falta la dirección del paciente (estado y dirección)' using errcode = '22023';
      end if;
    end if;

    -- El contacto de referencia ya no se pide (20261013000100): si viene,
    -- se valida y se guarda como antes.
    if v_out->>'reference_phone' = v_out->>'phone' then
      raise exception 'El teléfono del contacto de referencia tiene que ser distinto del del paciente'
        using errcode = '22023';
    end if;
  elsif v_out->>'reference_phone' = v_out->>'phone' then
    -- Para comparar con lo registrado: una referencia inválida no se propone.
    v_out := v_out - 'reference_phone';
  end if;

  return v_out;
end;
$function$;

revoke all on function public.helios_patient_input(jsonb, boolean) from public, anon, authenticated;

create or replace function public.bot_check_patient(p_phone text, p_patient jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_n   public.staff_whatsapp_numbers%rowtype := public.helios_bot_number(p_phone);
  v_out jsonb := '{}'::jsonb;
  v_key text;
begin
  foreach v_key in array array[
    'first_name', 'last_name', 'birth_date', 'sex', 'phone', 'email',
    'state', 'city', 'address',
    'address_sector', 'address_street', 'address_building', 'address_floor_apt', 'address_reference',
    'occupation'
  ] loop
    if nullif(btrim(coalesce(p_patient ->> v_key, '')), '') is not null then
      begin
        perform public.helios_patient_field(v_key, p_patient ->> v_key);
      exception when sqlstate '22023' then
        v_out := v_out || jsonb_build_object(v_key, sqlerrm);
      end;
    end if;
  end loop;
  return v_out;
end;
$$;

revoke all on function public.bot_check_patient(text, jsonb) from public, anon, authenticated;
grant execute on function public.bot_check_patient(text, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Alta de paciente en `create_patient_charge`
-- ---------------------------------------------------------------------------

create or replace function public.create_patient_charge(
  p_merchant_id      uuid,
  p_branch_id        uuid,
  p_patient          jsonb,
  p_amount           numeric,
  p_concept          text,
  p_beneficiary_name text,
  p_idempotency_key  text,
  p_currency         text default 'USD'
)
returns jsonb
language plpgsql
security definer
set search_path = public, ledger, audit, pg_temp
as $$
declare
  v_staff      uuid := auth.uid();
  v_key        text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_confirm    boolean := public.helios_patient_confirmation_required();
  v_canal      text := coalesce(nullif(current_setting('helios.canal', true), ''), 'panel');
  v_cur        text;
  v_fx         numeric;
  v_base_usd   numeric(18,4);
  v_existing   public.charges%rowtype;
  v_role       public.merchant_role;
  v_branch     uuid;
  v_concept    text;
  v_benef      text;
  v_doc        text;
  v_in         jsonb;
  v_profile    public.profiles%rowtype;
  v_new        boolean := false;
  v_changes    jsonb := '{}'::jsonb;
  v_field      text;
  v_actual     text;
  v_limit      numeric(18,4);
  v_used       numeric(18,4);
  v_avail      numeric(18,4);
  v_min        numeric := public.helios_min_charge_usd();
  v_terms      public.merchant_terms%rowtype;
  v_amt        jsonb;
  v_b          jsonb;
  v_bc         jsonb;
  v_bdate      date;
  v_charge     public.charges%rowtype;
  v_commission numeric(18,4);
  v_over_msg   text;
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

  -- 1. Idempotencia. El doble clic y la recarga devuelven el mismo
  --    financiamiento sin tocar nada. Serializado por clave.
  perform pg_advisory_xact_lock(hashtextextended('create_patient_charge:' || v_key, 0));

  select * into v_existing from public.charges where idempotency_key = v_key;
  if found then
    if v_existing.merchant_id = p_merchant_id and public.helios_staff_role_in(p_merchant_id) is not null then
      return public.helios_charge_for_staff(v_existing.id);
    end if;
    raise exception 'Esa clave de idempotencia ya se usó en otra orden' using errcode = '22023';
  end if;

  -- 2. Autorización. Gerente: cualquier sede de su clínica (sin sede, la
  --    principal). Secretaria: solo la suya.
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

  if v_role = 'gerente' then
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
grant execute on function public.create_patient_charge(uuid, uuid, jsonb, numeric, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Ficha del paciente y edición en el superadmin
-- ---------------------------------------------------------------------------

create or replace function public.helios_patient_datos(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'document', p.document_number,
    'document_key', p.document_key,
    'first_name', p.first_name,
    'last_name', p.last_name,
    'full_name', p.full_name,
    'birth_date', p.birth_date,
    'age', case when p.birth_date is not null then
             extract(year from age(public.helios_business_date(now())::timestamp,
                                   p.birth_date::timestamp))::integer end,
    'sex', p.sex,
    'phone_e164', p.phone_e164,
    'email', p.email,
    'email_invalid_at', p.email_invalid_at,
    'state', p.state,
    'city', p.city,
    'address', p.address,
    'address_sector', p.address_sector,
    'address_street', p.address_street,
    'address_building', p.address_building,
    'address_floor_apt', p.address_floor_apt,
    'address_reference', p.address_reference,
    'occupation', p.occupation,
    'reference_name', p.reference_name,
    'reference_phone', p.reference_phone,
    'reference_relationship', p.reference_relationship,
    'registered_by', p.registered_by,
    'registered_by_name', public.helios_staff_name(p.registered_by),
    'registered_merchant_id', p.registered_merchant_id,
    'registered_merchant_name', (select m.name from public.merchants m where m.id = p.registered_merchant_id),
    'created_at', p.created_at,
    'pending_change_requests', (
      select count(*)::integer from public.profile_change_requests r
      where r.profile_id = p.id and r.status = 'pendiente')
  )
  from public.profiles p
  where p.id = p_user_id;
$$;

revoke all on function public.helios_patient_datos(uuid) from public, anon, authenticated;

create or replace function public.helios_apply_patient_fields(
  p_profile_id uuid,
  p_fields     jsonb,
  p_allowed    text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_p        public.profiles%rowtype;
  v_key      text;
  v_col      text;
  v_val      text;
  v_antes    text;
  v_patch    jsonb := '{}'::jsonb;
  v_changes  jsonb := '{}'::jsonb;
  v_phone    text;
  v_ref      text;
  v_composed text;
begin
  if p_fields is null or jsonb_typeof(p_fields) <> 'object' or p_fields = '{}'::jsonb then
    raise exception 'No hay datos que cambiar' using errcode = '22023';
  end if;

  select * into v_p from public.profiles where id = p_profile_id;
  if not found then
    raise exception 'Paciente no encontrado' using errcode = 'P0002';
  end if;

  for v_key in select jsonb_object_keys(p_fields) loop
    if not (v_key = any (p_allowed)) then
      raise exception 'Ese dato no se puede cambiar aquí: %', v_key using errcode = '22023';
    end if;

    v_val := public.helios_patient_field(v_key, p_fields->>v_key);

    if v_val is null and v_key in ('first_name', 'last_name', 'birth_date', 'sex', 'phone', 'email') then
      raise exception 'El dato % es obligatorio y no se puede borrar', v_key using errcode = '22023';
    end if;

    v_col   := case when v_key = 'phone' then 'phone_e164' else v_key end;
    v_antes := to_jsonb(v_p) ->> v_col;

    if v_antes is distinct from v_val then
      v_patch   := v_patch || jsonb_build_object(v_col, v_val);
      v_changes := v_changes || jsonb_build_object(v_key,
                     jsonb_build_object('antes', v_antes, 'despues', v_val));
    end if;
  end loop;

  v_phone := coalesce(v_patch->>'phone_e164', v_p.phone_e164);
  v_ref   := case when v_patch ? 'reference_phone' then v_patch->>'reference_phone' else v_p.reference_phone end;
  if v_ref is not null and v_ref = v_phone then
    raise exception 'El teléfono del contacto de referencia tiene que ser distinto del del paciente'
      using errcode = '22023';
  end if;

  -- NUEVO (20261130150000): solo cuando el teléfono cambia. Sin decir de qué
  -- clínica es el número: este mensaje lo puede ver una clínica.
  if v_patch ? 'phone_e164' and exists (
    select 1 from public.staff_whatsapp_numbers n
    where n.phone_e164 = v_patch->>'phone_e164' and n.revoked_at is null
  ) then
    raise exception 'Ese teléfono es el número del bot de WhatsApp de una clínica y no puede ser también el de un paciente. Revisa el número'
      using errcode = '22023';
  end if;

  if v_patch = '{}'::jsonb then
    return v_changes;
  end if;

  -- Si cambia algún campo desglosado de la dirección y no se tocó `address`
  -- a mano, recomponer `address` para mantenerla sincronizada.
  if (v_patch ?| array['address_sector', 'address_street', 'address_building', 'address_floor_apt', 'address_reference'])
     and not (p_fields ? 'address') then
    v_composed := public.helios_compose_patient_address(
      case when v_patch ? 'address_sector'    then v_patch->>'address_sector'    else v_p.address_sector end,
      case when v_patch ? 'address_street'    then v_patch->>'address_street'    else v_p.address_street end,
      case when v_patch ? 'address_building'  then v_patch->>'address_building'  else v_p.address_building end,
      case when v_patch ? 'address_floor_apt' then v_patch->>'address_floor_apt' else v_p.address_floor_apt end,
      case when v_patch ? 'address_reference' then v_patch->>'address_reference' else v_p.address_reference end
    );
    if v_composed is not null then
      v_patch := v_patch || jsonb_build_object('address', left(v_composed, 400));
    end if;
  end if;

  update public.profiles set
    first_name  = case when v_patch ? 'first_name' then v_patch->>'first_name' else first_name end,
    last_name   = case when v_patch ? 'last_name'  then v_patch->>'last_name'  else last_name end,
    full_name   = case when v_patch ?| array['first_name', 'last_name']
                       then concat_ws(' ',
                              case when v_patch ? 'first_name' then v_patch->>'first_name' else first_name end,
                              case when v_patch ? 'last_name'  then v_patch->>'last_name'  else last_name end)
                       else full_name end,
    birth_date  = case when v_patch ? 'birth_date' then (v_patch->>'birth_date')::date else birth_date end,
    sex         = case when v_patch ? 'sex'        then v_patch->>'sex'        else sex end,
    phone_e164  = case when v_patch ? 'phone_e164' then v_patch->>'phone_e164' else phone_e164 end,
    email       = case when v_patch ? 'email'      then v_patch->>'email'      else email end,
    -- Un correo nuevo merece otra oportunidad.
    email_invalid_at = case when v_patch ? 'email' then null else email_invalid_at end,
    state       = case when v_patch ? 'state'      then v_patch->>'state'      else state end,
    city        = case when v_patch ? 'city'       then v_patch->>'city'       else city end,
    address     = case when v_patch ? 'address'    then v_patch->>'address'    else address end,
    address_sector    = case when v_patch ? 'address_sector'    then v_patch->>'address_sector'    else address_sector end,
    address_street    = case when v_patch ? 'address_street'    then v_patch->>'address_street'    else address_street end,
    address_building  = case when v_patch ? 'address_building'  then v_patch->>'address_building'  else address_building end,
    address_floor_apt = case when v_patch ? 'address_floor_apt' then v_patch->>'address_floor_apt' else address_floor_apt end,
    address_reference = case when v_patch ? 'address_reference' then v_patch->>'address_reference' else address_reference end,
    occupation  = case when v_patch ? 'occupation' then v_patch->>'occupation' else occupation end,
    reference_name = case when v_patch ? 'reference_name' then v_patch->>'reference_name' else reference_name end,
    reference_phone = case when v_patch ? 'reference_phone' then v_patch->>'reference_phone' else reference_phone end,
    reference_relationship = case when v_patch ? 'reference_relationship'
                                  then v_patch->>'reference_relationship' else reference_relationship end
  where id = p_profile_id;

  return v_changes;
end;
$function$;

revoke all on function public.helios_apply_patient_fields(uuid, jsonb, text[]) from public, anon, authenticated;

create or replace function public.admin_update_patient_contact(p_user uuid, p jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor   uuid := auth.uid();
  v_reason  text := nullif(btrim(coalesce(p_reason, '')), '');
  v_changes jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  if v_reason is null or length(v_reason) < 3 then
    raise exception 'Escribe el motivo del cambio' using errcode = '22023';
  end if;

  perform 1 from public.profiles where id = p_user for update;
  if not found then
    raise exception 'Paciente no encontrado' using errcode = 'P0002';
  end if;

  v_changes := public.helios_apply_patient_fields(p_user, p, array[
    'phone', 'email', 'state', 'city', 'address',
    'address_sector', 'address_street', 'address_building', 'address_floor_apt', 'address_reference',
    'occupation',
    'reference_name', 'reference_phone', 'reference_relationship']);

  perform audit.log(v_actor, 'patient.contact_updated', p_user, jsonb_build_object(
    'changes', v_changes,
    'note', v_reason
  ));

  return jsonb_build_object(
    'ok', true,
    'changes', v_changes,
    'datos', public.helios_patient_datos(p_user)
  );
end;
$$;

revoke all on function public.admin_update_patient_contact(uuid, jsonb, text) from public, anon;
grant execute on function public.admin_update_patient_contact(uuid, jsonb, text) to authenticated;

create or replace function public.admin_resolve_profile_change(
  p_id      uuid,
  p_approve boolean,
  p_note    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor   uuid := auth.uid();
  v_req     public.profile_change_requests%rowtype;
  v_patch   jsonb := '{}'::jsonb;
  v_key     text;
  v_changes jsonb := '{}'::jsonb;
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  if p_approve is null then
    raise exception 'Indica si se aprueba o se rechaza' using errcode = '22023';
  end if;

  select * into v_req from public.profile_change_requests where id = p_id for update;
  if not found then
    raise exception 'No existe esa propuesta' using errcode = 'P0002';
  end if;

  if v_req.status <> 'pendiente' then
    raise exception 'Esta propuesta ya se revisó' using errcode = '22023';
  end if;

  if p_approve then
    perform 1 from public.profiles where id = v_req.profile_id for update;

    for v_key in select jsonb_object_keys(v_req.field_changes) loop
      v_patch := v_patch || jsonb_build_object(v_key, v_req.field_changes->v_key->>'propuesto');
    end loop;

    v_changes := public.helios_apply_patient_fields(v_req.profile_id, v_patch, array[
      'first_name', 'last_name', 'birth_date', 'sex', 'phone', 'email',
      'state', 'city', 'address',
      'address_sector', 'address_street', 'address_building', 'address_floor_apt', 'address_reference',
      'occupation',
      'reference_name', 'reference_phone', 'reference_relationship']);
  end if;

  update public.profile_change_requests
     set status      = case when p_approve then 'aprobado' else 'rechazado' end,
         reviewed_by = v_actor,
         reviewed_at = now(),
         note        = v_note
   where id = p_id;

  perform audit.log(v_actor,
    case when p_approve then 'patient.change_request_approved' else 'patient.change_request_rejected' end,
    v_req.profile_id,
    jsonb_build_object('request_id', p_id, 'merchant_id', v_req.merchant_id,
                       'proposed', v_req.field_changes, 'changes', v_changes, 'note', v_note));

  return jsonb_build_object(
    'ok', true,
    'id', p_id,
    'status', case when p_approve then 'aprobado' else 'rechazado' end,
    'changes', v_changes
  );
end;
$$;

revoke all on function public.admin_resolve_profile_change(uuid, boolean, text) from public, anon;
grant execute on function public.admin_resolve_profile_change(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Comprobación rápida de la migración
-- ---------------------------------------------------------------------------

do $$
declare
  v_in jsonb;
begin
  v_in := public.helios_patient_input(jsonb_build_object(
    'first_name', 'Ana', 'last_name', 'Prueba', 'birth_date', '1990-04-12', 'sex', 'F',
    'phone', '04141234567', 'email', 'ana@prueba.com',
    'state', 'Miranda', 'city', 'Chacao',
    'address_sector', 'Los Palos Grandes',
    'address_street', 'Av. Francisco de Miranda',
    'address_building', 'Res. Parque del Este',
    'address_floor_apt', 'Piso 4, Apto 4-B',
    'address_reference', 'Frente a la panadería'
  ), true);

  if v_in->>'address' <> 'Los Palos Grandes, Av. Francisco de Miranda, Res. Parque del Este, Piso 4, Apto 4-B (Ref: Frente a la panadería)' then
    raise exception 'La dirección compuesta no cuadra: %', v_in->>'address';
  end if;

  -- Compatibilidad hacia atrás: alta vieja con solo state + address sigue pasando.
  perform public.helios_patient_input(jsonb_build_object(
    'first_name', 'Ana', 'last_name', 'Prueba', 'birth_date', '1990-04-12', 'sex', 'F',
    'phone', '04141234567', 'email', 'ana@prueba.com',
    'state', 'Distrito Capital', 'address', 'Los Palos Grandes, calle 4'
  ), true);
end
$$;
