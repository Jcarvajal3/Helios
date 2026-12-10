-- ============================================================================
-- Helios — Prueba de humo integral de Centros Médicos
-- (20261210120000..20261210120300)
--
--   POR_LANZAR=1 bash supabase/tests/run.sh centros_medicos_smoke
--
-- Cubre de punta a punta las 4 migraciones de Centros Médicos:
--   1. CRUD de centros médicos, RLS y permisos (`anon`, `operador`,
--      `capacitador` con alta/edición/primer acceso sin dinero, `super_admin`).
--   2. Personal del centro (`gerente`, `cajero`, `cajero + solo_registra`),
--      contraseñas, bienvenida sin HTTP, bajas protegidas y `helios_my_center_context`.
--   3. Afiliación de médicos en centro sin cuenta bancaria propia, teléfono
--      personal conservado para el bot de WhatsApp, herencia viva en directorio
--      y contrato, pausa/reactivación del centro y asignación/desvinculación.
--   4. Registro de órdenes desde el personal del centro (USD y EUR), reenvío de
--      comprobante, las 12 RPCs `center_*` por rol, aislamiento estricto entre
--      centros y garantía de que ningún total incluye la Comisión Helios.
--   5. Pagos consolidados (`admin_merchant_payables`, `admin_run_payables`,
--      `admin_center_payables_detail`, `admin_report_center_payout` parcial +
--      adelanto + sobrepago con `saldo_usd` y consumo automático,
--      `admin_center_payout_detail`, `admin_merchant_payouts`, cuadre contable
--      y avisos consolidados de Decisión A3).
--   6. Pago masivo consolidado (`.xlsm`): hoja mixta centro + independiente,
--      armado, lectura, registro atómico e idempotencia.
--   7. Métricas de administración (`admin_metricas_locales` 2 y 3 argumentos).
--
-- Sin llamadas HTTP reales: `_ayudas.sql` apaga el remitente y además se
-- reemplaza `helios_resend_request` dentro de la transacción para abortar si
-- alguna ruta intentara hacer HTTP. El `rollback;` final deshace todo.
-- ============================================================================

begin;

-- @ayudas

-- Cinturón de seguridad: impide cualquier llamada HTTP a Resend dentro de la suite.
create or replace function public.helios_resend_request(
  p_method text, p_path text, p_api_key text, p_body jsonb default null, p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  raise exception 'PRUEBA: helios_resend_request nunca debe invocarse en centros_medicos_smoke';
end;
$$;

do $$
declare
  v_hoy          date := public.helios_business_date(now());
  v_super        uuid;
  v_operador     uuid := gen_random_uuid();
  v_cap          uuid := gen_random_uuid();

  -- Centros médicos
  v_center_a     uuid;
  v_center_b     uuid;
  v_center_cap   uuid;
  v_gerente_cap  uuid;

  -- Personal de centros
  v_gerente_a    uuid;
  v_cajero_a     uuid;
  v_solo_a       uuid;
  v_temp_staff   uuid;
  v_gerente_b    uuid;

  -- Especialistas y su personal
  v_doc1         uuid;
  v_doc1_user    uuid;
  v_doc2         uuid;
  v_doc2_user    uuid;
  v_doc3         uuid;
  v_doc3_user    uuid;
  v_slug_doc1    text;
  v_slug_doc2    text;
  v_code_doc1    text;

  -- Pacientes y órdenes
  v_pac1         jsonb;
  v_pac2         jsonb;
  v_pac3         jsonb;
  v_ch1          uuid;
  v_ch2          uuid;
  v_ch3          uuid;
  v_ch4          uuid;
  v_d1           date;
  v_d2           date;
  v_run_ayer     date;

  -- Pagos consolidados y masivo
  v_s_ch1_h1     uuid;
  v_s_ch1_h2     uuid;
  v_s_ids_a      uuid[];
  v_cp_parcial   uuid;
  v_cp_full      uuid;
  v_lote         uuid;
  v_line_center  uuid;
  v_line_doc3    uuid;

  -- Auxiliares
  v_res          jsonb;
  v_row          jsonb;
  v_row2         jsonb;
  v_cp           public.center_payouts%rowtype;
  v_m            public.merchants%rowtype;
  v_n            integer;
  v_sum          numeric;
  v_sum_ves      numeric;
  v_texto        text;
  v_failed       boolean;
  v_code         text;
begin
  -- =========================================================================
  -- Preparación de entorno de prueba (todo se revierte en rollback)
  -- =========================================================================
  update public.platform_maintenance set is_active = false;
  update public.levels set monthly_limit_usd = 150 where level = 1;
  perform public.record_fx_rate(800, v_hoy, 'BCV');
  perform public.record_fx_rate(900, v_hoy, 'BCV_EUR');

  insert into public.payment_destinations
    (method, bank_name, rif, holder_name, account_number, is_active, sort_order)
  values
    ('transferencia', 'Banco Prueba Centros', 'J509999999', 'Quarto Latam, C.A.',
     '01910000000000009901', true, 1);

  v_super := pg_temp.prueba_admin();

  insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  values
    (v_operador, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'cm-op-' || v_operador || '@prueba.helios.test', now(), now(), now()),
    (v_cap,      '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'cm-cap-' || v_cap || '@prueba.helios.test', now(), now(), now());

  insert into public.platform_admins (user_id, role, full_name, is_active) values
    (v_operador, 'operador',    'Operador Centros Prueba',    true),
    (v_cap,      'capacitador', 'Capacitador Centros Prueba', true);

  -- =========================================================================
  -- 1. CRUD de centros médicos, RLS y permisos
  -- =========================================================================
  if not (select relrowsecurity from pg_class where oid = 'public.medical_centers'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.medical_center_payout_accounts'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.medical_center_users'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.center_payouts'::regclass) then
    raise exception '1. Alguna tabla nueva de centros médicos no tiene RLS activado';
  end if;

  if has_function_privilege('anon', 'public.admin_create_medical_center(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.admin_update_medical_center(uuid, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.admin_set_medical_center_status(uuid, public.merchant_status, text)', 'execute')
     or has_function_privilege('anon', 'public.admin_set_medical_center_payout_account(uuid, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.admin_medical_centers()', 'execute')
     or has_function_privilege('anon', 'public.admin_report_center_payout(uuid, uuid[], text, text, numeric, numeric, text, numeric, date, text, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.center_doctors(uuid)', 'execute')
     or has_function_privilege('anon', 'public.helios_my_center_context()', 'execute') then
    raise exception '1. anon no debía tener permiso sobre RPCs de centros médicos';
  end if;

  -- 1a. anon no puede crear centro (42501)
  set local role anon;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  v_failed := false;
  begin
    perform public.admin_create_medical_center('{"name":"Centro Anon"}'::jsonb);
  exception when sqlstate '42501' then
    v_failed := true;
  end;
  reset role;
  if not v_failed then
    raise exception '1a. anon debía recibir 42501 al crear centro médico';
  end if;

  -- 1b. super_admin crea Centro A y Centro B
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.admin_create_medical_center(jsonb_build_object(
    'name',            'Centro Médico Salud Integral',
    'legal_name',      'Salud Integral C.A.',
    'tax_id',          'J509990011',
    'phone',           '0414 888 0001',
    'email',           'centro.a@prueba.helios.test',
    'address',         'Av. Principal de Chacao, Torre Salud, Piso 4',
    'city',            'Caracas',
    'social_network',  'instagram',
    'social_user',     ' @centrosalud.prueba ',
    'account_holder',  'Centro Médico Salud Integral C.A.',
    'holder_document', 'J509990011',
    'bank',            'Banesco',
    'account_number',  '0134 0000 0000 0000 9001'
  ));
  if not coalesce((v_res->>'ok')::boolean, false) or (v_res->>'medical_center_id') is null then
    raise exception '1b. admin_create_medical_center (A) inesperado: %', v_res;
  end if;
  v_center_a := (v_res->>'medical_center_id')::uuid;

  v_res := public.admin_create_medical_center(jsonb_build_object(
    'name',            'Policlínica Norte Prueba',
    'tax_id',          'J509990022',
    'phone',           '0424 888 0002',
    'email',           'centro.b@prueba.helios.test',
    'address',         'Av. Bolívar Norte, Edif. Policlínica',
    'city',            'Valencia',
    'account_holder',  'Policlínica Norte C.A.',
    'holder_document', 'J509990022',
    'bank',            'Mercantil',
    'account_number',  '01050000000000009002'
  ));
  v_center_b := (v_res->>'medical_center_id')::uuid;

  -- 1c. operador no puede crear/editar/cambiar estado/cambiar cuenta de pago (42501)
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_operador::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_failed := false;
  begin
    perform public.admin_create_medical_center('{"name":"Centro Op"}'::jsonb);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1c. operador pudo crear centro médico'; end if;

  v_failed := false;
  begin
    perform public.admin_update_medical_center(v_center_a, '{"city":"Maracay"}'::jsonb);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1c. operador pudo editar centro médico'; end if;

  v_failed := false;
  begin
    perform public.admin_set_medical_center_status(v_center_a, 'paused');
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1c. operador pudo pausar centro médico'; end if;

  v_failed := false;
  begin
    perform public.admin_set_medical_center_payout_account(v_center_a, '{"account_holder":"X","holder_document":"V12345678","bank":"Banesco","account_number":"01340000000000009999"}'::jsonb);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1c. operador pudo cambiar cuenta de pago del centro'; end if;

  -- 1d. super_admin lista, inspecciona, edita y actualiza cuenta de pago
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.admin_medical_centers();
  select x into v_row from jsonb_array_elements(v_res) x where (x->>'id')::uuid = v_center_a;
  select x into v_row2 from jsonb_array_elements(v_res) x where (x->>'id')::uuid = v_center_b;
  if v_row is null or v_row2 is null
     or v_row->>'name' <> 'Centro Médico Salud Integral'
     or v_row->>'phone' <> '+584148880001'
     or v_row->>'status' <> 'active'
     or (v_row->>'doctors_count')::int <> 0
     or (v_row->>'pending_usd')::numeric <> 0 then
    raise exception '1d. admin_medical_centers no devuelve los centros esperados: %', v_row;
  end if;

  v_res := public.admin_medical_center_detail(v_center_a);
  if (v_res->'center'->>'id')::uuid <> v_center_a
     or v_res->'payout_account'->>'account_number' <> '01340000000000009001'
     or (v_res->>'pending_usd')::numeric <> 0
     or jsonb_typeof(v_res->'stats') <> 'object' then
    raise exception '1d. admin_medical_center_detail inesperado: %', v_res;
  end if;

  v_res := public.admin_update_medical_center(v_center_a, jsonb_build_object(
    'legal_name', 'Centro Médico Salud Integral, C.A.',
    'city',       'Caracas D.C.'
  ));
  if v_res->'center'->>'legal_name' <> 'Centro Médico Salud Integral, C.A.'
     or v_res->'center'->>'city' <> 'Caracas D.C.' then
    raise exception '1d. admin_update_medical_center no actualizó: %', v_res->'center';
  end if;

  v_res := public.admin_set_medical_center_payout_account(v_center_a, jsonb_build_object(
    'account_holder',   'Centro Médico Salud Integral C.A.',
    'holder_document',  'J509990011',
    'bank',             'Banesco',
    'account_number',   '01340000000000009011',
    'pago_movil_bank',  'Banesco',
    'pago_movil_phone', '0414-888-0099'
  ));
  if v_res->>'account_number' <> '01340000000000009011'
     or v_res->>'pago_movil_phone' <> '+584148880099' then
    raise exception '1d. admin_set_medical_center_payout_account inesperado: %', v_res;
  end if;

  perform public.admin_set_medical_center_test(v_center_b, true);
  perform public.admin_set_medical_center_test(v_center_b, false);

  -- 1e. capacitador: ve centros sin dinero, puede crear/editar/dar primer acceso,
  --     pero no puede cambiar cuenta de pago, estado, marca de prueba ni gestionar personal existente
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_cap::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.admin_medical_centers();
  select x into v_row from jsonb_array_elements(v_res) x where (x->>'id')::uuid = v_center_a;
  if v_row is null
     or jsonb_typeof(v_row->'financed_30d') <> 'null'
     or jsonb_typeof(v_row->'pending_usd') <> 'null' then
    raise exception '1e. capacitador vio montos de dinero en admin_medical_centers: %', v_row;
  end if;

  v_res := public.admin_medical_center_detail(v_center_a);
  if (v_res->'center'->>'id')::uuid <> v_center_a
     or jsonb_typeof(v_res->'payout_account') <> 'null'
     or jsonb_typeof(v_res->'pending_usd') <> 'null'
     or jsonb_typeof(v_res->'stats') <> 'null' then
    raise exception '1e. capacitador vio cuenta de pago o montos en admin_medical_center_detail: %', v_res;
  end if;

  -- El capacitador crea un centro médico, edita su perfil (recibiendo detalle sin dinero)
  -- y le da su primer acceso + bienvenida.
  v_res := public.admin_create_medical_center(jsonb_build_object(
    'name',            'Centro Capacitado Prueba',
    'tax_id',          'J509990033',
    'phone',           '0414 888 0033',
    'email',           'centro.cap@prueba.helios.test',
    'address',         'Av. Las Mercedes, Torre Capacitación',
    'city',            'Caracas',
    'account_holder',  'Centro Capacitado C.A.',
    'holder_document', 'J509990033',
    'bank',            'Banesco',
    'account_number',  '01340000000000009033'
  ));
  v_center_cap := (v_res->>'medical_center_id')::uuid;
  if v_center_cap is null then
    raise exception '1e. capacitador no pudo crear centro médico: %', v_res;
  end if;

  v_res := public.admin_update_medical_center(v_center_cap, '{"city":"Barquisimeto"}'::jsonb);
  if v_res->'center'->>'city' <> 'Barquisimeto'
     or jsonb_typeof(v_res->'payout_account') <> 'null'
     or jsonb_typeof(v_res->'pending_usd') <> 'null'
     or jsonb_typeof(v_res->'stats') <> 'null' then
    raise exception '1e. admin_update_medical_center por capacitador inesperado: %', v_res;
  end if;

  v_res := public.center_staff_add(v_center_cap, 'gerente.cap@prueba.helios.test', 'ClaveCap1!', 'Gerente Cap', 'gerente', false);
  v_gerente_cap := (v_res->>'user_id')::uuid;
  v_res := public.center_staff_send_welcome(v_center_cap, v_gerente_cap, 'ClaveCap1!');
  if not (v_res->>'ok')::boolean or v_res->>'status' <> 'sin_configurar' then
    raise exception '1e. center_staff_send_welcome por capacitador inesperado: %', v_res;
  end if;

  -- El capacitador NO puede agregar un 2do usuario, ni listar/editar/resetear/quitar personal,
  -- ni cambiar estado, marca de prueba o cuenta de pago.
  v_failed := false;
  begin
    perform public.center_staff_add(v_center_cap, 'segundo.cap@prueba.helios.test', 'ClaveCap2!', 'Segundo Cap', 'cajero', false);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1e. capacitador pudo agregar un segundo usuario a un centro'; end if;

  v_failed := false;
  begin
    perform public.center_staff_list(v_center_cap);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1e. capacitador pudo listar personal del centro'; end if;

  v_failed := false;
  begin
    perform public.center_staff_update(v_center_cap, v_gerente_cap, 'Otro Nombre', 'gerente', false);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1e. capacitador pudo editar personal del centro'; end if;

  v_failed := false;
  begin
    perform public.center_staff_set_password(v_center_cap, v_gerente_cap, 'OtraClave1!');
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1e. capacitador pudo cambiar contraseña de personal del centro'; end if;

  v_failed := false;
  begin
    perform public.center_staff_remove(v_center_cap, v_gerente_cap);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1e. capacitador pudo quitar personal del centro'; end if;

  v_failed := false;
  begin
    perform public.admin_set_medical_center_status(v_center_cap, 'paused');
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1e. capacitador pudo pausar un centro médico'; end if;

  v_failed := false;
  begin
    perform public.admin_set_medical_center_test(v_center_cap, true);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1e. capacitador pudo cambiar marca de prueba de un centro médico'; end if;

  v_failed := false;
  begin
    perform public.admin_set_medical_center_payout_account(v_center_cap, '{"account_holder":"X","holder_document":"V12345678","bank":"Banesco","account_number":"01340000000000009999"}'::jsonb);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '1e. capacitador pudo cambiar la cuenta de pago de un centro médico'; end if;

  reset role;
  if not exists (select 1 from audit.admin_actions where action = 'medical_center.created' and target_id = v_center_a)
     or not exists (select 1 from audit.admin_actions where action = 'medical_center.updated' and target_id = v_center_a)
     or not exists (select 1 from audit.admin_actions where action = 'medical_center.payout_account_set' and target_id = v_center_a)
     or not exists (select 1 from audit.admin_actions where action = 'medical_center.set_test' and target_id = v_center_b) then
    raise exception '1. Faltaron registros en audit.admin_actions para CRUD de centros';
  end if;
  raise notice 'TEST 1 OK — CRUD de centros médicos, RLS, permisos y capacitador';

  -- =========================================================================
  -- 2. Personal del centro y contexto de sesión
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.center_staff_add(v_center_a, 'gerente.a@prueba.helios.test', 'ClaveCentroA1!', 'Gerente Centro A', 'gerente', false);
  v_gerente_a := (v_res->>'user_id')::uuid;
  if not (v_res->>'ok')::boolean or v_res->>'role' <> 'gerente' or (v_res->>'solo_registra')::boolean then
    raise exception '2. center_staff_add gerente A inesperado: %', v_res;
  end if;

  -- Bienvenida sin HTTP: _ayudas apaga sender_email → sent=false, sin_configurar
  v_res := public.center_staff_send_welcome(v_center_a, v_gerente_a, 'ClaveCentroA1!');
  if not (v_res->>'ok')::boolean or (v_res->>'sent')::boolean or v_res->>'status' <> 'sin_configurar' then
    raise exception '2. center_staff_send_welcome debía responder sent=false sin HTTP: %', v_res;
  end if;

  v_failed := false;
  begin
    perform public.center_staff_send_welcome(v_center_a, v_gerente_a, 'ClaveIncorrecta!');
  exception when sqlstate '22023' then v_failed := true;
  end;
  if not v_failed then raise exception '2. center_staff_send_welcome aceptó contraseña errónea'; end if;

  v_gerente_b := (public.center_staff_add(v_center_b, 'gerente.b@prueba.helios.test', 'ClaveCentroB1!', 'Gerente Centro B', 'gerente', false)->>'user_id')::uuid;

  -- Como gerente de Centro A: contexto, alta de secretarias, edición, contraseña y bajas protegidas
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_gerente_a::text, 'role', 'authenticated')::text, true);

  v_res := public.helios_my_center_context();
  if (v_res->>'medical_center_id')::uuid <> v_center_a
     or v_res->>'center_name' <> 'Centro Médico Salud Integral'
     or v_res->>'role' <> 'gerente'
     or (v_res->>'solo_registra')::boolean
     or v_res->>'status' <> 'active' then
    raise exception '2. helios_my_center_context (gerente A) inesperado: %', v_res;
  end if;

  v_cajero_a := (public.center_staff_add(v_center_a, 'cajero.a@prueba.helios.test', 'ClaveCajeroA1!', 'Secretaria Regular A', 'cajero', false)->>'user_id')::uuid;
  v_res := public.center_staff_add(v_center_a, 'solo.a@prueba.helios.test', 'ClaveSoloA1!', 'Secretaria Solo Registra A', 'cajero', true);
  v_solo_a := (v_res->>'user_id')::uuid;
  if not (v_res->>'solo_registra')::boolean then
    raise exception '2. center_staff_add solo_registra debía quedar true: %', v_res;
  end if;
  v_temp_staff := (public.center_staff_add(v_center_a, 'temp.a@prueba.helios.test', 'ClaveTempA1!', 'Temp Centro A', 'cajero', false)->>'user_id')::uuid;

  v_res := public.center_staff_list(v_center_a);
  if jsonb_array_length(v_res) <> 4 then
    raise exception '2. center_staff_list debía devolver 4 personas activas: %', v_res;
  end if;

  perform public.center_staff_update(v_center_a, v_temp_staff, 'Temp Editado A', 'cajero', true);
  perform public.center_staff_set_password(v_center_a, v_temp_staff, 'NuevaClaveTemp9!');
  v_res := public.center_staff_send_welcome(v_center_a, v_temp_staff, 'NuevaClaveTemp9!');
  if (v_res->>'sent')::boolean or v_res->>'status' <> 'sin_configurar' then
    raise exception '2. center_staff_set_password / send_welcome no validó la nueva clave: %', v_res;
  end if;

  -- Protecciones: no puede darse de baja ni cambiarse el rol a sí mismo, ni tocar un platform_admin
  v_failed := false;
  begin
    perform public.center_staff_remove(v_center_a, v_gerente_a);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '2. gerente A pudo darse de baja a sí mismo'; end if;

  v_failed := false;
  begin
    perform public.center_staff_update(v_center_a, v_gerente_a, 'Gerente A', 'cajero', false);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '2. gerente A pudo bajarse el rol a sí mismo'; end if;

  v_failed := false;
  begin
    perform public.center_staff_remove(v_center_a, v_super);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '2. gerente A pudo tocar una cuenta de platform_admins'; end if;

  perform public.center_staff_remove(v_center_a, v_temp_staff);
  if jsonb_array_length(public.center_staff_list(v_center_a)) <> 3 then
    raise exception '2. tras baja de temp debían quedar 3 personas activas';
  end if;

  -- RLS directa en medical_center_payout_accounts y medical_centers
  if (select count(*) from public.medical_center_payout_accounts) <> 1
     or (select count(*) from public.medical_centers where id = v_center_b) <> 0 then
    raise exception '2. RLS de gerente A no aisló Centro A frente a Centro B';
  end if;

  -- Como secretaria regular y secretaria solo_registra
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_cajero_a::text, 'role', 'authenticated')::text, true);
  v_res := public.helios_my_center_context();
  if v_res->>'role' <> 'cajero' or (v_res->>'solo_registra')::boolean then
    raise exception '2. helios_my_center_context (cajero A) inesperado: %', v_res;
  end if;
  if (select count(*) from public.medical_center_payout_accounts) <> 0 then
    raise exception '2. cajero no debía ver medical_center_payout_accounts por RLS';
  end if;
  v_failed := false;
  begin
    perform public.center_staff_list(v_center_a);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '2. cajero pudo listar personal del centro'; end if;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_solo_a::text, 'role', 'authenticated')::text, true);
  v_res := public.helios_my_center_context();
  if v_res->>'role' <> 'cajero' or not (v_res->>'solo_registra')::boolean then
    raise exception '2. helios_my_center_context (solo_registra A) inesperado: %', v_res;
  end if;

  -- Usuario fuera de centros recibe null en helios_my_center_context
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_operador::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  if public.helios_my_center_context() is not null then
    raise exception '2. operador sin centro debía recibir null en helios_my_center_context';
  end if;

  reset role;
  raise notice 'TEST 2 OK — personal del centro, bienvenida sin HTTP, protecciones y contexto de sesión';

  -- =========================================================================
  -- 3. Afiliación de médicos en centro, herencia viva y asignación/desvinculación
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- El teléfono personal del médico sigue siendo obligatorio incluso dentro de un centro
  v_failed := false;
  begin
    perform public.admin_create_clinic(jsonb_build_object(
      'medical_center_id', v_center_a,
      'owner_name',        'Sin Teléfono Prueba',
      'doctor_title',      'Dr.',
      'owner_document',    'V20111099',
      'specialty',         'Cardiología',
      'email',             'sintel@prueba.helios.test'
    ));
  exception when sqlstate '22023' then v_failed := true;
  end;
  if not v_failed then
    raise exception '3. admin_create_clinic en centro debía exigir teléfono personal del médico';
  end if;

  -- Doctor 1 (USD) en Centro A: sin campos bancarios ni dirección/consultorio propios
  v_res := public.admin_create_clinic(jsonb_build_object(
    'medical_center_id',      v_center_a,
    'owner_name',             'Carlos Medina',
    'doctor_title',           'Dr.',
    'owner_document',         'V20111001',
    'specialty',              'Cardiología',
    'phone',                  '0414 701 0001',
    'email',                  'doc1.centro@prueba.helios.test',
    'consultation_price_cur', '50',
    'consultation_currency',  'USD'
  ));
  v_doc1 := (v_res->>'merchant_id')::uuid;

  -- Doctor 2 (EUR) en Centro A: sin campos bancarios propios
  v_res := public.admin_create_clinic(jsonb_build_object(
    'medical_center_id',      v_center_a,
    'owner_name',             'Elena Torres',
    'doctor_title',           'Dra.',
    'owner_document',         'V20111002',
    'specialty',              'Dermatología',
    'phone',                  '0412 701 0002',
    'email',                  'doc2.centro@prueba.helios.test',
    'consultation_price_cur', '40',
    'consultation_currency',  'EUR'
  ));
  v_doc2 := (v_res->>'merchant_id')::uuid;

  -- Accesos propios del médico + WhatsApp bot del Doctor 1 (conserva su teléfono personal)
  v_doc1_user := (public.merchant_staff_add(v_doc1, 'doc1.centro@prueba.helios.test', 'ClaveDoc1!', 'Carlos Medina', 'gerente')->>'user_id')::uuid;
  perform public.admin_set_staff_whatsapp(v_doc1_user, v_doc1, '0414 701 0001');
  v_doc2_user := (public.merchant_staff_add(v_doc2, 'doc2.centro@prueba.helios.test', 'ClaveDoc2!', 'Elena Torres', 'gerente')->>'user_id')::uuid;

  reset role;
  select * into v_m from public.merchants where id = v_doc1;
  if v_m.medical_center_id <> v_center_a
     or v_m.phone <> '+584147010001'
     or v_m.contact_phone is not null
     or v_m.address <> 'Av. Principal de Chacao, Torre Salud, Piso 4'
     or v_m.city <> 'Caracas D.C.' then
    raise exception '3. Doctor 1 no conservó teléfono personal ni heredó datos del centro: %', to_jsonb(v_m);
  end if;
  if exists (select 1 from public.merchant_payout_accounts where merchant_id in (v_doc1, v_doc2)) then
    raise exception '3. Los médicos afiliados a centro no deben duplicar fila en merchant_payout_accounts';
  end if;
  if not exists (select 1 from public.staff_whatsapp_numbers where merchant_id = v_doc1 and user_id = v_doc1_user and revoked_at is null) then
    raise exception '3. Doctor 1 debía quedar registrado en el bot de WhatsApp con su teléfono personal';
  end if;

  -- Herencia de cuenta de pago, bloqueo de edición individual, detalle y contrato
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.admin_merchant_payout_account(v_doc1);
  if not (v_res->>'from_center')::boolean
     or (v_res->>'medical_center_id')::uuid <> v_center_a
     or v_res->>'medical_center_name' <> 'Centro Médico Salud Integral'
     or v_res->>'account_number' <> '01340000000000009011' then
    raise exception '3. admin_merchant_payout_account no heredó la cuenta del centro: %', v_res;
  end if;

  v_failed := false;
  begin
    perform public.admin_set_merchant_payout_account(v_doc1, jsonb_build_object(
      'account_holder', 'Carlos Medina', 'holder_document', 'V20111001',
      'bank', 'Banesco', 'account_number', '01340000000000008888'
    ));
  exception when sqlstate '22023' then v_failed := true;
  end;
  if not v_failed then
    raise exception '3. admin_set_merchant_payout_account debía rechazar con 22023 a un médico en centro';
  end if;

  v_res := public.admin_merchant_detail(v_doc1);
  if (v_res->'profile'->>'medical_center_id')::uuid <> v_center_a
     or v_res->'profile'->>'medical_center_name' <> 'Centro Médico Salud Integral'
     or not (v_res->'payout_account'->>'from_center')::boolean then
    raise exception '3. admin_merchant_detail no refleja herencia del centro: %', v_res;
  end if;

  v_res := public.admin_merchant_contract_data(v_doc1);
  if jsonb_array_length(v_res) <> 1
     or (v_res->0->>'medical_center_id')::uuid <> v_center_a
     or v_res->0->>'medical_center_name' <> 'Centro Médico Salud Integral'
     or v_res->0->>'account_number' <> '01340000000000009011' then
    raise exception '3. admin_merchant_contract_data no heredó cuenta y centro: %', v_res;
  end if;

  -- No se puede terminar un centro con especialistas activos asignados
  v_failed := false;
  begin
    perform public.admin_set_medical_center_status(v_center_a, 'terminated');
  exception when sqlstate '22023' then v_failed := true;
  end;
  if not v_failed then
    raise exception '3. admin_set_medical_center_status permitió terminar un centro con médicos activos';
  end if;

  -- Directorio público: herencia viva del teléfono del centro + nombre del centro
  reset role;
  select slug, lead_code into v_slug_doc1, v_code_doc1 from public.directory_listings where merchant_id = v_doc1;
  select slug into v_slug_doc2 from public.directory_listings where merchant_id = v_doc2;

  set local role anon;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  if not exists (
    select 1 from public.helios_directorio() d
    where d.merchant_id = v_doc1 and d.whatsapp = '+584148880001'
      and d.medical_center_id = v_center_a and d.medical_center_name = 'Centro Médico Salud Integral'
  ) or not exists (
    select 1 from public.helios_directorio_medico(v_slug_doc2) d
    where d.merchant_id = v_doc2 and d.whatsapp = '+584148880001'
      and d.medical_center_id = v_center_a and d.medical_center_name = 'Centro Médico Salud Integral'
  ) or not exists (
    select 1 from public.helios_directorio_consultas() d
    where d.merchant_id = v_doc1 and d.medical_center_id = v_center_a
  ) then
    reset role;
    raise exception '3. El directorio público no heredó whatsapp o centro médico de Centro A';
  end if;
  reset role;

  set local role service_role;
  v_res := public.bot_directorio_interesado('584149990011', v_code_doc1, 'wamid.cm.dir.1');
  reset role;
  if not (v_res->>'ok')::boolean
     or v_res->>'whatsapp' <> '+584148880001'
     or (v_res->>'medical_center_id')::uuid <> v_center_a
     or v_res->>'medical_center_name' <> 'Centro Médico Salud Integral' then
    raise exception '3. bot_directorio_interesado no heredó teléfono/centro: %', v_res;
  end if;

  -- Actualizar el teléfono del centro se propaga en vivo a ambos especialistas en el directorio
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.admin_update_medical_center(v_center_a, '{"phone":"0414 888 7777"}'::jsonb);
  reset role;

  set local role anon;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  if (select count(*) from public.helios_directorio() d
      where d.merchant_id in (v_doc1, v_doc2) and d.whatsapp = '+584148887777') <> 2 then
    reset role;
    raise exception '3. Cambiar el teléfono del centro no se propagó en vivo al directorio de ambos médicos';
  end if;
  reset role;

  -- Pausar Centro A bloquea a ambos especialistas en directorio y en helios_assert_merchant_operating
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.admin_set_medical_center_status(v_center_a, 'paused', 'Pausa prueba');
  reset role;

  if (select count(*) from public.helios_directorio_fichas() f
      where f.merchant_id in (v_doc1, v_doc2) and f.blocked_reason = 'pausada') <> 2 then
    raise exception '3. Pausar Centro A no marcó blocked_reason=pausada en sus dos médicos';
  end if;

  set local role anon;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  if exists (select 1 from public.helios_directorio() d where d.merchant_id in (v_doc1, v_doc2)) then
    reset role;
    raise exception '3. Médicos de un centro pausado seguían saliendo en el directorio';
  end if;
  reset role;

  v_failed := false;
  begin
    perform public.helios_assert_merchant_operating(v_doc1);
  exception when sqlstate '55000' then v_failed := true;
  end;
  if not v_failed then
    raise exception '3. helios_assert_merchant_operating no lanzó 55000 con centro pausado';
  end if;

  -- Reactivar Centro A restaura ambos especialistas
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.admin_set_medical_center_status(v_center_a, 'active', 'Reactivación prueba');
  reset role;

  perform public.helios_assert_merchant_operating(v_doc1);
  set local role anon;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  if (select count(*) from public.helios_directorio() d where d.merchant_id in (v_doc1, v_doc2)) <> 2 then
    reset role;
    raise exception '3. Reactivar Centro A no restauró a ambos médicos en el directorio';
  end if;
  reset role;

  -- Doctor 3 independiente: asignar a Centro B y desvincular de vuelta
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_doc3 := (public.admin_create_clinic(jsonb_build_object(
    'owner_name',      'Luis Paredes',
    'doctor_title',    'Dr.',
    'owner_document',  'V20111003',
    'specialty',       'Pediatría',
    'clinic_name',     'Consultorio Pediátrico Paredes',
    'address',         'Av. Francisco de Miranda, Local 5',
    'city',            'Caracas',
    'phone',           '0414 701 0003',
    'email',           'doc3.indep@prueba.helios.test',
    'account_holder',  'Luis Paredes',
    'holder_document', 'V20111003',
    'bank',            'Provincial',
    'account_number',  '01080000000000009003'
  ))->>'merchant_id')::uuid;
  v_doc3_user := (public.merchant_staff_add(v_doc3, 'doc3.indep@prueba.helios.test', 'ClaveDoc3!', 'Luis Paredes', 'gerente')->>'user_id')::uuid;

  v_res := public.admin_set_merchant_medical_center(v_doc3, v_center_b);
  if not (v_res->>'ok')::boolean
     or (v_res->>'medical_center_id')::uuid <> v_center_b
     or v_res->>'medical_center_name' <> 'Policlínica Norte Prueba'
     or not (v_res->>'has_own_payout_account')::boolean then
    raise exception '3. admin_set_merchant_medical_center (asignar a B) inesperado: %', v_res;
  end if;
  if not (public.admin_merchant_payout_account(v_doc3)->>'from_center')::boolean
     or public.admin_merchant_payout_account(v_doc3)->>'account_number' <> '01050000000000009002' then
    raise exception '3. Doctor 3 asignado a Centro B debía heredar la cuenta de Centro B';
  end if;

  v_res := public.admin_set_merchant_medical_center(v_doc3, null);
  if not (v_res->>'ok')::boolean
     or (v_res->>'medical_center_id') is not null
     or not (v_res->>'has_own_payout_account')::boolean then
    raise exception '3. admin_set_merchant_medical_center (desvincular) inesperado: %', v_res;
  end if;
  if (public.admin_merchant_payout_account(v_doc3)->>'from_center')::boolean
     or public.admin_merchant_payout_account(v_doc3)->>'account_number' <> '01080000000000009003' then
    raise exception '3. Doctor 3 desvinculado debía volver a su cuenta propia';
  end if;

  -- El capacitador también puede asignar y desvincular el centro médico de un especialista;
  -- el operador, no.
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_cap::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_res := public.admin_set_merchant_medical_center(v_doc3, v_center_b);
  if not (v_res->>'ok')::boolean or (v_res->>'medical_center_id')::uuid <> v_center_b then
    raise exception '3. capacitador no pudo asignar centro médico a Doctor 3: %', v_res;
  end if;
  v_res := public.admin_set_merchant_medical_center(v_doc3, null);
  if not (v_res->>'ok')::boolean or (v_res->>'medical_center_id') is not null then
    raise exception '3. capacitador no pudo desvincular centro médico de Doctor 3: %', v_res;
  end if;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_operador::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_failed := false;
  begin
    perform public.admin_set_merchant_medical_center(v_doc3, v_center_b);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then raise exception '3. operador pudo asignar centro médico a Doctor 3'; end if;

  -- Restaurar sesión de super_admin antes del cierre del bloque
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  reset role;
  raise notice 'TEST 3 OK — afiliación en centro, herencia viva de cuenta/directorio, pausa y asignación/desvinculación';

  -- =========================================================================
  -- 4. Registro de órdenes por personal del centro y las 12 RPCs `center_*`
  -- =========================================================================
  -- Aunque el término del médico tenga $1,00, pertenecer a un centro médico fuerza comisión $0.
  update public.merchant_terms set staff_commission_usd = 1.00 where merchant_id in (v_doc1, v_doc2);
  update public.merchant_terms set staff_commission_usd = 0.00 where merchant_id = v_doc3;
  if public.helios_staff_commission_for(v_doc1, v_hoy) <> 0
     or public.helios_staff_commission_for(v_doc2, v_hoy) <> 0 then
    raise exception '4. helios_staff_commission_for debía devolver 0 para médicos de un centro médico';
  end if;

  v_pac1 := jsonb_build_object(
    'document', 'V71000001', 'first_name', 'María', 'last_name', 'Silva',
    'birth_date', '1990-04-12', 'sex', 'F', 'phone', '04141110001', 'email', 'maria.cm@correo.com',
    'state', 'Miranda', 'city', 'Caracas', 'address', 'Chacao',
    'reference_name', 'José Silva', 'reference_phone', '04121110001', 'reference_relationship', 'Hermano');
  v_pac2 := jsonb_build_object(
    'document', 'V71000002', 'first_name', 'Pedro', 'last_name', 'Rivas',
    'birth_date', '1988-07-20', 'sex', 'M', 'phone', '04141110002', 'email', 'pedro.cm@correo.com',
    'state', 'Miranda', 'city', 'Caracas', 'address', 'Altamira',
    'reference_name', 'Ana Rivas', 'reference_phone', '04121110002', 'reference_relationship', 'Madre');
  v_pac3 := jsonb_build_object(
    'document', 'V71000003', 'first_name', 'Lucía', 'last_name', 'Gómez',
    'birth_date', '1992-01-15', 'sex', 'F', 'phone', '04141110003', 'email', 'lucia.cm@correo.com',
    'state', 'Miranda', 'city', 'Caracas', 'address', 'El Rosal',
    'reference_name', 'Rosa Gómez', 'reference_phone', '04121110003', 'reference_relationship', 'Madre');

  -- 4a. Orden 1 ($100 USD en Doctor 1) por gerente de Centro A
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_gerente_a::text, 'role', 'authenticated')::text, true);

  v_res := public.helios_patient_eligibility(v_doc1, 'V71000001');
  if v_res->>'estado' <> 'nuevo' then
    raise exception '4a. elegibilidad por gerente de centro falló: %', v_res;
  end if;
  v_res := public.preview_patient_charge(v_doc1, 'V71000001', 100, 'USD');
  if (v_res->>'base_usd')::numeric <> 100 then
    raise exception '4a. preview por gerente de centro falló: %', v_res;
  end if;
  v_res := public.create_patient_charge(v_doc1, null, v_pac1, 100, 'Consulta cardiológica', null, 'cm-ch-1', 'USD');
  v_ch1 := (v_res->>'id')::uuid;
  if v_res->>'status' <> 'confirmed'
     or (v_res->>'merchant_sale_usd')::numeric <> 100
     or v_res->>'registered_by' not like '%Administrador%' then
    raise exception '4a. orden 1 (gerente A) inesperada: %', v_res;
  end if;
  if (public.helios_charge_for_staff(v_ch1)->>'id')::uuid <> v_ch1 then
    raise exception '4a. helios_charge_for_staff no leyó la orden 1 como gerente A';
  end if;
  if not (public.staff_resend_receipt(v_ch1)->>'ok')::boolean then
    raise exception '4a. staff_resend_receipt falló para gerente A';
  end if;

  -- 4b. Orden 2 (€80 = $90 USD en Doctor 2) por cajero regular de Centro A
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_cajero_a::text, 'role', 'authenticated')::text, true);

  perform public.helios_patient_eligibility(v_doc2, 'V71000002');
  v_res := public.preview_patient_charge(v_doc2, 'V71000002', 80, 'EUR');
  if v_res->>'currency' <> 'EUR' or (v_res->>'base_cur')::numeric <> 80 or (v_res->>'base_usd')::numeric <> 90 then
    raise exception '4b. preview EUR por cajero de centro falló: %', v_res;
  end if;
  v_res := public.create_patient_charge(v_doc2, null, v_pac2, 80, 'Consulta dermatológica', null, 'cm-ch-2', 'EUR');
  v_ch2 := (v_res->>'id')::uuid;
  if v_res->>'status' <> 'confirmed'
     or v_res->>'currency' <> 'EUR'
     or (v_res->>'merchant_sale_cur')::numeric <> 80
     or (v_res->>'merchant_sale_usd')::numeric <> 90
     or v_res->>'registered_by' not like '%Secretaria%' then
    raise exception '4b. orden 2 (cajero A) inesperada: %', v_res;
  end if;
  if not (public.staff_resend_receipt(v_ch2)->>'ok')::boolean then
    raise exception '4b. staff_resend_receipt falló para cajero A en su propia orden';
  end if;
  -- Cajero no puede ver ni reenviar órdenes registradas por otro
  v_failed := false;
  begin
    perform public.helios_charge_for_staff(v_ch1);
  exception when sqlstate 'P0002' then v_failed := true;
  end;
  if not v_failed then raise exception '4b. cajero A vio una orden registrada por el gerente'; end if;

  -- 4c. Orden 3 ($40 USD en Doctor 1, mismo paciente 1 → recurrencia) por cajero solo_registra
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_solo_a::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_doc1, 'V71000001');
  v_res := public.create_patient_charge(v_doc1, null, v_pac1, 40, 'Control cardiológico', null, 'cm-ch-3', 'USD');
  v_ch3 := (v_res->>'id')::uuid;
  if v_res->>'status' <> 'confirmed' or (v_res->>'merchant_sale_usd')::numeric <> 40 then
    raise exception '4c. orden 3 (solo_registra A) inesperada: %', v_res;
  end if;

  -- 4d. Probar las 12 RPCs `center_*` como gerente A (ningún total incluye Comisión Helios: 100 + 90 + 40 = 230)
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_gerente_a::text, 'role', 'authenticated')::text, true);

  -- (1) center_doctors
  v_res := public.center_doctors(v_center_a);
  if jsonb_array_length(v_res) <> 2 then
    raise exception '4d.1 center_doctors debía devolver 2 especialistas: %', v_res;
  end if;
  select x into v_row from jsonb_array_elements(v_res) x where (x->>'merchant_id')::uuid = v_doc1;
  select x into v_row2 from jsonb_array_elements(v_res) x where (x->>'merchant_id')::uuid = v_doc2;
  if (v_row->>'sales_30d')::int <> 2 or (v_row->>'financed_30d_usd')::numeric <> 140
     or jsonb_typeof(v_row->'pending_payout_usd') = 'null'
     or not (v_row->>'has_panel_access')::boolean or not (v_row->>'has_whatsapp_bot')::boolean
     or (v_row2->>'sales_30d')::int <> 1 or (v_row2->>'financed_30d_usd')::numeric <> 90 then
    raise exception '4d.1 center_doctors cifras inesperadas (¿incluyó Comisión Helios?): % / %', v_row, v_row2;
  end if;

  -- (2) center_transactions
  v_res := public.center_transactions(v_center_a, v_hoy, v_hoy, null, 100);
  if jsonb_array_length(v_res) <> 3
     or (select sum((x->>'merchant_sale_usd')::numeric) from jsonb_array_elements(v_res) x) <> 230 then
    raise exception '4d.2 center_transactions debía devolver 3 órdenes sumando $230 sin Comisión Helios: %', v_res;
  end if;
  if jsonb_array_length(public.center_transactions(v_center_a, v_hoy, v_hoy, v_doc1, 100)) <> 2 then
    raise exception '4d.2 center_transactions filtrado por Doctor 1 debía devolver 2 órdenes';
  end if;

  -- (3) center_transactions_summary
  v_res := public.center_transactions_summary(v_center_a, v_hoy, v_hoy, null);
  if (v_res->>'total_count')::int <> 3
     or (v_res->>'confirmed_count')::int <> 3
     or (v_res->>'total_sale_usd')::numeric <> 230
     or (v_res->>'total_sale_usd_part')::numeric <> 140
     or (v_res->>'total_sale_eur')::numeric <> 80
     or (v_res->>'total_commissions_usd')::numeric <> 0
     or jsonb_array_length(v_res->'por_medico') <> 2
     or jsonb_array_length(v_res->'por_personal') <> 3 then
    raise exception '4d.3 center_transactions_summary inesperado: %', v_res;
  end if;

  -- (4) center_charge_detail
  v_res := public.center_charge_detail(v_center_a, v_ch2);
  if (v_res->>'merchant_id')::uuid <> v_doc2
     or not (v_res->>'is_gerente')::boolean
     or (v_res->>'merchant_sale_usd')::numeric <> 90
     or (v_res->>'merchant_sale_cur')::numeric <> 80
     or jsonb_typeof(v_res->'merchant_net_usd') = 'null' then
    raise exception '4d.4 center_charge_detail (gerente) inesperado: %', v_res;
  end if;

  -- (5) center_overview
  v_res := public.center_overview(v_center_a, 30, null);
  if (v_res->>'count')::int <> 3 or (v_res->>'gross_usd')::numeric <> 230
     or (v_res->>'active_doctors')::int <> 2 or jsonb_array_length(v_res->'por_medico') <> 2 then
    raise exception '4d.5 center_overview inesperado: %', v_res;
  end if;
  if (public.center_overview(v_center_a, 30, v_doc1)->>'gross_usd')::numeric <> 140 then
    raise exception '4d.5 center_overview filtrado por Doctor 1 debía sumar $140';
  end if;

  -- (6) center_daily_series
  v_res := public.center_daily_series(v_center_a, 7, null);
  if jsonb_array_length(v_res) <> 7 then
    raise exception '4d.6 center_daily_series debía devolver 7 días';
  end if;
  select x into v_row from jsonb_array_elements(v_res) x where (x->>'business_date')::date = v_hoy;
  if (v_row->>'count')::int <> 3 or (v_row->>'gross_usd')::numeric <> 230 then
    raise exception '4d.6 center_daily_series de hoy inesperado: %', v_row;
  end if;

  -- (7) center_recurrence
  v_res := public.center_recurrence(v_center_a, 30, null);
  if (v_res->>'unique_patients')::int <> 2
     or (v_res->>'returning_patients')::int <> 1
     or (v_res->'buckets'->>'once')::int <> 1
     or (v_res->'buckets'->>'twice')::int <> 1 then
    raise exception '4d.7 center_recurrence inesperado: %', v_res;
  end if;

  -- (8) center_sales_export
  v_res := public.center_sales_export(v_center_a, v_hoy, v_hoy, null);
  if jsonb_array_length(v_res) <> 3
     or (select sum((x->>'base_usd')::numeric) from jsonb_array_elements(v_res) x) <> 230 then
    raise exception '4d.8 center_sales_export inesperado (no debe incluir Comisión Helios): %', v_res;
  end if;

  -- (9) Verificar que centros médicos NO generan comisiones ni exponen center_commissions*
  if exists (select 1 from public.staff_commissions where merchant_id in (v_doc1, v_doc2)) then
    raise exception '4d.9 Los médicos de un centro médico no deben generar staff_commissions';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('center_commissions', 'center_commission_items')
  ) then
    raise exception '4d.9 center_commissions / center_commission_items debían estar eliminadas';
  end if;

  -- (10) center_settlement_outlook & center_payout_history
  v_res := public.center_settlement_outlook(v_center_a);
  if (v_res->>'total_pending_usd')::numeric <> 230
     or jsonb_array_length(v_res->'por_medico') <> 2 then
    raise exception '4d.10 center_settlement_outlook inicial inesperado: %', v_res;
  end if;
  v_res := public.center_payout_history(v_center_a, 50);
  if jsonb_array_length(v_res->'payouts') <> 0 then
    raise exception '4d.10 center_payout_history inicial debía venir sin pagos: %', v_res;
  end if;

  -- 4e. Probar roles `cajero` regular y `cajero + solo_registra` sobre las RPCs del centro
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_cajero_a::text, 'role', 'authenticated')::text, true);

  if exists (select 1 from jsonb_array_elements(public.center_doctors(v_center_a)) x where jsonb_typeof(x->'pending_payout_usd') <> 'null') then
    raise exception '4e. cajero vio pending_payout_usd en center_doctors';
  end if;
  if jsonb_array_length(public.center_transactions(v_center_a, v_hoy, v_hoy, null, 50)) <> 1
     or (public.center_transactions_summary(v_center_a, v_hoy, v_hoy, null)->>'total_sale_usd')::numeric <> 90 then
    raise exception '4e. cajero regular debía ver solo su propia orden ($90)';
  end if;
  v_res := public.center_charge_detail(v_center_a, v_ch2);
  if (v_res->>'is_gerente')::boolean or jsonb_typeof(v_res->'merchant_net_usd') <> 'null' then
    raise exception '4e. center_charge_detail (cajero) expuso datos de gerente: %', v_res;
  end if;

  -- Cajero no accede a métricas/exportación/pagos (42501)
  v_failed := false; begin perform public.center_overview(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. cajero accedió a center_overview'; end if;
  v_failed := false; begin perform public.center_daily_series(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. cajero accedió a center_daily_series'; end if;
  v_failed := false; begin perform public.center_recurrence(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. cajero accedió a center_recurrence'; end if;
  v_failed := false; begin perform public.center_sales_export(v_center_a, v_hoy, v_hoy); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. cajero accedió a center_sales_export'; end if;
  v_failed := false; begin perform public.center_settlement_outlook(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. cajero accedió a center_settlement_outlook'; end if;
  v_failed := false; begin perform public.center_payout_history(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. cajero accedió a center_payout_history'; end if;

  -- Secretaria solo_registra: sí lista médicos; 42501 en historial/detalle/métricas/pagos
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_solo_a::text, 'role', 'authenticated')::text, true);

  if jsonb_array_length(public.center_doctors(v_center_a)) <> 2 then
    raise exception '4e. solo_registra debía listar médicos';
  end if;
  v_failed := false; begin perform public.center_transactions(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. solo_registra accedió a center_transactions'; end if;
  v_failed := false; begin perform public.center_transactions_summary(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. solo_registra accedió a center_transactions_summary'; end if;
  v_failed := false; begin perform public.center_charge_detail(v_center_a, v_ch3); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4e. solo_registra accedió a center_charge_detail'; end if;

  -- 4f. Aislamiento estricto multi-tenant: gerente de Centro B no accede a Centro A ni a Doctor 1
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_gerente_b::text, 'role', 'authenticated')::text, true);

  v_failed := false; begin perform public.center_doctors(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B accedió a center_doctors(A)'; end if;
  v_failed := false; begin perform public.center_transactions(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B accedió a center_transactions(A)'; end if;
  v_failed := false; begin perform public.center_transactions(v_center_b, null, null, v_doc1); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B filtró center_transactions(B) con Doctor 1 de A'; end if;
  v_failed := false; begin perform public.center_transactions_summary(v_center_b, null, null, v_doc1); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B filtró center_transactions_summary(B) con Doctor 1 de A'; end if;
  v_failed := false; begin perform public.center_charge_detail(v_center_b, v_ch1); exception when sqlstate 'P0002' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B vio center_charge_detail de orden de A'; end if;
  v_failed := false; begin perform public.center_overview(v_center_b, 30, v_doc1); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B filtró center_overview(B) con Doctor 1 de A'; end if;
  v_failed := false; begin perform public.center_daily_series(v_center_b, 30, v_doc1); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B filtró center_daily_series(B) con Doctor 1 de A'; end if;
  v_failed := false; begin perform public.center_recurrence(v_center_b, 30, v_doc1); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B filtró center_recurrence(B) con Doctor 1 de A'; end if;
  v_failed := false; begin perform public.center_sales_export(v_center_b, v_hoy, v_hoy, v_doc1); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B filtró center_sales_export(B) con Doctor 1 de A'; end if;
  v_failed := false; begin perform public.center_settlement_outlook(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B accedió a center_settlement_outlook(A)'; end if;
  v_failed := false; begin perform public.center_payout_history(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B accedió a center_payout_history(A)'; end if;
  v_failed := false; begin perform public.helios_charge_for_staff(v_ch1); exception when sqlstate 'P0002' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B accedió a helios_charge_for_staff(ch1)'; end if;
  v_failed := false; begin perform public.create_patient_charge(v_doc1, null, v_pac3, 40, 'Intruso', null, 'cm-ch-intruso', 'USD'); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B pudo registrar una orden en Doctor 1 de Centro A'; end if;
  v_failed := false; begin perform public.center_staff_list(v_center_a); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B accedió a center_staff_list(A)'; end if;
  v_failed := false; begin perform public.center_staff_add(v_center_a, 'intruso@prueba.helios.test', 'ClaveIntruso1!', 'Intruso', 'gerente', false); exception when sqlstate '42501' then v_failed := true; end;
  if not v_failed then raise exception '4f. gerente B pudo añadir personal a Centro A'; end if;

  -- Orden 4 ($60 USD) en Doctor 3 (independiente)
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_doc3_user::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_doc3, 'V71000003');
  v_ch4 := (public.create_patient_charge(v_doc3, null, v_pac3, 60, 'Consulta pediátrica', null, 'cm-ch-4', 'USD')->>'id')::uuid;

  reset role;
  raise notice 'TEST 4 OK — órdenes por personal del centro, 12 RPCs center_*, roles y aislamiento entre centros';

  -- =========================================================================
  -- 5. Pagos consolidados, libro cuadrado, saldo a favor y avisos (A1 & A3)
  -- =========================================================================
  select settlement_due_date into v_d1 from public.installments where charge_id = v_ch1 and sequence = 1;
  select settlement_due_date into v_d2 from public.installments where charge_id = v_ch1 and sequence = 2;

  -- Generar primeras mitades (v_d1) y mover vencimiento a ayer para que entren en el cierre de hoy
  perform public.run_scheduled_settlements(v_d1);
  update public.settlements
     set due_date = v_hoy - 1
   where merchant_id in (v_doc1, v_doc2, v_doc3)
     and status in ('pending', 'partial');

  v_run_ayer := public.helios_settlement_run_for(v_hoy - 1);

  -- Activar la plantilla `pago_a_clinica` dentro de la transacción (solo encola en outbound_messages)
  update public.notification_templates set enabled = true where key = 'pago_a_clinica';

  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- 5a. admin_merchant_payables() y admin_run_payables() consolidan Centro A en 1 fila + 1 fila para Doctor 3
  v_res := public.admin_merchant_payables();
  select x into v_row from jsonb_array_elements(v_res) x where x->>'entity_type' = 'center' and (x->>'medical_center_id')::uuid = v_center_a;
  select x into v_row2 from jsonb_array_elements(v_res) x where x->>'entity_type' = 'merchant' and (x->>'merchant_id')::uuid = v_doc3;
  if v_row is null or v_row2 is null
     or (v_row->>'doctors_count')::int <> 2
     or (v_row->>'accrued_usd')::numeric <> 115
     or (v_row->>'upcoming_usd')::numeric <> 115
     or (v_row->>'total_pending_usd')::numeric <> 230
     or (v_row->>'consultas_usd')::numeric <> 115
     or (v_row->>'comisiones_usd')::numeric <> 0
     or (v_row->>'next_run_eur')::numeric <> 40
     or (v_row2->>'accrued_usd')::numeric <> 30 then
    raise exception '5a. admin_merchant_payables consolidado inesperado: centro=% / indep=%', v_row, v_row2;
  end if;
  if exists (select 1 from jsonb_array_elements(v_res) x where (x->>'merchant_id')::uuid in (v_doc1, v_doc2)) then
    raise exception '5a. Los especialistas de Centro A no debían aparecer como filas sueltas en admin_merchant_payables()';
  end if;

  -- Con filtro individual, sí devuelve al especialista con su centro
  v_res := public.admin_merchant_payables(v_doc1);
  if jsonb_array_length(v_res) <> 1 or (v_res->0->>'medical_center_id')::uuid <> v_center_a then
    raise exception '5a. admin_merchant_payables(v_doc1) inesperado: %', v_res;
  end if;

  v_res := public.admin_run_payables(v_run_ayer);
  select x into v_row from jsonb_array_elements(v_res) x where x->>'entity_type' = 'center' and (x->>'medical_center_id')::uuid = v_center_a;
  select x into v_row2 from jsonb_array_elements(v_res) x where x->>'entity_type' = 'merchant' and (x->>'merchant_id')::uuid = v_doc3;
  if v_row is null or v_row2 is null
     or (v_row->>'doctors_count')::int <> 2
     or (v_row->>'pendiente_usd')::numeric <> 115
     or (v_row->>'lineas')::int <> 3
     or (v_row2->>'pendiente_usd')::numeric <> 30 then
    raise exception '5a. admin_run_payables consolidado inesperado: centro=% / indep=%', v_row, v_row2;
  end if;

  -- 5b. admin_center_payables_detail(v_center_a)
  v_res := public.admin_center_payables_detail(v_center_a);
  if (v_res->'center'->>'id')::uuid <> v_center_a
     or v_res->'payout_account'->>'account_number' <> '01340000000000009011'
     or jsonb_array_length(v_res->'doctors') <> 2
     or jsonb_array_length(v_res->'settlements') <> 3
     or jsonb_array_length(v_res->'upcoming') <> 3
     or (v_res->'outlook'->>'accrued_usd')::numeric <> 115
     or (v_res->'outlook'->>'upcoming_usd')::numeric <> 115 then
    raise exception '5b. admin_center_payables_detail inesperado: %', v_res;
  end if;

  -- 5c. Pago consolidado 1 (parcial: $20 de la 1ra mitad de v_ch1 = $50)
  reset role;
  select id into v_s_ch1_h1 from public.settlements where charge_id = v_ch1 and reason = 'scheduled_installment';
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.admin_report_center_payout(
    p_center_id      => v_center_a,
    p_settlement_ids => array[v_s_ch1_h1],
    p_method         => 'pago_movil',
    p_reference      => 'CP-PARC-1',
    p_amount_usd     => 20,
    p_paid_on        => v_hoy
  );
  v_cp_parcial := (v_res->>'center_payout_id')::uuid;
  if not (v_res->>'ok')::boolean or (v_res->>'amount_usd')::numeric <> 20 or (v_res->>'doctors_count')::int <> 1 then
    raise exception '5c. pago parcial al centro inesperado: %', v_res;
  end if;

  -- Disparar triggers diferidos (cuadre de partida doble + aviso consolidado)
  reset role;
  set constraints all immediate;
  set constraints all deferred;

  if (select status from public.settlements where id = v_s_ch1_h1) <> 'partial'
     or (select paid_usd from public.settlements where id = v_s_ch1_h1) <> 20 then
    raise exception '5c. la liquidación debía quedar partial con $20 pagados';
  end if;

  -- 5d. Validaciones negativas de admin_report_center_payout (techo y adelanto de otro médico)
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_failed := false;
  begin
    perform public.admin_report_center_payout(
      p_center_id      => v_center_a,
      p_settlement_ids => array[v_s_ch1_h1],
      p_method         => 'transferencia',
      p_amount_usd     => 100000
    );
  exception when sqlstate '22023' then v_failed := true;
  end;
  if not v_failed then
    raise exception '5d. admin_report_center_payout debía rechazar sobrepago por encima del pasivo total';
  end if;

  v_failed := false;
  begin
    perform public.admin_report_center_payout(
      p_center_id      => v_center_a,
      p_settlement_ids => null,
      p_method         => 'transferencia',
      p_adelantos      => jsonb_build_array(jsonb_build_object('charge_id', v_ch4, 'due_date', v_d2))
    );
  exception when sqlstate '22023' then v_failed := true;
  end;
  if not v_failed then
    raise exception '5d. admin_report_center_payout aceptó adelantar una mitad de un médico ajeno al centro';
  end if;

  -- 5e. Pago consolidado 2: todas las abiertas de Centro A ($95) + adelanto 2da mitad de v_ch3 ($20) + sobrepago $10 saldo_usd = $125
  --     Bolívares esperados: USD ($70 * 800 = 56.000) + EUR (€40 * 900 = 36.000) + saldo ($10 * 800 = 8.000) = Bs 100.000,00
  reset role;
  select array_agg(s.id order by s.due_date, s.id) into v_s_ids_a
  from public.settlements s
  join public.merchants m on m.id = s.merchant_id
  where m.medical_center_id = v_center_a
    and s.status in ('pending', 'partial');

  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.admin_report_center_payout(
    p_center_id      => v_center_a,
    p_settlement_ids => v_s_ids_a,
    p_method         => 'transferencia',
    p_reference      => 'CP-FULL-2',
    p_amount_usd     => 125,
    p_paid_on        => v_hoy,
    p_note           => 'Pago consolidado con adelanto y saldo',
    p_adelantos      => jsonb_build_array(jsonb_build_object('charge_id', v_ch3, 'due_date', v_d2))
  );
  v_cp_full := (v_res->>'center_payout_id')::uuid;

  if not (v_res->>'ok')::boolean
     or (v_res->>'doctors_count')::int <> 2
     or (v_res->>'adelantadas')::int <> 1
     or (v_res->>'settlements')::int <> 4
     or (v_res->>'amount_usd')::numeric <> 125
     or (v_res->>'consultas_usd')::numeric <> 115
     or (v_res->>'comisiones_usd')::numeric <> 0
     or (v_res->>'excedente_usd')::numeric <> 10
     or (v_res->>'saldo_transferencia_usd')::numeric <> 10
     or (v_res->>'amount_eur')::numeric <> 40
     or (v_res->>'amount_ves')::numeric <> 100000.00
     or jsonb_array_length(v_res->'merchant_payouts') <> 2 then
    raise exception '5e. pago consolidado 2 inesperado: %', v_res;
  end if;

  -- Disparar triggers diferidos (partida doble + aviso consolidado)
  reset role;
  set constraints all immediate;
  set constraints all deferred;

  -- Comprobar tabla center_payouts, merchant_payouts hijos y cuadre de bolívares
  select * into v_cp from public.center_payouts where id = v_cp_full;
  if v_cp.amount_usd <> 125 or v_cp.consultas_usd <> 115 or v_cp.comisiones_usd <> 0
     or v_cp.saldo_usd <> 10 or v_cp.amount_ves <> 100000.00 then
    raise exception '5e. fila center_payouts no cuadra: %', to_jsonb(v_cp);
  end if;

  select count(*), coalesce(sum(amount_usd), 0), coalesce(sum(amount_ves), 0)
    into v_n, v_sum, v_sum_ves
  from public.merchant_payouts
  where center_payout_id = v_cp_full;
  if v_n <> 2 or v_sum <> 125 or v_sum_ves <> 100000.00 then
    raise exception '5e. las filas hijas en merchant_payouts no suman lo del centro: n=%, usd=%, ves=%', v_n, v_sum, v_sum_ves;
  end if;

  -- Decisión A3: 1 correo `pago_a_centro` al gerente activo del centro por transferencia,
  -- y CERO correos `pago_a_clinica` a los médicos individuales (aunque tengan usuarios gerente activos) ni al cajero del centro!
  select rendered_text into v_texto
  from public.outbound_messages
  where dedupe_key = format('pago_a_centro:%s:%s', v_cp_full, v_gerente_a)
    and channel = 'email'
    and recipient = 'gerente.a@prueba.helios.test';
  if v_texto is null
     or v_texto not like '%CP-FULL-2%'
     or v_texto not like '%Carlos Medina%'
     or v_texto not like '%Elena Torres%'
     or v_texto ilike '%Comisión Helios%'
     or v_texto ~* 'cr[eé]dito|financ|préstamo|\mfee\M' then
    raise exception '5e. correo consolidado pago_a_centro inesperado: %', v_texto;
  end if;

  if exists (
    select 1 from public.outbound_messages
    where recipient in ('doc1.centro@prueba.helios.test', 'doc2.centro@prueba.helios.test', 'cajero.a@prueba.helios.test')
      and template_key = 'pago_a_clinica'
  ) then
    raise exception '5e. Decisión A3 violada: se encoló aviso de pago a médicos individuales o cajero';
  end if;
  if exists (
    select 1 from public.outbound_messages o
    join public.merchant_payouts mp on o.dedupe_key like format('pago_a_clinica:%s:%%', mp.id)
    where mp.center_payout_id in (v_cp_parcial, v_cp_full)
  ) then
    raise exception '5e. Decisión A3 violada: las filas hijas de center_payouts dispararon pago_a_clinica';
  end if;

  -- Comprobar admin_center_payout_detail y admin_merchant_payouts (unión sin duplicados)
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.admin_center_payout_detail(v_cp_full);
  if (v_res->'center'->>'id')::uuid <> v_center_a
     or jsonb_array_length(v_res->'by_doctor') <> 2
     or jsonb_array_length(v_res->'items') <> 4
     or (v_res->>'saldo_usd')::numeric <> 10 then
    raise exception '5e. admin_center_payout_detail inesperado: %', v_res;
  end if;

  v_res := public.admin_merchant_payouts(null, v_hoy, v_hoy, null, 200);
  if (select count(*) from jsonb_array_elements(v_res) x
      where x->>'entity_type' = 'center' and (x->>'id')::uuid in (v_cp_parcial, v_cp_full)) <> 2 then
    raise exception '5e. admin_merchant_payouts() no devolvió las 2 transferencias consolidadas';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_res) x
    where x->>'entity_type' = 'merchant' and (x->>'merchant_id')::uuid in (v_doc1, v_doc2)
  ) then
    raise exception '5e. admin_merchant_payouts() duplicó filas hijas de pagos consolidados';
  end if;

  -- En el panel del centro: outlook e historial reflejan las 2 transferencias
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_gerente_a::text, 'role', 'authenticated')::text, true);
  v_res := public.center_settlement_outlook(v_center_a);
  if (v_res->>'paid_total_usd')::numeric <> 145
     or (v_res->>'accrued_usd')::numeric <> 0
     or (v_res->>'upcoming_usd')::numeric <> 95 then
    raise exception '5e. center_settlement_outlook tras pagos inesperado: %', v_res;
  end if;
  v_res := public.center_payout_history(v_center_a, 50);
  if jsonb_array_length(v_res->'payouts') <> 2
     or jsonb_array_length(v_res->'pending_settlements') <> 0 then
    raise exception '5e. center_payout_history tras pagos inesperado: %', v_res;
  end if;

  -- 5f. Generar segundas mitades (v_d2): el cron NO repite la de v_ch3 (adelantada)
  --     y el saldo a favor de $10 de v_cp_full se aplica solo a la 2da mitad de v_ch1 ($50 → quedan $40)!
  reset role;
  perform public.run_scheduled_settlements(v_d2);
  set constraints settlements_aplica_el_saldo immediate;
  set constraints settlements_aplica_el_saldo deferred;

  if (select count(*) from public.settlements where charge_id = v_ch3 and reason = 'scheduled_installment') <> 2 then
    raise exception '5f. El cron duplicó la segunda mitad ya adelantada de v_ch3';
  end if;
  select id into v_s_ch1_h2 from public.settlements
  where charge_id = v_ch1 and reason = 'scheduled_installment' and business_date = v_d2;
  if (select status from public.settlements where id = v_s_ch1_h2) <> 'partial'
     or (select paid_usd from public.settlements where id = v_s_ch1_h2) <> 10 then
    raise exception '5f. La 2da mitad de v_ch1 debía absorber automáticamente los $10 de saldo a favor';
  end if;
  select * into v_cp from public.center_payouts where id = v_cp_full;
  if v_cp.saldo_usd <> 0 or v_cp.consultas_usd <> 125 then
    raise exception '5f. center_payouts no sincronizó el consumo del saldo a favor: %', to_jsonb(v_cp);
  end if;
  raise notice 'TEST 5 OK — pagos consolidados, adelanto, saldo a favor automático, partida doble y avisos A3';

  -- =========================================================================
  -- 6. Pago masivo consolidado (`.xlsm`)
  -- =========================================================================
  -- Mover vencimiento de las liquidaciones pendientes (v_d2 de doc1=$40, doc2=€40/$45; v_d1+v_d2 de doc3=$60) a ayer
  update public.settlements
     set due_date = v_hoy - 1
   where merchant_id in (v_doc1, v_doc2, v_doc3)
     and status in ('pending', 'partial');

  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  v_res := public.admin_bulk_payout_sheet();
  if v_res->'debit_account'->>'account_number' <> '01910000000000009901' then
    raise exception '6. debit_account inesperada en admin_bulk_payout_sheet: %', v_res->'debit_account';
  end if;

  select x into v_row from jsonb_array_elements(v_res->'merchants') x
  where x->>'entity_type' = 'center' and (x->>'medical_center_id')::uuid = v_center_a;
  select x into v_row2 from jsonb_array_elements(v_res->'merchants') x
  where x->>'entity_type' = 'merchant' and (x->>'merchant_id')::uuid = v_doc3;

  -- Centro A: $40 USD (32.000 Bs) + €40 EUR (36.000 Bs) = $85 USD / Bs 68.000,00
  -- Doctor 3: $60 USD (48.000 Bs)
  if v_row is null or v_row2 is null
     or (v_row->>'doctors_count')::int <> 2
     or v_row->>'account_number' <> '01340000000000009011'
     or (v_row->>'pending_usd')::numeric <> 85
     or (v_row->>'pending_usd_part')::numeric <> 40
     or (v_row->>'pending_eur')::numeric <> 40
     or (v_row->>'pending_ves')::numeric <> 68000.00
     or (v_row2->>'pending_usd')::numeric <> 60
     or (v_row2->>'pending_ves')::numeric <> 48000.00 then
    raise exception '6. admin_bulk_payout_sheet no consolidó bien centro + independiente: centro=% / indep=%', v_row, v_row2;
  end if;
  if exists (select 1 from jsonb_array_elements(v_res->'merchants') x where (x->>'merchant_id')::uuid in (v_doc1, v_doc2)) then
    raise exception '6. Especialistas de Centro A aparecieron sueltos en admin_bulk_payout_sheet';
  end if;

  -- Rechazar un especialista de centro enviado como línea individual
  v_failed := false;
  begin
    perform public.admin_create_bulk_payout(
      v_hoy, 'Lote inválido', '01910000000000009901',
      jsonb_build_array(jsonb_build_object(
        'merchant_id', v_doc1, 'reference', '12109999', 'amount_ves', 32000.00,
        'beneficiary_account', '01340000000000009011', 'beneficiary_id', 'J509990011',
        'beneficiary_name', 'Dr. Carlos Medina'
      ))
    );
  exception when sqlstate '22023' then
    v_failed := sqlerrm like '%pertenece a un centro médico%';
  end;
  if not v_failed then
    raise exception '6. admin_create_bulk_payout aceptó una línea individual para un médico en centro';
  end if;

  -- Crear lote mixto: 1 línea de centro (Centro A) + 1 línea independiente (Doctor 3)
  v_res := public.admin_create_bulk_payout(
    v_hoy,
    'Pago Masivo Centros Prueba',
    '01910000000000009901',
    jsonb_build_array(
      jsonb_build_object(
        'medical_center_id',   v_center_a,
        'reference',           '12100001',
        'amount_ves',          68000.00,
        'beneficiary_account', '01340000000000009011',
        'beneficiary_id',      'J509990011',
        'beneficiary_name',    'Centro Médico Salud Integral C.A.'
      ),
      jsonb_build_object(
        'merchant_id',         v_doc3,
        'reference',           '12100002',
        'amount_ves',          48000.00,
        'beneficiary_account', '01080000000000009003',
        'beneficiary_id',      'V20111003',
        'beneficiary_name',    'Luis Paredes'
      )
    )
  );
  v_lote := (v_res->>'bulk_payout_id')::uuid;
  if not (v_res->>'ok')::boolean or (v_res->>'lines')::int <> 2
     or (v_res->>'total_usd')::numeric <> 145 or (v_res->>'total_ves')::numeric <> 116000.00 then
    raise exception '6. admin_create_bulk_payout mixto inesperado: %', v_res;
  end if;

  -- Leer el lote en admin_bulk_payouts
  select b into v_row from jsonb_array_elements(public.admin_bulk_payouts(50)) b where (b->>'id')::uuid = v_lote;
  if v_row is null or jsonb_array_length(v_row->'lines') <> 2
     or exists (select 1 from jsonb_array_elements(v_row->'lines') l where l->>'state' <> 'pendiente') then
    raise exception '6. admin_bulk_payouts no devolvió las 2 líneas pendientes: %', v_row;
  end if;
  select (l->>'id')::uuid into v_line_center from jsonb_array_elements(v_row->'lines') l where l->>'entity_type' = 'center';
  select (l->>'id')::uuid into v_line_doc3 from jsonb_array_elements(v_row->'lines') l where l->>'entity_type' = 'merchant';

  -- Registrar ambas líneas atómicamente
  v_res := public.admin_register_bulk_payout(
    v_lote,
    jsonb_build_array(
      jsonb_build_object('line_id', v_line_center, 'reference', 'MAS-CTR-1'),
      jsonb_build_object('line_id', v_line_doc3,   'reference', 'MAS-DOC-3')
    ),
    'Registro masivo prueba centros'
  );
  if not (v_res->>'ok')::boolean or (v_res->>'registered')::int <> 2
     or (v_res->>'already_registered')::int <> 0
     or (v_res->>'total_usd')::numeric <> 145
     or (v_res->>'total_ves')::numeric <> 116000.00 then
    raise exception '6. admin_register_bulk_payout mixto inesperado: %', v_res;
  end if;

  -- Comprobar columnas de bulk_payout_lines y estado 'registrada'
  reset role;
  if not exists (
    select 1 from public.bulk_payout_lines
    where id = v_line_center and medical_center_id = v_center_a and merchant_id is null
      and center_payout_id is not null and payout_id is null
  ) or not exists (
    select 1 from public.bulk_payout_lines
    where id = v_line_doc3 and merchant_id = v_doc3 and medical_center_id is null
      and payout_id is not null and center_payout_id is null
  ) then
    raise exception '6. bulk_payout_lines no guardó center_payout_id / payout_id correctamente';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  select b into v_row from jsonb_array_elements(public.admin_bulk_payouts(50)) b where (b->>'id')::uuid = v_lote;
  if exists (select 1 from jsonb_array_elements(v_row->'lines') l where l->>'state' <> 'registrada') then
    raise exception '6. Las líneas del lote debían quedar en estado registrada: %', v_row;
  end if;

  -- Idempotencia: repetir el registro no registra nada dos veces
  v_res := public.admin_register_bulk_payout(
    v_lote,
    jsonb_build_array(
      jsonb_build_object('line_id', v_line_center, 'reference', 'MAS-CTR-1'),
      jsonb_build_object('line_id', v_line_doc3,   'reference', 'MAS-DOC-3')
    )
  );
  if not (v_res->>'ok')::boolean or (v_res->>'registered')::int <> 0
     or (v_res->>'already_registered')::int <> 2 or (v_res->>'total_usd')::numeric <> 0 then
    raise exception '6. admin_register_bulk_payout repetido no fue idempotente: %', v_res;
  end if;

  reset role;
  set constraints all immediate;
  set constraints all deferred;
  raise notice 'TEST 6 OK — pago masivo mixto (.xlsm) consolidado por centro + independiente e idempotente';

  -- =========================================================================
  -- 7. Métricas de administración (`admin_metricas_locales` 2 y 3 argumentos)
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- 7a. Firma de 2 argumentos: incluye medical_center_id y medical_center_name
  v_res := public.admin_metricas_locales(v_hoy, null);
  select x into v_row from jsonb_array_elements(v_res->'locales') x where (x->>'merchant_id')::uuid = v_doc1;
  select x into v_row2 from jsonb_array_elements(v_res->'locales') x where (x->>'merchant_id')::uuid = v_doc3;
  if v_row is null or v_row2 is null
     or (v_row->>'medical_center_id')::uuid <> v_center_a
     or v_row->>'medical_center_name' <> 'Centro Médico Salud Integral'
     or jsonb_typeof(v_row2->'medical_center_id') <> 'null'
     or jsonb_typeof(v_res->'totales'->'medical_center_id') <> 'null' then
    raise exception '7a. admin_metricas_locales(2 args) no devolvió centro médico bien: doc1=% / doc3=%', v_row, v_row2;
  end if;

  -- 7b. Firma de 3 argumentos filtrando por Centro A
  v_res := public.admin_metricas_locales(v_hoy, null, v_center_a);
  if (v_res->>'medical_center_id')::uuid <> v_center_a
     or jsonb_array_length(v_res->'locales') <> 2
     or jsonb_array_length(v_res->'series'->'locales') <> 2
     or jsonb_array_length(v_res->'cohortes'->'locales') <> 2
     or exists (select 1 from jsonb_array_elements(v_res->'locales') x where (x->>'merchant_id')::uuid = v_doc3) then
    raise exception '7b. admin_metricas_locales(3 args, p_center_id) no filtró por Centro A: %', v_res->'locales';
  end if;

  select x into v_row from jsonb_array_elements(v_res->'locales') x where (x->>'merchant_id')::uuid = v_doc1;
  select x into v_row2 from jsonb_array_elements(v_res->'locales') x where (x->>'merchant_id')::uuid = v_doc2;
  if (v_row->>'consumo_usd')::numeric <> 140 or (v_row->>'consumos')::int <> 2
     or (v_row2->>'consumo_usd')::numeric <> 90 or (v_row2->>'consumos')::int <> 1 then
    raise exception '7b. admin_metricas_locales(3 args) consumos inesperados: doc1=% / doc2=%', v_row, v_row2;
  end if;

  -- 7c. Un gerente de centro no accede a admin_metricas_locales (42501)
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_gerente_a::text, 'role', 'authenticated')::text, true);
  v_failed := false;
  begin
    perform public.admin_metricas_locales(v_hoy, null, v_center_a);
  exception when sqlstate '42501' then v_failed := true;
  end;
  if not v_failed then
    raise exception '7c. gerente de centro accedió a admin_metricas_locales';
  end if;

  reset role;
  raise notice 'TEST 7 OK — admin_metricas_locales (2 y 3 argumentos) con medical_center_id y medical_center_name';
  raise notice '=== TODOS LOS TESTS DE CENTROS MÉDICOS PASARON ===';
end;
$$;

set constraints all immediate;

rollback;
