-- ═══════════════════════════════════════════════════════════════════════════
-- Helios — El capacitador en Centros Médicos
--
-- Da al rol `capacitador` los mismos permisos en el módulo de Centros Médicos
-- que ya tiene en el de Médicos (`20261102130100_lo_que_puede_el_capacitador`
-- y `20261102230000_el_capacitador_edita_el_perfil_del_medico`):
--
--   1. Puede crear centros médicos (`admin_create_medical_center`, incluida
--      su cuenta de pago inicial durante el alta).
--   2. Puede editar el perfil de un centro médico (`admin_update_medical_center`)
--      y asignar, cambiar o desvincular el centro médico de un especialista
--      (`admin_set_merchant_medical_center`).
--   3. Puede darle el primer acceso al panel a un centro médico que todavía
--      no tiene personal activo (`center_staff_add` + `center_staff_send_welcome`)
--      mediante `helios_assert_alta_de_personal_centro`, espejo exacto de
--      `helios_assert_alta_de_personal`.
--   4. Sigue estrictamente bloqueado de dinero, pagos, cambios de cuenta de
--      pago posterior al alta, cambios de estado/prueba y gestión de personal
--      ya creado (`admin_set_medical_center_status`, `admin_set_medical_center_test`,
--      `admin_set_medical_center_payout_account`, `center_staff_list`,
--      `center_staff_update`, `center_staff_set_password`, `center_staff_remove`,
--      y agregar un segundo usuario cuando ya existe personal activo).
-- ═══════════════════════════════════════════════════════════════════════════

-- ---------------------------------------------------------------------------
-- 1. Guardia para el primer acceso del centro médico
-- ---------------------------------------------------------------------------

/**
 * El acceso inicial del centro médico. Al capacitador le permite crear el
 * primer usuario de un centro (`p_user_id` null, sin personal activo) y
 * enviarle la bienvenida (si no es cuenta del equipo de Helios); a los demás,
 * lo de siempre (`helios_assert_center_staff_manager`).
 */
create or replace function public.helios_assert_alta_de_personal_centro(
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
  if not coalesce(public.is_platform_admin(), false)
     and coalesce(public.helios_es_del_equipo(array['capacitador']::public.platform_role[]), false) then
    if p_user_id is null then
      if exists (
        select 1 from public.medical_center_users
        where medical_center_id = p_center_id and is_active
      ) then
        raise exception 'Este centro médico ya tiene su acceso: su personal lo maneja su administrador o un super admin'
          using errcode = '42501';
      end if;
    elsif exists (
      select 1 from public.platform_admins
      where user_id = p_user_id and is_active
    ) then
      raise exception 'Esa cuenta es del equipo de Helios: solo ellos pueden cambiarla'
        using errcode = '42501';
    end if;
    return;
  end if;

  perform public.helios_assert_center_staff_manager(p_center_id, p_user_id);
end;
$$;

revoke all on function public.helios_assert_alta_de_personal_centro(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Alta, edición de perfil y asignación de centro a médicos
-- ---------------------------------------------------------------------------

create or replace function public.admin_create_medical_center(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor    uuid := public.helios_assert_puede_afiliar('crear centros médicos');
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
  v_actor   uuid := public.helios_assert_puede_afiliar('editar un centro médico');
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
  v_actor      uuid := public.helios_assert_puede_afiliar('asignar el centro médico de una clínica');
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

-- ---------------------------------------------------------------------------
-- 3. Primer acceso del centro y su bienvenida
-- ---------------------------------------------------------------------------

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
  perform public.helios_assert_alta_de_personal_centro(p_center_id);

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
  perform public.helios_assert_alta_de_personal_centro(p_center_id, p_user_id);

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
