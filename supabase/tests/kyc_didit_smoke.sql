-- ============================================================================
-- Helios — Prueba de humo de verificación de identidad con Didit
--
--   POR_LANZAR=1 bash supabase/tests/run.sh kyc_didit_smoke
--
-- Cubre los 9 escenarios del flujo Didit KYC:
--   1. Paciente existente exento (`kyc_required = false`): confirma directo.
--   2. Paciente demo salta Didit y `helios_demo_reset` limpia tabla y rutas.
--   3. Paciente nuevo pide KYC + botón CTA URL (`cta_url`) + reutilización.
--   4. Imagen despistada en WhatsApp mientras espera KYC: recuerda enlace sin lector.
--   5. Cédula distinta bloquea + alerta alta (`kyc_cedula_no_coincide`).
--   6. Reintento + `Approved` con inicial 50% + acuse antes + 2.ª orden confirma directo.
--   7. `In Review` aprueba + alerta media (`kyc_en_revision`) + revisión (y nombre distinto).
--   8. `store_images` + `admin_patient_id_photo` (semáforos 75/55) + `admin_open_patient_id_photo` + privacidad clínica.
--   9. Límite 3 intentos (`error_proveedor` no cuenta, `Abandoned`, `Declined`, `menor_de_edad`) + `claim_sync` throttle 10 s.
--
-- Nada llama a la red: los mensajes quedan en `outbound_messages` y todo se
-- deshace con el `rollback;` final.
-- ============================================================================

begin;

-- @ayudas

do $$
declare
  v_admin     uuid;
  v_cajero    uuid := gen_random_uuid();
  v_m         uuid;
  v_bdate     date := public.helios_business_date(now());
  v_base      jsonb;
  v_j         jsonb;
  v_payload   jsonb;
  v_msg       public.outbound_messages%rowtype;
  v_row       record;
  v_p_exist   uuid := gen_random_uuid();
  v_c_exist   uuid;
  v_demo      uuid;
  v_c_demo    uuid;
  v_p1        uuid;
  v_c1        uuid;
  v_c1b       uuid;
  v_k1        uuid;
  v_k2        uuid;
  v_k_tmp     uuid;
  v_p2        uuid;
  v_c2        uuid;
  v_k3        uuid;
  v_p3        uuid;
  v_c3        uuid;
  v_k_err     uuid;
  v_k_lim1    uuid;
  v_k_lim2    uuid;
  v_k_lim3    uuid;
  v_p4        uuid;
  v_c4        uuid;
  v_k4        uuid;
  v_p5        uuid;
  v_c5        uuid;
  v_k5        uuid;
  v_alert_key text;
  v_failed    boolean;
begin
  -- =========================================================================
  -- Preparación
  -- =========================================================================
  update public.platform_maintenance set is_active = false;
  update public.platform_contact set whatsapp_number = '+584140001122';

  insert into public.business_parameters (key, value, effective_from, note) values
    ('patient_confirmation_required', 1, v_bdate, 'prueba'),
    ('down_payment_pct', 0, v_bdate, 'prueba'),
    ('kyc_max_attempts_per_charge', 3, v_bdate, 'prueba')
  on conflict (key, effective_from) do update set value = excluded.value;

  perform public.record_fx_rate(100, v_bdate, 'BCV');
  insert into public.payment_destinations (bank_name, rif, phone, holder_name, method, is_active)
  values ('BNC', 'J-50496786-6', '0412-1714930', 'Quarto Latam, C.A.', 'pago_movil', true);

  if not public.helios_whatsapp_api_ready() then
    perform vault.create_secret('prueba', 'd360_api_key');
    perform vault.create_secret('https://waba-sandbox.360dialog.io/v1', 'd360_base_url');
  end if;

  insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at, raw_user_meta_data)
  values (v_cajero, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'kyc-' || v_cajero || '@prueba.helios.test', now(), now(), now(), '{"full_name":"Ana Secretaria"}');

  v_admin := pg_temp.prueba_admin();
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_m := (public.admin_create_merchant('Consultorio Didit', null, 'J-400000199', 'consultorio')).id;
  reset role;

  insert into public.merchant_users (user_id, merchant_id, branch_id, role)
  values (v_cajero, v_m, (select id from public.merchant_branches where merchant_id = v_m and is_default), 'cajero');

  v_base := jsonb_build_object(
    'first_name', 'José', 'last_name', 'Pérez',
    'birth_date', (v_bdate - interval '30 years')::date,
    'sex', 'M', 'email', 'kyc.jose@prueba.helios.test',
    'state', 'Miranda', 'city', 'Caracas', 'address', 'Los Palos Grandes',
    'reference_name', 'María Pérez', 'reference_phone', '02125551234', 'reference_relationship', 'Madre');

  -- =========================================================================
  -- 1. Paciente existente exento (`kyc_required = false`)
  -- =========================================================================
  insert into public.profiles (
    id, document_number, first_name, last_name, full_name, birth_date, sex,
    phone_e164, email, state, city, address, kyc_required
  ) values (
    v_p_exist, 'V20100000', 'Carlos', 'Mendoza', 'Carlos Mendoza', (v_bdate - interval '32 years')::date, 'M',
    '+584141000000', 'carlos.exento@prueba.helios.test', 'Miranda', 'Caracas', 'Altamira', false
  );
  insert into public.whatsapp_contacts (phone_e164, last_inbound_at)
  values ('+584141000000', now())
  on conflict (phone_e164) do update set last_inbound_at = now();

  if public.helios_patient_needs_kyc(v_p_exist) or public.helios_patient_needs_id_photo(v_p_exist) then
    raise exception '1. Un paciente existente con kyc_required = false está exento de KYC';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V20100000');
  v_c_exist := (public.create_patient_charge(v_m, null, jsonb_build_object('document', 'V20100000'),
                  40, 'Consulta', null, 'kyc-exento-1')->>'id')::uuid;
  reset role;

  v_j := public.helios_patient_decision(v_c_exist, 'si', '584141000000', 'wamid.kyc.exento.si');
  if v_j->>'status' <> 'confirmed'
     or exists (select 1 from public.patient_kyc_verifications where profile_id = v_p_exist) then
    raise exception '1. Un paciente existente exento debía confirmar directo sin Didit: %', v_j;
  end if;
  raise notice 'TEST KYC 1 OK — paciente existente exento';

  -- =========================================================================
  -- 2. Paciente demo salta Didit + `helios_demo_reset` limpia
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.admin_add_demo_phone('0412 999 0201', 'Demo KYC');
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V99000201');
  v_c_demo := (public.create_patient_charge(v_m, null,
                 v_base || jsonb_build_object('document', 'V99000201', 'phone', '04129990201'),
                 30, 'Demo', null, 'kyc-demo-1')->>'id')::uuid;
  reset role;
  select user_id into v_demo from public.charges where id = v_c_demo;

  insert into public.whatsapp_contacts (phone_e164, last_inbound_at)
  values ('+584129990201', now())
  on conflict (phone_e164) do update set last_inbound_at = now();

  if public.helios_patient_needs_kyc(v_demo) or public.helios_patient_needs_id_photo(v_demo) then
    raise exception '2. Un paciente demo no necesita Didit aunque nazca con kyc_required = true';
  end if;

  v_j := public.helios_patient_decision(v_c_demo, 'si', '584129990201', 'wamid.kyc.demo.si');
  if v_j->>'status' <> 'confirmed'
     or exists (select 1 from public.patient_kyc_verifications where profile_id = v_demo) then
    raise exception '2. El paciente demo debía confirmar directo sin crear sesión Didit: %', v_j;
  end if;

  -- Si hubiera filas de verificación e imágenes de un demo, el reset las limpia y encola rutas.
  insert into public.patient_kyc_verifications (
    profile_id, charge_id, status, didit_session_id, front_image_path, front_stored_at, selfie_image_path, selfie_stored_at
  ) values (
    v_demo, v_c_demo, 'aprobado', 'didit-demo-clean',
    v_demo || '/front.jpg', now(), v_demo || '/selfie.jpg', now()
  );

  v_j := public.helios_demo_reset('+584129990201', v_admin);
  if (v_j->>'borrados')::integer <> 1
     or exists (select 1 from public.profiles where id = v_demo)
     or exists (select 1 from public.patient_kyc_verifications where profile_id = v_demo)
     or not exists (select 1 from public.patient_id_photo_removals where storage_path = v_demo || '/front.jpg')
     or not exists (select 1 from public.patient_id_photo_removals where storage_path = v_demo || '/selfie.jpg') then
    raise exception '2. El reset debía borrar verificaciones KYC demo y encolar sus imágenes: %', v_j;
  end if;
  raise notice 'TEST KYC 2 OK — demo salta Didit y el reset limpia';

  -- =========================================================================
  -- 3. Paciente nuevo pide KYC + CTA URL + reutilización
  -- =========================================================================
  -- Activamos la inicial del 50% para esta orden (Escenario 6 la confirma).
  update public.business_parameters set value = 50
   where key = 'down_payment_pct' and effective_from = v_bdate;

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V20100001');
  v_c1 := (public.create_patient_charge(v_m, null,
             v_base || jsonb_build_object('document', 'V20100001', 'phone', '04141000001'),
             100, 'Consulta Didit', null, 'kyc-p1-1')->>'id')::uuid;
  reset role;
  select user_id into v_p1 from public.charges where id = v_c1;

  insert into public.whatsapp_contacts (phone_e164, last_inbound_at)
  values ('+584141000001', now())
  on conflict (phone_e164) do update set last_inbound_at = now();

  if not (select kyc_required from public.profiles where id = v_p1)
     or not public.helios_patient_needs_kyc(v_p1)
     or not public.helios_patient_needs_id_photo(v_p1) then
    raise exception '3. Un paciente nuevo debe nacer con kyc_required = true y necesitar KYC';
  end if;

  v_j := public.helios_patient_decision(v_c1, 'si', '584141000001', 'wamid.kyc.p1.si.1');
  v_k1 := (v_j->>'verification_id')::uuid;
  if not (v_j->>'ok')::boolean or v_j->>'status' <> 'pending' or v_j->>'reason' <> 'pide_kyc'
     or not (v_j->>'needs_provider_session')::boolean or (v_j->>'attempt')::integer <> 1
     or (select kyc_requested_at from public.charges where id = v_c1) is null
     or (select answered_at from public.charges where id = v_c1) is not null
     or (select status from public.patient_kyc_verifications where id = v_k1) <> 'creando' then
    raise exception '3. El «Sí» del paciente nuevo debía pedir KYC en estado creando: %', v_j;
  end if;

  -- Un segundo «Sí» antes de que Didit devuelva la URL reutiliza la fila `creando`.
  v_j := public.helios_patient_decision(v_c1, 'si', '584141000001', 'wamid.kyc.p1.si.1b');
  if (v_j->>'verification_id')::uuid <> v_k1
     or (select count(*) from public.patient_kyc_verifications where charge_id = v_c1) <> 1 then
    raise exception '3. Un segundo «Sí» inmediato debía reutilizar la fila creando: %', v_j;
  end if;

  -- Se adjunta la sesión de Didit → encola mensaje CTA URL.
  v_j := public.helios_kyc_attach_session(v_k1, 'didit-sess-1', 'https://verify.didit.me/session/1');
  if not (v_j->>'ok')::boolean
     or (select status from public.patient_kyc_verifications where id = v_k1) <> 'en_curso'
     or (select didit_session_id from public.patient_kyc_verifications where id = v_k1) <> 'didit-sess-1' then
    raise exception '3. helios_kyc_attach_session debía dejar en_curso: %', v_j;
  end if;

  select * into v_msg
  from public.outbound_messages
  where profile_id = v_p1 and charge_id = v_c1 and template_key = 'bot_paciente'
    and wa_template->>'kind' = 'cta_url'
  order by created_at desc limit 1;
  if v_msg.id is null
     or v_msg.rendered_text <> 'Para confirmar tu pago en cuotas necesitamos verificar tu identidad con tu cédula y una selfie rápida 🪪🤳. Toca el botón para abrir la cámara:'
     or v_msg.wa_template->>'button' <> 'Verificar identidad'
     or v_msg.wa_template->>'url' <> 'https://verify.didit.me/session/1' then
    raise exception '3. No se encoló el botón CTA URL esperado: %', to_jsonb(v_msg);
  end if;

  v_payload := public.helios_whatsapp_payload(v_msg);
  if v_payload->>'type' <> 'interactive'
     or v_payload->'interactive'->>'type' <> 'cta_url'
     or v_payload->'interactive'->'action'->>'name' <> 'cta_url'
     or v_payload->'interactive'->'action'->'parameters'->>'display_text' <> 'Verificar identidad'
     or v_payload->'interactive'->'action'->'parameters'->>'url' <> 'https://verify.didit.me/session/1'
     or v_payload->'interactive'->'body'->>'text' <> v_msg.rendered_text then
    raise exception '3. El payload de WhatsApp CTA URL no cumple la Cloud API: %', v_payload;
  end if;

  -- Con ventana cerrada, `helios_whatsapp_payload` y `helios_whatsapp_patient_cta` devuelven null sin fallar.
  delete from public.whatsapp_contacts where phone_e164 = '+584141000001';
  if public.helios_whatsapp_payload(v_msg) is not null
     or public.helios_whatsapp_patient_cta('+584141000001', 'hola', 'Ir', 'https://x.test', v_p1, v_c1) is not null then
    raise exception '3. Con ventana cerrada, CTA no debe enviarse ni fallar';
  end if;
  insert into public.whatsapp_contacts (phone_e164, last_inbound_at) values ('+584141000001', now());

  -- Reutilización: otro «Sí» mientras está `en_curso` (< 25 min) reenvía la misma URL sin crear otra sesión.
  v_j := public.helios_patient_decision(v_c1, 'si', '584141000001', 'wamid.kyc.p1.si.2');
  if not (v_j->>'ok')::boolean
     or (v_j->>'needs_provider_session')::boolean
     or (v_j->>'verification_id')::uuid <> v_k1
     or v_j->>'session_url' <> 'https://verify.didit.me/session/1'
     or (select count(*) from public.patient_kyc_verifications where charge_id = v_c1) <> 1 then
    raise exception '3. Debía reutilizar la sesión en_curso vigente: %', v_j;
  end if;
  raise notice 'TEST KYC 3 OK — paciente nuevo pide KYC + CTA URL + reutilización';

  -- =========================================================================
  -- 4. Imagen despistada en WhatsApp mientras espera KYC
  -- =========================================================================
  v_j := public.helios_patient_id_photo('584141000001', 'wamid.kyc.foto.desp', 'media-desp', 'image/jpeg');
  if not coalesce((v_j->>'handled')::boolean, false)
     or not coalesce((v_j->>'skip_lector')::boolean, false)
     or v_j->>'reason' <> 'recordatorio_kyc'
     or v_j->>'kyc_kind' <> 'pide_kyc_enlace'
     or coalesce((v_j->>'needs_provider_session')::boolean, true)
     or exists (select 1 from public.patient_id_photos where profile_id = v_p1) then
    raise exception '4. Una imagen despistada debía recordar el enlace sin ir al lector: %', v_j;
  end if;

  if not exists (
    select 1 from public.outbound_messages
    where profile_id = v_p1 and charge_id = v_c1 and wa_template->>'kind' = 'cta_url'
      and rendered_text = 'Para verificar tu identidad usa el botón seguro con tu cámara (no hace falta enviar foto por este chat) 🪪🤳:'
  ) then
    raise exception '4. Debía enviarse el recordatorio pide_kyc_enlace con CTA URL';
  end if;

  -- Estado intermedio de Didit: mantiene la verificación en curso.
  v_j := public.helios_kyc_record_decision('didit-sess-1', 'In Progress');
  if not (v_j->>'ok')::boolean or v_j->>'status' <> 'en_curso' or not (v_j->>'pending')::boolean then
    raise exception '4. Un estado intermedio debía dejar en_curso: %', v_j;
  end if;
  raise notice 'TEST KYC 4 OK — imagen despistada recuerda enlace sin lector';

  -- =========================================================================
  -- 5. Cédula distinta bloquea + alerta alta
  -- =========================================================================
  v_j := public.helios_kyc_record_decision(
    'didit-sess-1', 'Approved', 'V-99.999.999', 'José', 'Pérez', null,
    (v_bdate - interval '30 years')::date, 93.0, 96.0, 'active_3d', 'ID Card', 'VEN'
  );
  if coalesce((v_j->>'ok')::boolean, true)
     or v_j->>'status' <> 'rechazado'
     or v_j->>'reason' <> 'cedula_distinta'
     or (select status::text from public.charges where id = v_c1) <> 'pending'
     or (select kyc_verified_at from public.profiles where id = v_p1) is not null then
    raise exception '5. Una cédula distinta debe bloquear y no confirmar la orden: %', v_j;
  end if;

  if not exists (
    select 1 from public.outbound_messages
    where profile_id = v_p1 and template_key = 'bot_paciente'
      and rendered_text = 'La cédula escaneada no coincide con la registrada para tu pago en cuotas. Escanea tu propia cédula o escríbenos si hubo un error al registrarla:'
      and wa_template->'buttons'->0->>'id' = 'kyc_reintentar:' || v_c1
      and wa_template->'buttons'->1->>'id' = 'paciente:ayuda'
  ) then
    raise exception '5. Debía avisar kyc_cedula_distinta con botones de reintento y ayuda';
  end if;

  -- Idempotencia de webhook sobre sesión ya resuelta.
  v_j := public.helios_kyc_record_decision('didit-sess-1', 'Approved', 'V20100001');
  if v_j->>'ignored' <> 'already_resolved' or v_j->>'status' <> 'rechazado' then
    raise exception '5. Un webhook repetido no debe cambiar una sesión resuelta: %', v_j;
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.admin_risk_alerts(200, array['kyc_cedula_no_coincide'], v_p1);
  reset role;
  if (v_j->'counts'->'kyc_cedula_no_coincide'->>'total')::integer <> 1
     or v_j->'rows'->0->>'kind' <> 'kyc_cedula_no_coincide'
     or v_j->'rows'->0->>'severity' <> 'alta'
     or v_j->'rows'->0->'detail'->>'extracted_document' <> 'V-99.999.999'
     or v_j->'rows'->0->'detail'->>'document' <> 'V20100001' then
    raise exception '5. Debía generarse alerta alta kyc_cedula_no_coincide: %', v_j;
  end if;
  raise notice 'TEST KYC 5 OK — cédula distinta bloquea y genera alerta alta';

  -- =========================================================================
  -- 6. Reintento + Approved con inicial 50% + acuse antes + 2.ª orden confirma directo
  -- =========================================================================
  v_j := public.helios_patient_kyc_retry(v_c1, '584141000001', 'wamid.kyc.p1.retry.1');
  v_k2 := (v_j->>'verification_id')::uuid;
  if not (v_j->>'ok')::boolean or (v_j->>'attempt')::integer <> 2 or not (v_j->>'needs_provider_session')::boolean then
    raise exception '6. El reintento debía crear el intento 2: %', v_j;
  end if;

  perform public.helios_kyc_attach_session(v_k2, 'didit-sess-2', 'https://verify.didit.me/session/2');
  v_j := public.helios_kyc_record_decision(
    'didit-sess-2', 'Approved', 'V-20.100.001', 'JOSE ANTONIO', 'PEREZ GOMEZ', null,
    (v_bdate - interval '30 years')::date, 88.50, 94.20, 'active_3d', 'ID Card', 'VEN'
  );
  if not (v_j->>'ok')::boolean
     or v_j->>'status' <> 'aprobado'
     or v_j->'charge_result'->>'status' <> 'awaiting_down_payment'
     or (select status::text from public.charges where id = v_c1) <> 'awaiting_down_payment'
     or (select kyc_status from public.profiles where id = v_p1) <> 'aprobado'
     or (select kyc_session_id from public.profiles where id = v_p1) <> 'didit-sess-2'
     or public.helios_patient_needs_kyc(v_p1) then
    raise exception '6. Approved con inicial 50%% debía pasar a awaiting_down_payment y sellar perfil: %', v_j;
  end if;

  select * into v_row
  from public.outbound_messages
  where profile_id = v_p1 and template_key = 'bot_paciente'
    and rendered_text = '✅ ¡Gracias, José! Verificamos tu identidad. Ya solo falta tu inicial para activar tu pago en cuotas 👇';
  if v_row.id is null
     or v_row.next_attempt_at >= (select next_attempt_at from public.outbound_messages
                                   where charge_id = v_c1 and template_key = 'pagar_inicial') then
    raise exception '6. El acuse kyc_recibido debía salir antes del mensaje de la inicial: %', to_jsonb(v_row);
  end if;

  -- 2.ª orden de José: confirma directo sin volver a Didit.
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V20100001');
  v_c1b := (public.create_patient_charge(v_m, null, jsonb_build_object('document', 'V20100001'),
              20, 'Control', null, 'kyc-p1-2')->>'id')::uuid;
  reset role;
  v_j := public.helios_patient_decision(v_c1b, 'si', '584141000001', 'wamid.kyc.p1.2da');
  if v_j->>'status' <> 'awaiting_down_payment'
     or exists (select 1 from public.patient_kyc_verifications where charge_id = v_c1b) then
    raise exception '6. La 2.ª orden de un paciente ya verificado debía confirmar sin Didit: %', v_j;
  end if;
  raise notice 'TEST KYC 6 OK — reintento, inicial 50%%, acuse antes y 2.ª orden directa';

  -- =========================================================================
  -- 7. `In Review` aprueba orden + alerta media + revisión (y nombre distinto)
  -- =========================================================================
  update public.business_parameters set value = 0
   where key = 'down_payment_pct' and effective_from = v_bdate;

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V20100002');
  v_c2 := (public.create_patient_charge(v_m, null,
             v_base || jsonb_build_object('document', 'V20100002', 'first_name', 'Ana', 'last_name', 'Rojas',
                                          'phone', '04141000002', 'email', 'kyc.ana@prueba.helios.test'),
             50, 'Consulta Ana', null, 'kyc-p2-1')->>'id')::uuid;
  reset role;
  select user_id into v_p2 from public.charges where id = v_c2;
  insert into public.whatsapp_contacts (phone_e164, last_inbound_at) values ('+584141000002', now());

  v_j := public.helios_patient_decision(v_c2, 'si', '584141000002', 'wamid.kyc.p2.si');
  v_k3 := (v_j->>'verification_id')::uuid;
  perform public.helios_kyc_attach_session(v_k3, 'didit-sess-3', 'https://verify.didit.me/session/3');

  v_j := public.helios_kyc_record_decision(
    'didit-sess-3', 'In Review', 'V20100002', 'ANA', 'ROJAS', null,
    (v_bdate - interval '25 years')::date, 62.00, 80.00, 'passive', 'ID Card', 'VEN',
    '[{"risk":"LOW_LIGHT","description":"Iluminación baja"}]'::jsonb,
    '{"ip":"1.2.3.4","device":"iPhone","extra":"ok"}'::jsonb
  );
  if not (v_j->>'ok')::boolean
     or v_j->>'status' <> 'en_revision'
     or v_j->>'reason' <> 'en_revision_didit'
     or v_j->'charge_result'->>'status' <> 'confirmed'
     or (select kyc_status from public.profiles where id = v_p2) <> 'en_revision'
     or (select signals ? 'ip' or signals ? 'device' from public.patient_kyc_verifications where id = v_k3) then
    raise exception '7. In Review debía aprobar la orden con estado en_revision y sin IP/dispositivo: %', v_j;
  end if;

  select * into v_row
  from public.outbound_messages
  where profile_id = v_p2 and template_key = 'bot_paciente'
    and rendered_text = '✅ ¡Gracias, Ana! Verificamos tu identidad y tu pago en cuotas quedó confirmado.';
  if v_row.id is null
     or v_row.next_attempt_at >= (select next_attempt_at from public.outbound_messages
                                   where charge_id = v_c2 and template_key = 'bienvenida') then
    raise exception '7. Sin inicial, el acuse kyc_recibido debía salir antes de la bienvenida: %', to_jsonb(v_row);
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.admin_risk_alerts(200, array['kyc_en_revision'], v_p2);
  if (v_j->'counts'->'kyc_en_revision'->>'total')::integer <> 1
     or v_j->'rows'->0->>'severity' <> 'media'
     or v_j->'rows'->0->'detail'->>'reason' <> 'en_revision_didit' then
    raise exception '7. Debía existir alerta media kyc_en_revision: %', v_j;
  end if;
  v_alert_key := v_j->'rows'->0->>'alert_key';
  perform public.admin_review_risk_alert(v_alert_key, 'Iluminación aceptable, es la paciente');
  v_j := public.admin_risk_alerts(200, array['kyc_en_revision'], v_p2);
  if not (v_j->'rows'->0->>'reviewed')::boolean then
    raise exception '7. La alerta kyc_en_revision debía quedar revisada: %', v_j;
  end if;
  reset role;

  -- Approved pero con nombre distinto → también queda en_revision (`nombre_no_coincide`).
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V20100004');
  v_c4 := (public.create_patient_charge(v_m, null,
             v_base || jsonb_build_object('document', 'V20100004', 'first_name', 'Pedro', 'last_name', 'Soto',
                                          'phone', '04141000004', 'email', 'kyc.pedro@prueba.helios.test'),
             30, 'Consulta Pedro', null, 'kyc-p4-1')->>'id')::uuid;
  reset role;
  select user_id into v_p4 from public.charges where id = v_c4;
  insert into public.whatsapp_contacts (phone_e164, last_inbound_at) values ('+584141000004', now());
  v_k4 := ((public.helios_patient_decision(v_c4, 'si', '584141000004', 'wamid.kyc.p4.si'))->>'verification_id')::uuid;
  perform public.helios_kyc_attach_session(v_k4, 'didit-sess-4', 'https://verify.didit.me/session/4');
  v_j := public.helios_kyc_record_decision(
    'didit-sess-4', 'Approved', 'V20100004', null, null, 'OTRO NOMBRE COMPLETO',
    (v_bdate - interval '28 years')::date, 48.00, null
  );
  if v_j->>'status' <> 'en_revision' or v_j->>'reason' <> 'nombre_no_coincide'
     or v_j->'charge_result'->>'status' <> 'confirmed' then
    raise exception '7. Approved con nombre distinto debía ir a en_revision y confirmar orden: %', v_j;
  end if;
  raise notice 'TEST KYC 7 OK — In Review y nombre distinto en_revision + alerta media';

  -- =========================================================================
  -- 8. `store_images` + `admin_patient_id_photo` + `admin_open_patient_id_photo` + privacidad
  -- =========================================================================
  if not public.helios_kyc_store_images(v_k2, v_p1 || '/didit-2-front.jpg', v_p1 || '/didit-2-selfie.jpg') then
    raise exception '8. helios_kyc_store_images debía guardar las rutas';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);

  v_failed := false;
  begin
    perform 1 from public.patient_kyc_verifications limit 1;
  exception when insufficient_privilege then v_failed := true; end;
  if not v_failed then
    raise exception '8. La clínica no puede leer patient_kyc_verifications';
  end if;

  v_failed := false;
  begin
    perform public.admin_patient_id_photo(v_p1);
  exception when insufficient_privilege then v_failed := true; end;
  if not v_failed then
    raise exception '8. La clínica no puede llamar admin_patient_id_photo';
  end if;

  v_failed := false;
  begin
    perform public.helios_kyc_attach_session(v_k2, 'x', 'https://x.test');
  exception when insufficient_privilege then v_failed := true; end;
  if not v_failed then
    raise exception '8. La clínica no puede llamar RPCs internas de KYC';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.admin_patient_id_photo(v_p1);
  if not (v_j->>'has_photo')::boolean
     or (v_j->>'needs_photo')::boolean
     or v_j->>'kyc_status' <> 'aprobado'
     or v_j->'kyc'->>'face_match' <> 'alta'
     or v_j->'kyc'->>'liveness' <> 'alta'
     or not (v_j->'kyc'->>'has_front_image')::boolean
     or not (v_j->'kyc'->>'has_selfie_image')::boolean then
    raise exception '8. admin_patient_id_photo de José debía traer kyc completo: %', v_j;
  end if;

  v_j := public.admin_patient_id_photo(v_p2);
  if v_j->'kyc'->>'face_match' <> 'media'
     or v_j->'kyc'->>'liveness' <> 'alta'
     or jsonb_array_length(v_j->'kyc'->'warnings') <> 1 then
    raise exception '8. Semáforos 75/55 y warnings de Ana incorrectos: %', v_j;
  end if;

  v_j := public.admin_patient_id_photo(v_p4);
  if v_j->'kyc'->>'face_match' <> 'baja'
     or v_j->'kyc'->>'liveness' <> 'sin_dato' then
    raise exception '8. Semáforos baja/sin_dato de Pedro incorrectos: %', v_j;
  end if;

  v_j := public.admin_open_patient_id_photo(v_p1);
  if v_j->>'bucket' <> 'patient-ids'
     or v_j->>'path' <> v_p1 || '/didit-2-front.jpg'
     or v_j->>'selfie_path' <> v_p1 || '/didit-2-selfie.jpg' then
    raise exception '8. admin_open_patient_id_photo debía devolver frente y selfie: %', v_j;
  end if;
  reset role;

  if not exists (
    select 1 from audit.admin_actions
    where action = 'patient.id_photo_viewed' and target_id = v_p1 and actor = v_admin
      and detail->>'selfie_path' = v_p1 || '/didit-2-selfie.jpg'
  ) then
    raise exception '8. Abrir las imágenes Didit debía quedar en la bitácora';
  end if;
  raise notice 'TEST KYC 8 OK — store_images, admin_patient_id_photo, open y privacidad';

  -- =========================================================================
  -- 9. Límite 3 intentos + error_proveedor + menor + `claim_sync` throttle
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V20100003');
  v_c3 := (public.create_patient_charge(v_m, null,
             v_base || jsonb_build_object('document', 'V20100003', 'first_name', 'Luis', 'last_name', 'Gómez',
                                          'phone', '04141000003', 'email', 'kyc.luis@prueba.helios.test'),
             40, 'Consulta Luis', null, 'kyc-p3-1')->>'id')::uuid;
  reset role;
  select user_id into v_p3 from public.charges where id = v_c3;
  insert into public.whatsapp_contacts (phone_e164, last_inbound_at) values ('+584141000003', now());

  -- Fallo al crear sesión: `error_proveedor` NO gasta intento.
  v_j := public.helios_patient_decision(v_c3, 'si', '584141000003', 'wamid.kyc.p3.si');
  v_k_err := (v_j->>'verification_id')::uuid;
  v_j := public.helios_kyc_session_failed(v_k_err, 'HTTP 502 Didit');
  if not (v_j->>'ok')::boolean or v_j->>'status' <> 'error_proveedor'
     or not exists (select 1 from public.outbound_messages
                    where profile_id = v_p3 and rendered_text like 'Tuvimos un inconveniente al abrir el enlace%'
                      and wa_template->'buttons'->0->>'id' = 'kyc_reintentar:' || v_c3) then
    raise exception '9. error_proveedor debía avisar con botón de reintento: %', v_j;
  end if;

  -- Intento 1 real: prueba `claim_sync` throttle 10 s y `Abandoned`.
  v_j := public.helios_patient_kyc_retry(v_c3, '584141000003', 'wamid.kyc.p3.r1');
  v_k_lim1 := (v_j->>'verification_id')::uuid;
  if (v_j->>'attempt')::integer <> 1 then
    raise exception '9. error_proveedor no debe gastar intento (esperado 1): %', v_j;
  end if;
  perform public.helios_kyc_attach_session(v_k_lim1, 'didit-lim-1', 'https://verify.didit.me/lim/1');

  v_j := public.helios_kyc_claim_sync('didit-lim-1');
  if not (v_j->>'should_sync')::boolean or v_j->>'whatsapp_number' <> '+584140001122'
     or v_j->>'status' <> 'en_curso' then
    raise exception '9. Primera llamada a claim_sync debía tomar el turno: %', v_j;
  end if;
  v_j := public.helios_kyc_claim_sync('didit-lim-1');
  if (v_j->>'should_sync')::boolean then
    raise exception '9. Segunda llamada inmediata a claim_sync debía frenarse (throttle 10 s): %', v_j;
  end if;
  update public.patient_kyc_verifications set didit_synced_at = now() - interval '11 seconds' where id = v_k_lim1;
  v_j := public.helios_kyc_claim_sync('didit-lim-1');
  if not (v_j->>'should_sync')::boolean then
    raise exception '9. Tras 10 s, claim_sync debía habilitarse de nuevo: %', v_j;
  end if;

  v_j := public.helios_kyc_record_decision('didit-lim-1', 'Abandoned');
  if v_j->>'status' <> 'abandonado'
     or not exists (select 1 from public.outbound_messages
                    where profile_id = v_p3 and rendered_text like 'Tu enlace de verificación venció%'
                      and wa_template->'buttons'->0->>'id' = 'kyc_reintentar:' || v_c3) then
    raise exception '9. Abandoned debía marcar abandonado y ofrecer reintento: %', v_j;
  end if;

  -- Intento 2: `Declined`.
  v_k_lim2 := ((public.helios_patient_kyc_retry(v_c3, '584141000003', 'wamid.kyc.p3.r2'))->>'verification_id')::uuid;
  perform public.helios_kyc_attach_session(v_k_lim2, 'didit-lim-2', 'https://verify.didit.me/lim/2');
  v_j := public.helios_kyc_record_decision('didit-lim-2', 'Declined');
  if v_j->>'status' <> 'rechazado' or v_j->>'reason' <> 'proveedor_rechazo'
     or not exists (select 1 from public.outbound_messages
                    where profile_id = v_p3 and rendered_text like 'No pudimos validar tu identidad%'
                      and wa_template->'buttons'->0->>'id' = 'kyc_reintentar:' || v_c3) then
    raise exception '9. Declined en intento 2 debía ofrecer reintento: %', v_j;
  end if;

  -- Intento 3 (alcanza máximo): `Declined` ya envía `kyc_limite_intentos` con solo ayuda.
  v_k_lim3 := ((public.helios_patient_kyc_retry(v_c3, '584141000003', 'wamid.kyc.p3.r3'))->>'verification_id')::uuid;
  perform public.helios_kyc_attach_session(v_k_lim3, 'didit-lim-3', 'https://verify.didit.me/lim/3');
  v_j := public.helios_kyc_record_decision('didit-lim-3', 'Declined');
  if v_j->>'status' <> 'rechazado'
     or (public.helios_kyc_claim_sync('didit-lim-3')->>'should_sync')::boolean then
    raise exception '9. Sesión ya resuelta no debe sincronizarse: %', v_j;
  end if;
  if not exists (
    select 1 from public.outbound_messages
    where profile_id = v_p3 and rendered_text like 'No pudimos completar tu verificación automática después de varios intentos%'
      and jsonb_array_length(wa_template->'buttons') = 1
      and wa_template->'buttons'->0->>'id' = 'paciente:ayuda'
  ) then
    raise exception '9. Al llegar al máximo en Declined debía enviar kyc_limite_intentos';
  end if;

  -- Un 4.º reintento ya no crea sesión y responde `kyc_limite_intentos`.
  v_j := public.helios_patient_kyc_retry(v_c3, '584141000003', 'wamid.kyc.p3.r4');
  if (v_j->>'ok')::boolean or v_j->>'reason' <> 'kyc_limite_intentos'
     or (v_j->>'needs_provider_session')::boolean then
    raise exception '9. Pasado el límite de 3 intentos no debía permitir crear más sesiones: %', v_j;
  end if;

  -- Menor de edad detectado por Didit → rechaza sin reintento, solo ayuda.
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cajero::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V20100005');
  v_c5 := (public.create_patient_charge(v_m, null,
             v_base || jsonb_build_object('document', 'V20100005', 'first_name', 'Sofia', 'last_name', 'Lara',
                                          'phone', '04141000005', 'email', 'kyc.sofia@prueba.helios.test'),
             30, 'Consulta Sofia', null, 'kyc-p5-1')->>'id')::uuid;
  reset role;
  select user_id into v_p5 from public.charges where id = v_c5;
  insert into public.whatsapp_contacts (phone_e164, last_inbound_at) values ('+584141000005', now());
  v_k5 := ((public.helios_patient_decision(v_c5, 'si', '584141000005', 'wamid.kyc.p5.si'))->>'verification_id')::uuid;
  perform public.helios_kyc_attach_session(v_k5, 'didit-sess-5', 'https://verify.didit.me/session/5');
  v_j := public.helios_kyc_record_decision(
    'didit-sess-5', 'Approved', 'V20100005', 'Sofia', 'Lara', null,
    (v_bdate - interval '16 years')::date, 90, 90
  );
  if v_j->>'status' <> 'rechazado' or v_j->>'reason' <> 'menor_de_edad'
     or not exists (select 1 from public.outbound_messages
                    where profile_id = v_p5
                      and rendered_text like 'No pudimos confirmar tu pago en cuotas porque debes ser mayor de edad%'
                      and wa_template->'buttons'->0->>'id' = 'paciente:ayuda') then
    raise exception '9. Un menor en Didit debía rechazarse con menor_de_edad: %', v_j;
  end if;
  raise notice 'TEST KYC 9 OK — límite 3 intentos, error_proveedor, menor y claim_sync throttle';
end;
$$;

set constraints all immediate;

rollback;
