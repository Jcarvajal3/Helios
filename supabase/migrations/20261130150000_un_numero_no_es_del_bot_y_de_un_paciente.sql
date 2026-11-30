-- ============================================================================
-- Un número no es a la vez del bot de una clínica y de un paciente
--
-- El webhook atiende como personal a todo número activo en
-- staff_whatsapp_numbers, antes que al bot del paciente (index.ts, paso 4).
-- El 2026-11-13 el teléfono de una paciente quedó registrado como número del
-- bot de su médica: al tocar «Hablar con alguien» en un recordatorio de
-- cuota, el bot la saludó como la médica y le abrió el menú de la clínica.
--
-- Pasó en dos pasos: primero se registró el número del bot (el paciente aún
-- tenía su teléfono mal escrito) y cinco minutos después se corrigió el
-- teléfono del paciente. Por eso se cuida en los dos sentidos:
--
--  1. admin_set_staff_whatsapp rechaza el teléfono de un paciente.
--  2. helios_apply_patient_fields (admin_update_patient_contact y las
--     solicitudes de cambio) rechaza poner a un paciente un número activo del
--     bot. El mensaje no dice de qué clínica es: lo puede ver una clínica.
--
-- Lo que ya coincide hoy (el número de prueba de Javier) no se toca: el
-- registro repetido de la misma persona sigue devolviendo su fila, y al
-- paciente solo se le revisa el teléfono cuando cambia.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_set_staff_whatsapp(p_user_id uuid, p_merchant_id uuid, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'audit', 'pg_temp'
AS $function$
declare
  v_me    uuid := public.helios_assert_puede_afiliar('registrar números del bot');
  v_phone text := public.helios_normalize_ve_mobile(p_phone);
  v_otro  public.staff_whatsapp_numbers%rowtype;
  v_row   public.staff_whatsapp_numbers%rowtype;
  v_paciente text;
begin

  if not exists (
    select 1 from public.merchant_users mu
    where mu.user_id = p_user_id and mu.merchant_id = p_merchant_id and mu.is_active
      and mu.role in ('gerente', 'cajero')
  ) then
    raise exception 'Esa persona no es personal activo de esa clínica' using errcode = '22023';
  end if;

  -- NUEVO (20261102130100): el capacitador registra el número al dar el
  -- acceso, no después.
  if not exists (select 1 from public.platform_admins
                 where user_id = v_me and is_active and role = 'super_admin')
     and not exists (
       select 1 from public.merchant_users mu
       where mu.user_id = p_user_id and mu.merchant_id = p_merchant_id and mu.is_active
         and mu.created_at > now() - interval '1 day'
     ) then
    raise exception 'El número del bot de alguien que ya tenía acceso lo registra un super admin'
      using errcode = '42501';
  end if;

  if v_phone is null then
    raise exception 'Teléfono móvil inválido' using errcode = '22023';
  end if;

  select * into v_otro from public.staff_whatsapp_numbers
  where phone_e164 = v_phone and revoked_at is null;
  if found then
    if v_otro.user_id = p_user_id and v_otro.merchant_id = p_merchant_id then
      return public.helios_staff_whatsapp_row(v_otro);
    end if;
    raise exception 'Ese número ya está registrado para %', coalesce(public.helios_staff_name(v_otro.user_id), 'otra persona')
      using errcode = '22023';
  end if;

  -- NUEVO (20261130150000): el bot atiende ese número como personal y el
  -- paciente se queda sin su bot. Solo lo ven el super admin y el capacitador.
  select p.full_name into v_paciente from public.profiles p
  where p.phone_e164 = v_phone order by p.created_at desc limit 1;
  if found then
    raise exception 'Ese número es el teléfono de un paciente (%). Un número no puede ser del bot de la clínica y de un paciente a la vez: revisa que sea el de esta persona',
      coalesce(nullif(btrim(v_paciente), ''), 'sin nombre')
      using errcode = '22023';
  end if;

  update public.staff_whatsapp_numbers
     set revoked_at = now(), revoked_by = v_me, revoke_reason = 'Cambio de número'
   where user_id = p_user_id and revoked_at is null;

  insert into public.staff_whatsapp_numbers (phone_e164, user_id, merchant_id, created_by)
  values (v_phone, p_user_id, p_merchant_id, v_me)
  returning * into v_row;

  perform audit.log(v_me, 'staff.whatsapp_set', p_user_id, jsonb_build_object(
    'merchant_id', p_merchant_id, 'phone_e164', v_phone, 'number_id', v_row.id));

  return public.helios_staff_whatsapp_row(v_row);
end;
$function$

;

CREATE OR REPLACE FUNCTION public.helios_apply_patient_fields(p_profile_id uuid, p_fields jsonb, p_allowed text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    occupation  = case when v_patch ? 'occupation' then v_patch->>'occupation' else occupation end,
    reference_name = case when v_patch ? 'reference_name' then v_patch->>'reference_name' else reference_name end,
    reference_phone = case when v_patch ? 'reference_phone' then v_patch->>'reference_phone' else reference_phone end,
    reference_relationship = case when v_patch ? 'reference_relationship'
                                  then v_patch->>'reference_relationship' else reference_relationship end
  where id = p_profile_id;

  return v_changes;
end;
$function$

;
