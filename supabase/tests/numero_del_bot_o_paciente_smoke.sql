-- ============================================================================
-- Helios — Un número no es a la vez del bot de una clínica y de un paciente
-- (20261130150000)
--
--   bash supabase/tests/run.sh numero_del_bot_o_paciente_smoke
--
--  1. admin_set_staff_whatsapp rechaza el teléfono de un paciente.
--  2. admin_update_patient_contact rechaza poner a un paciente un número
--     activo del bot, sin decir de qué clínica es.
--  3. Con el número del bot revocado, el cambio pasa.
--  4. Lo que ya coincide no se rompe: registrar otra vez a la misma persona
--     devuelve su fila, y cambiar otro dato del paciente no revisa el teléfono.
-- ============================================================================

begin;

-- @ayudas

do $$
declare
  v_admin   uuid;
  v_medica  uuid := gen_random_uuid();
  v_m       uuid;
  v_pac     uuid := gen_random_uuid();
  v_pac2    uuid := gen_random_uuid();
  v_j       jsonb;
  v_num     uuid;
  v_failed  boolean;
  v_err     text;
begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, raw_user_meta_data)
  values (v_medica, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'nb-medica@prueba.helios.test', now(), now(), '{"full_name":"Dra. Prueba Bot"}');

  insert into public.profiles (id, phone_e164, full_name) values
    (v_pac,  '+584169997701', 'Paciente Uno Prueba'),
    (v_pac2, '+584169997703', 'Paciente Dos Prueba');

  v_admin := pg_temp.prueba_admin();
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated')::text, true);
  v_m := (public.admin_create_merchant('Consultorio Número Bot', null, 'J-400000091', 'consultorio')).id;
  reset role;

  insert into public.merchant_users (user_id, merchant_id, branch_id, role)
  values (v_medica, v_m, (select id from public.merchant_branches where merchant_id = v_m and is_default), 'gerente');

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated')::text, true);

  -- 1. El teléfono de un paciente no se registra como número del bot.
  v_failed := false;
  begin
    perform public.admin_set_staff_whatsapp(v_medica, v_m, '0416-999-7701');
  exception when sqlstate '22023' then
    v_failed := true;
    get stacked diagnostics v_err = message_text;
  end;
  if not v_failed or v_err not like 'Ese número es el teléfono de un paciente (Paciente Uno Prueba)%' then
    raise exception 'FALLO 1: el teléfono de un paciente entró como número del bot (%)', v_err;
  end if;
  reset role;
  if exists (select 1 from public.staff_whatsapp_numbers where phone_e164 = '+584169997701') then
    raise exception 'FALLO 1: quedó una fila del número rechazado';
  end if;
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated')::text, true);

  -- 2. Un número del bot no se le pone a un paciente.
  v_j := public.admin_set_staff_whatsapp(v_medica, v_m, '0416-999-7702');
  v_num := (v_j->>'id')::uuid;

  v_failed := false;
  begin
    perform public.admin_update_patient_contact(v_pac2, '{"phone":"0416-999-7702"}', 'Corrección de prueba');
  exception when sqlstate '22023' then
    v_failed := true;
    get stacked diagnostics v_err = message_text;
  end;
  if not v_failed or v_err not like 'Ese teléfono es el número del bot de WhatsApp de una clínica%'
     or v_err like '%Consultorio%' or v_err like '%Prueba Bot%' then
    raise exception 'FALLO 2: el número del bot entró como teléfono del paciente (%)', v_err;
  end if;
  reset role;
  if (select phone_e164 from public.profiles where id = v_pac2) <> '+584169997703' then
    raise exception 'FALLO 2: el teléfono del paciente cambió';
  end if;
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated')::text, true);

  -- 3. Revocado el número del bot, el cambio pasa.
  perform public.admin_revoke_staff_whatsapp(v_num, 'Prueba');
  perform public.admin_update_patient_contact(v_pac2, '{"phone":"0416-999-7702"}', 'Corrección de prueba');
  reset role;
  if (select phone_e164 from public.profiles where id = v_pac2) <> '+584169997702' then
    raise exception 'FALLO 3: con el número revocado no cambió el teléfono del paciente';
  end if;

  -- 4. Lo que ya coincide (como el número de prueba de Javier) no se rompe.
  insert into public.staff_whatsapp_numbers (phone_e164, user_id, merchant_id, created_by)
  values ('+584169997701', v_medica, v_m, v_admin)
  returning id into v_num;
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated')::text, true);

  if (public.admin_set_staff_whatsapp(v_medica, v_m, '0416-999-7701'))->>'id' <> v_num::text then
    raise exception 'FALLO 4: registrar otra vez a la misma persona no devolvió su fila';
  end if;
  perform public.admin_update_patient_contact(v_pac, '{"city":"Valencia"}', 'Llamó el paciente');
  perform public.admin_update_patient_contact(v_pac, '{"phone":"0416-999-7701"}', 'Mismo número');

  reset role;
  raise notice 'numero_del_bot_o_paciente_smoke: OK';
end $$;

set constraints all immediate;
rollback;
