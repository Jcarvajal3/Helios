-- ============================================================================
-- Helios — Prueba de humo del pago anticipado al médico y su saldo a favor
--
--   bash supabase/tests/run.sh pago_anticipado_y_saldo_smoke
--
-- Cubre 20261204120000 (docs/01 §2.21):
--   1. Adelantar las dos mitades por vencer de una orden: se crean como las
--      crearía el cron (`business_date` = `due_date` = `settlement_due_date`),
--      quedan pagadas, salen de «por vencer» y la orden ya no se revierte.
--   2. Un adelanto que no vale (sin mitad ese día, ya creada, de otro médico,
--      nada marcado) se rechaza con 22023.
--   3. Pagar de más deja saldo a favor; los bolívares calculados suman el
--      sobrante a la tasa del dólar.
--   4. El cron no repite una mitad adelantada, y la mitad que crea después se
--      lleva el saldo solo (en una orden en euros, con su `amount_cur`).
--   5. Pagar de más cubre en el momento lo que el médico tenga abierto.
--   6. Pagar de menos sigue dejando la liquidación `partial`.
--   7. Siempre: consultas + comisiones + saldo = lo transferido.
--   8. Solo el equipo lee el saldo a favor.
--
-- Las comisiones del personal se borran al crear cada orden: los montos de
-- la prueba son solo los de las mitades (la comisión se lleva el saldo igual
-- que cualquier otra liquidación).
-- ============================================================================

begin;

-- @ayudas

do $$
declare
  v_admin   uuid;
  v_ana     uuid := gen_random_uuid();
  v_beto    uuid := gen_random_uuid();
  v_m       uuid;
  v_m2      uuid;
  v_br      uuid;
  v_hoy     date := public.helios_business_date(now());
  v_ch_a    uuid;
  v_ch_b    uuid;
  v_ch_c    uuid;
  v_ch_otro uuid;
  v_d1      date;
  v_d2      date;
  v_up      jsonb;
  v_j       jsonb;
  v_b1_usd  numeric;
  v_b1_cur  numeric;
  v_s       public.settlements%rowtype;
  v_p       public.merchant_payouts%rowtype;
  v_pay3    uuid;
  v_rest    numeric;
  v_rest_c  numeric;
  v_n       integer;
  v_failed  boolean;
begin
  update public.platform_maintenance set is_active = false;
  update public.levels set monthly_limit_usd = 150 where level = 1;
  perform public.record_fx_rate(800, v_hoy, 'BCV');
  perform public.record_fx_rate(900, v_hoy, 'BCV_EUR');

  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, raw_user_meta_data)
  values (v_ana, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'ps-ana@prueba.helios.test', now(), now(), '{"full_name":"Ana Secretaria"}'),
         (v_beto, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'ps-beto@prueba.helios.test', now(), now(), '{"full_name":"Beto Secretario"}');

  v_admin := pg_temp.prueba_admin();
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_m  := (public.admin_create_merchant('Clínica Saldo', null, 'J-600000021', 'clinica')).id;
  v_m2 := (public.admin_create_merchant('Clínica Otra', null, 'J-600000022', 'clinica')).id;
  reset role;
  select id into v_br from public.merchant_branches where merchant_id = v_m and is_default;
  insert into public.merchant_users (user_id, merchant_id, branch_id, role) values (v_ana, v_m, v_br, 'cajero');

  -- Dos órdenes de la misma clínica: A en dólares, B en euros.
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ana::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V61000021');
  v_ch_a := (public.create_patient_charge(v_m, null, jsonb_build_object(
    'document', 'V61000021', 'first_name', 'Carla', 'last_name', 'Rojas',
    'birth_date', '1985-05-05', 'sex', 'F', 'phone', '04121234521', 'email', 'carla.ps@correo.com',
    'state', 'Lara', 'city', 'Barquisimeto', 'address', 'Centro',
    'reference_name', 'Luis Rojas', 'reference_phone', '04241234521', 'reference_relationship', 'Hermano'),
    100, null, null, 'ps-usd')->>'id')::uuid;
  perform public.helios_patient_eligibility(v_m, 'V61000022');
  v_ch_b := (public.create_patient_charge(v_m, null, jsonb_build_object(
    'document', 'V61000022', 'first_name', 'Rosa', 'last_name', 'Pérez',
    'birth_date', '1980-03-03', 'sex', 'F', 'phone', '04121234522', 'email', 'rosa.ps@correo.com',
    'state', 'Lara', 'city', 'Barquisimeto', 'address', 'Centro',
    'reference_name', 'Juan Pérez', 'reference_phone', '04241234522', 'reference_relationship', 'Hermano'),
    100.01, null, null, 'ps-eur', 'EUR')->>'id')::uuid;
  reset role;

  delete from public.settlements where merchant_id = v_m and reason = 'staff_commission';

  if (select status from public.charges where id = v_ch_a) <> 'confirmed'
     or (select status from public.charges where id = v_ch_b) <> 'confirmed' then
    raise exception 'Las dos órdenes debían quedar activas';
  end if;

  select settlement_due_date into v_d1 from public.installments where charge_id = v_ch_a and sequence = 1;
  select settlement_due_date into v_d2 from public.installments where charge_id = v_ch_a and sequence = 2;
  if v_d1 is null or v_d2 is null or v_d1 <= v_hoy or v_d2 <= v_d1 then
    raise exception 'Las mitades debían vencer después de hoy: % y %', v_d1, v_d2;
  end if;

  -- Lo que dice «por vencer» de B, para comparar después.
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_up := public.admin_merchant_upcoming_settlements(v_m);
  reset role;
  if jsonb_array_length(v_up) <> 4 then
    raise exception 'Debían salir 4 mitades por vencer: %', v_up;
  end if;
  select (x->>'amount_usd')::numeric, (x->>'amount_cur')::numeric into v_b1_usd, v_b1_cur
  from jsonb_array_elements(v_up) x
  where (x->>'charge_id')::uuid = v_ch_b and (x->>'due_date')::date = v_d1;

  -- =========================================================================
  -- 1. Adelantar las dos mitades de A
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.admin_report_merchant_payout(
    p_merchant_id    => v_m,
    p_settlement_ids => null,
    p_method         => 'transferencia',
    p_reference      => 'ADEL-1',
    p_adelantos      => jsonb_build_array(
      jsonb_build_object('charge_id', v_ch_a, 'due_date', v_d1),
      jsonb_build_object('charge_id', v_ch_a, 'due_date', v_d2)));
  v_up := public.admin_merchant_upcoming_settlements(v_m);
  reset role;

  if (v_j->>'adelantadas')::int <> 2 or (v_j->>'settlements')::int <> 2
     or (v_j->>'saldo_usd')::numeric <> 0 or (v_j->>'excedente_usd')::numeric <> 0
     or (v_j->>'amount_usd')::numeric <> (select coalesce(merchant_net_usd, amount_usd) from public.charges where id = v_ch_a)
     or (v_j->>'amount_ves')::numeric <> round((v_j->>'amount_usd')::numeric * 800, 2) then
    raise exception 'El adelanto de las dos mitades de A: %', v_j;
  end if;
  select count(*) into v_n from public.settlements s
  where s.charge_id = v_ch_a and s.reason = 'scheduled_installment' and s.installment_id is null
    and s.status = 'paid' and s.paid_usd = s.amount_usd
    and s.business_date = s.due_date and s.due_date in (v_d1, v_d2);
  if v_n <> 2 then
    raise exception 'Las dos mitades de A debían existir como las del cron y pagadas (hay %)', v_n;
  end if;
  if exists (select 1 from jsonb_array_elements(v_up) x where (x->>'charge_id')::uuid = v_ch_a)
     or jsonb_array_length(v_up) <> 2 then
    raise exception 'Las mitades de A ya no estaban por vencer: %', v_up;
  end if;
  if public.helios_charge_reverse_blocker(v_ch_a) is null
     or public.helios_charge_reverse_blocker(v_ch_a) not like 'No se puede revertir: al local ya se le transfirió%' then
    raise exception 'Con una mitad adelantada la orden no debía revertirse: %', public.helios_charge_reverse_blocker(v_ch_a);
  end if;
  raise notice 'TEST 1 OK — las mitades de A, adelantadas, pagadas y fuera de «por vencer»; A ya no se revierte';

  -- =========================================================================
  -- 2. Adelantos que no valen
  -- =========================================================================
  -- Otra clínica con su propia orden.
  insert into public.merchant_users (user_id, merchant_id, branch_id, role)
  values (v_beto, v_m2, (select id from public.merchant_branches where merchant_id = v_m2 and is_default), 'cajero');
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_beto::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m2, 'V61000023');
  v_ch_otro := (public.create_patient_charge(v_m2, null, jsonb_build_object(
    'document', 'V61000023', 'first_name', 'Marta', 'last_name', 'Gil',
    'birth_date', '1979-02-02', 'sex', 'F', 'phone', '04121234523', 'email', 'marta.ps@correo.com',
    'state', 'Lara', 'city', 'Barquisimeto', 'address', 'Centro',
    'reference_name', 'Pedro Gil', 'reference_phone', '04241234523', 'reference_relationship', 'Hermano'),
    50, null, null, 'ps-otro')->>'id')::uuid;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- Ya creada (la primera mitad de A).
  begin
    perform public.admin_report_merchant_payout(p_merchant_id => v_m, p_settlement_ids => null,
      p_method => 'transferencia', p_adelantos => jsonb_build_array(jsonb_build_object('charge_id', v_ch_a, 'due_date', v_d1)));
    raise exception 'Adelantar una mitad ya creada debía fallar';
  exception when sqlstate '22023' then
    if sqlerrm <> 'Esa mitad ya no está por vencer o no es de este médico' then
      raise exception 'Texto inesperado (mitad ya creada): %', sqlerrm;
    end if;
  end;
  -- Un día que no es de ninguna mitad.
  begin
    perform public.admin_report_merchant_payout(p_merchant_id => v_m, p_settlement_ids => null,
      p_method => 'transferencia', p_adelantos => jsonb_build_array(jsonb_build_object('charge_id', v_ch_b, 'due_date', v_d1 + 1)));
    raise exception 'Un día sin mitad debía fallar';
  exception when sqlstate '22023' then
    if sqlerrm <> 'Esa mitad ya no está por vencer o no es de este médico' then
      raise exception 'Texto inesperado (día sin mitad): %', sqlerrm;
    end if;
  end;
  -- Ya pasó.
  begin
    perform public.admin_report_merchant_payout(p_merchant_id => v_m, p_settlement_ids => null,
      p_method => 'transferencia', p_adelantos => jsonb_build_array(jsonb_build_object('charge_id', v_ch_b, 'due_date', v_hoy - 1)));
    raise exception 'Una mitad de ayer debía fallar';
  exception when sqlstate '22023' then
    null;
  end;
  -- De otro médico.
  begin
    perform public.admin_report_merchant_payout(p_merchant_id => v_m, p_settlement_ids => null,
      p_method => 'transferencia', p_adelantos => jsonb_build_array(jsonb_build_object(
        'charge_id', v_ch_otro,
        'due_date', (select settlement_due_date from public.installments where charge_id = v_ch_otro and sequence = 1))));
    raise exception 'La mitad de otro médico debía fallar';
  exception when sqlstate '22023' then
    if sqlerrm <> 'Esa mitad ya no está por vencer o no es de este médico' then
      raise exception 'Texto inesperado (otro médico): %', sqlerrm;
    end if;
  end;
  -- Basura en vez de una mitad.
  begin
    perform public.admin_report_merchant_payout(p_merchant_id => v_m, p_settlement_ids => null,
      p_method => 'transferencia', p_adelantos => '[{"charge_id": "no", "due_date": "ayer"}]'::jsonb);
    raise exception 'Una mitad ilegible debía fallar';
  exception when sqlstate '22023' then
    null;
  end;
  -- Nada marcado ni adelantado.
  begin
    perform public.admin_report_merchant_payout(p_merchant_id => v_m, p_settlement_ids => '{}'::uuid[],
      p_method => 'transferencia', p_adelantos => '[]'::jsonb);
    raise exception 'Sin nada marcado debía fallar';
  exception when sqlstate '22023' then
    if sqlerrm <> 'Selecciona al menos una liquidación' then
      raise exception 'Texto inesperado (nada marcado): %', sqlerrm;
    end if;
  end;
  reset role;
  if exists (select 1 from public.settlements
             where charge_id in (v_ch_b, v_ch_otro) and reason = 'scheduled_installment') then
    raise exception 'Un adelanto rechazado no debía dejar ninguna liquidación';
  end if;
  raise notice 'TEST 2 OK — los adelantos que no valen se rechazan sin dejar nada';

  -- =========================================================================
  -- 3. Pagar de más: la primera mitad de B y $20 de saldo a favor
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- 3a. Con techo: no más de lo que Helios le debe en total (un 5000 por 50).
  begin
    perform public.admin_report_merchant_payout(
      p_merchant_id => v_m, p_settlement_ids => null, p_method => 'transferencia',
      p_reference => 'ADEL-TECHO', p_amount_usd => 1000000,
      p_adelantos => jsonb_build_array(jsonb_build_object('charge_id', v_ch_b, 'due_date', v_d1)));
    raise exception 'Pagar $1.000.000 a un médico debía rechazarse';
  exception when sqlstate '22023' then
    if sqlerrm not like 'No puedes pagarle % a este médico: Helios le debe % en total%' then
      raise exception 'Texto inesperado (techo del saldo): %', sqlerrm;
    end if;
  end;

  v_j := public.admin_report_merchant_payout(
    p_merchant_id => v_m, p_settlement_ids => null, p_method => 'transferencia',
    p_reference => 'ADEL-B1', p_amount_usd => v_b1_usd + 20,
    p_adelantos => jsonb_build_array(jsonb_build_object('charge_id', v_ch_b, 'due_date', v_d1)));
  v_pay3 := (v_j->>'payout_id')::uuid;

  if (v_j->>'excedente_usd')::numeric <> 20 or (v_j->>'saldo_usd')::numeric <> 20
     or (v_j->>'saldo_transferencia_usd')::numeric <> 20 or (v_j->>'adelantadas')::int <> 1
     or (v_j->>'amount_eur')::numeric <> v_b1_cur
     or (v_j->>'amount_ves')::numeric <> round(v_b1_cur * 900, 2) + round(20 * 800, 2) then
    raise exception 'Pagar de más debía dejar $20 a favor y sumarlos en bolívares a la tasa del dólar: %', v_j;
  end if;
  select * into v_p from public.merchant_payouts where id = v_pay3;
  if v_p.saldo_usd <> 20 or v_p.consultas_usd <> v_b1_usd or v_p.amount_usd <> v_b1_usd + 20 then
    raise exception 'La transferencia debía guardar $20 de saldo y la mitad como consultas: %', to_jsonb(v_p);
  end if;
  v_j := public.admin_merchant_saldo_a_favor(v_m);
  if (v_j->>'saldo_usd')::numeric <> 20 or jsonb_array_length(v_j->'transferencias') <> 1
     or (v_j->'transferencias'->0->>'payout_id')::uuid <> v_pay3
     or (v_j->'transferencias'->0->>'saldo_usd')::numeric <> 20 then
    raise exception 'El saldo a favor del médico debía ser $20 de esa transferencia: %', v_j;
  end if;
  reset role;
  raise notice 'TEST 3 OK — pagar de más deja $20 a favor, y los Bs los suman a la tasa del dólar';

  -- =========================================================================
  -- 4. El cron no repite lo adelantado; la mitad nueva se lleva el saldo
  -- =========================================================================
  -- (El cron también crea las mitades de la orden de la otra clínica: se
  -- cuenta por orden, no lo que devuelve.)
  perform public.run_scheduled_settlements(v_d1);
  if (select count(*) from public.settlements
      where charge_id in (v_ch_a, v_ch_b) and reason = 'scheduled_installment' and business_date = v_d1) <> 2 then
    raise exception 'El cron repitió una mitad adelantada';
  end if;

  perform public.run_scheduled_settlements(v_d2);
  if (select count(*) from public.settlements
      where charge_id = v_ch_a and reason = 'scheduled_installment' and business_date = v_d2) <> 1
     or (select count(*) from public.settlements
         where charge_id = v_ch_b and reason = 'scheduled_installment' and business_date = v_d2) <> 1 then
    raise exception 'El día de la segunda mitad el cron debía crear solo la de B';
  end if;
  select * into v_s from public.settlements
  where charge_id = v_ch_b and reason = 'scheduled_installment' and business_date = v_d2;

  -- El saldo se aplica al final de la transacción; aquí, ya.
  set constraints settlements_aplica_el_saldo immediate;
  set constraints settlements_aplica_el_saldo deferred;

  if (select status from public.settlements where id = v_s.id) <> 'partial'
     or (select paid_usd from public.settlements where id = v_s.id) <> 20
     or (select paid_cur from public.settlements where id = v_s.id) <> round(20 * v_s.amount_cur / v_s.amount_usd, 2)
     or v_s.currency <> 'EUR' then
    raise exception 'La segunda mitad de B debía llevarse los $20 en euros: %',
      (select to_jsonb(s) from public.settlements s where s.id = v_s.id);
  end if;
  if not exists (
    select 1 from public.merchant_payout_items
    where payout_id = v_pay3 and settlement_id = v_s.id and del_saldo
      and amount_usd = 20 and currency = 'EUR' and amount_cur = round(20 * v_s.amount_cur / v_s.amount_usd, 2)) then
    raise exception 'El saldo aplicado debía quedar como item de la transferencia original, del saldo';
  end if;
  select * into v_p from public.merchant_payouts where id = v_pay3;
  if v_p.saldo_usd <> 0 or v_p.consultas_usd <> v_p.amount_usd then
    raise exception 'La transferencia debía quedar sin saldo y toda en consultas: %', to_jsonb(v_p);
  end if;
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.admin_payout_detail(v_pay3);
  if (v_j->>'saldo_usd')::numeric <> 0
     or (select count(*) from jsonb_array_elements(v_j->'items') x where (x->>'del_saldo')::boolean) <> 1 then
    raise exception 'El detalle debía decir el saldo y el item pagado con él: %', v_j;
  end if;
  if jsonb_array_length(public.admin_merchant_upcoming_settlements(v_m)) <> 0
     or (public.admin_merchant_saldo_a_favor(v_m)->>'saldo_usd')::numeric <> 0 then
    raise exception 'Sin nada por vencer ni saldo a favor';
  end if;
  reset role;
  raise notice 'TEST 4 OK — el cron no repite lo adelantado y la mitad nueva (en euros) se lleva el saldo';

  -- =========================================================================
  -- 5. Pagar de más cubre en el momento lo que haya abierto
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ana::text, 'role', 'authenticated')::text, true);
  perform public.helios_patient_eligibility(v_m, 'V61000024');
  v_ch_c := (public.create_patient_charge(v_m, null, jsonb_build_object(
    'document', 'V61000024', 'first_name', 'Elena', 'last_name', 'Mora',
    'birth_date', '1990-01-01', 'sex', 'F', 'phone', '04121234524', 'email', 'elena.ps@correo.com',
    'state', 'Lara', 'city', 'Barquisimeto', 'address', 'Centro',
    'reference_name', 'Ana Mora', 'reference_phone', '04241234524', 'reference_relationship', 'Hermana'),
    100, null, null, 'ps-c')->>'id')::uuid;
  reset role;
  delete from public.settlements where merchant_id = v_m and reason = 'staff_commission';

  perform public.run_scheduled_settlements(
    (select settlement_due_date from public.installments where charge_id = v_ch_c and sequence = 1));

  select amount_usd - paid_usd, coalesce(amount_cur, amount_usd) - paid_cur into v_rest, v_rest_c
  from public.settlements where id = v_s.id;

  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.admin_report_merchant_payout(v_m, array[v_s.id], 'pago_movil', 'MAS-30',
                                             null, null, null, v_rest + 30, v_hoy, null);
  reset role;

  if (v_j->>'excedente_usd')::numeric <> 30 or (v_j->>'saldo_usd')::numeric <> 0
     or (v_j->>'saldo_transferencia_usd')::numeric <> 0
     or (v_j->>'consultas_usd')::numeric <> v_rest + 30
     or (v_j->>'amount_ves')::numeric <> round(v_rest_c * 900, 2) + round(30 * 800, 2) then
    raise exception 'Los $30 de más debían cubrir en el momento la mitad de C: %', v_j;
  end if;
  if (select status from public.settlements where id = v_s.id) <> 'paid' then
    raise exception 'La segunda mitad de B debía quedar pagada';
  end if;
  select * into v_s from public.settlements
  where charge_id = v_ch_c and reason = 'scheduled_installment';
  if v_s.status <> 'partial' or v_s.paid_usd <> 30
     or not exists (select 1 from public.merchant_payout_items
                    where payout_id = (v_j->>'payout_id')::uuid and settlement_id = v_s.id and del_saldo and amount_usd = 30) then
    raise exception 'La mitad de C debía llevarse los $30 de más: %', to_jsonb(v_s);
  end if;
  raise notice 'TEST 5 OK — pagar de más cubre en el momento la mitad abierta de C';

  -- =========================================================================
  -- 6. Pagar de menos: sigue a medias
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.admin_report_merchant_payout(v_m, array[v_s.id], 'transferencia', 'MENOS-5',
                                             null, null, null, 5, v_hoy, null);
  reset role;
  if (v_j->>'saldo_usd')::numeric <> 0 or (v_j->>'excedente_usd')::numeric <> 0
     or (select status from public.settlements where id = v_s.id) <> 'partial'
     or (select paid_usd from public.settlements where id = v_s.id) <> 35 then
    raise exception 'Pagar de menos debía dejar la mitad de C a medias ($35): %', v_j;
  end if;
  raise notice 'TEST 6 OK — pagar de menos deja la liquidación a medias';

  -- =========================================================================
  -- 7. Lo transferido = consultas + comisiones + saldo; libro cuadrado
  -- =========================================================================
  if exists (select 1 from public.merchant_payouts
             where merchant_id = v_m and consultas_usd + comisiones_usd + saldo_usd <> amount_usd) then
    raise exception 'Alguna transferencia no cuadra con su reparto';
  end if;
  if exists (
    select 1 from public.merchant_payouts p
    where p.merchant_id = v_m
      and p.amount_usd - p.saldo_usd <> (select coalesce(sum(it.amount_usd), 0)
                                         from public.merchant_payout_items it where it.payout_id = p.id)) then
    raise exception 'Los items de alguna transferencia no suman lo repartido';
  end if;
  if exists (select 1 from public.settlements where merchant_id = v_m
             and paid_usd <> (select coalesce(sum(it.amount_usd), 0) from public.merchant_payout_items it
                              where it.settlement_id = settlements.id)) then
    raise exception 'Lo pagado de alguna liquidación no coincide con sus items';
  end if;
  raise notice 'TEST 7 OK — cada transferencia cuadra con su reparto y su saldo';

  -- =========================================================================
  -- 8. Solo el equipo lee el saldo
  -- =========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ana::text, 'role', 'authenticated')::text, true);
  v_failed := false;
  begin
    perform public.admin_merchant_saldo_a_favor(v_m);
  exception when sqlstate '42501' then
    v_failed := true;
  end;
  if not v_failed then
    raise exception 'Una secretaria no debía leer el saldo a favor';
  end if;
  v_failed := false;
  begin
    perform public.admin_report_merchant_payout(p_merchant_id => v_m, p_settlement_ids => null,
      p_method => 'transferencia', p_adelantos => jsonb_build_array(jsonb_build_object('charge_id', v_ch_c, 'due_date', v_d2)));
  exception when others then
    v_failed := true;
  end;
  reset role;
  if not v_failed then
    raise exception 'Una secretaria no debía adelantar una mitad';
  end if;
  raise notice 'TEST 8 OK — solo el equipo';

  raise notice '=== TODOS LOS TESTS DEL PAGO ANTICIPADO Y EL SALDO A FAVOR PASARON ===';
end $$;

set constraints all immediate;

rollback;
