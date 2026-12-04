-- ============================================================================
-- Helios — El médico cobra antes y con saldo a favor
--
-- Dos pedidos de quien le paga a los médicos (2026-12-04):
--
-- 1. «No me deja ingresar un pago si no estamos en fecha; una doctora me
--    pidió que le pagara antes.» Las dos mitades del médico (días 8 y 15,
--    `installments.settlement_due_date`) solo existían como liquidación
--    (`settlements`) cuando el cron `run_scheduled_settlements_batch` las
--    creaba ese día. Antes de eso eran «por vencer»
--    (`admin_merchant_upcoming_settlements`) y no se podían meter en una
--    transferencia.
--
--    Ahora `admin_report_merchant_payout` recibe `p_adelantos`: las mitades
--    por vencer que se pagan ya, `[{charge_id, due_date}]`. La RPC crea cada
--    una AHORA exactamente como la crearía el cron en su día (mismo monto,
--    `installment_id` null, `reason` 'scheduled_installment', `business_date`
--    = `due_date` = su `settlement_due_date`, `pending`) y la paga con lo
--    demás. Como la fila es idéntica a la del cron, el cron (que mira si ya
--    hay una con esa orden y ese `business_date`) no la repite y la lista de
--    «por vencer» deja de mostrarla, sin tocar ninguno de los dos. La regla
--    del monto vive en un solo sitio, `helios_crear_mitad_del_medico`, que
--    usan el cron y el adelanto. Con una mitad pagada la orden ya no se
--    revierte (20260925142000), igual que si se hubiera pagado en su fecha.
--
-- 2. «Si coloco un monto transferido mayor o menor, que me descuente la
--    próxima o me aumente.» Pagar de menos ya funcionaba: la última
--    liquidación queda `partial` y el resto sigue pendiente. Pagar de más
--    estaba prohibido («No puedes registrar X cuando lo marcado suma Y»).
--    Decisión de Javier: el sobrante es un **saldo a favor del médico**, que
--    se aplica SOLO a lo que tiene pendiente (de lo más antiguo a lo más
--    nuevo: `due_date`, `id`), en el momento y cada vez que nace una
--    liquidación nueva suya (la mitad del cron, la comisión del personal, un
--    adelanto). Así «Toca pagar», el archivo del banco, la previsión y todo
--    lo que lee `amount_usd - paid_usd` ya muestran el descuento sin cambiar.
--
--    - `merchant_payouts.saldo_usd`: lo de esa transferencia que todavía no
--      cubre ninguna liquidación. Invariante: `consultas_usd + comisiones_usd
--      + saldo_usd = amount_usd`.
--    - `merchant_payout_items.del_saldo`: la parte que se pagó con el
--      sobrante (en la transferencia ORIGINAL, aunque se aplique días
--      después). `created_at`: cuándo.
--    - `helios_aplicar_saldo_a_favor(merchant)`: reparte el saldo. La llama
--      la RPC del pago al final y un constraint trigger DIFERIDO al insertar
--      cualquier liquidación (se aplica al final de la transacción: así la
--      comisión del personal ya tiene su fila en `staff_commissions` cuando
--      queda pagada, y un fallo no tumba el cron: se avisa con un WARNING).
--    - `admin_merchant_saldo_a_favor(merchant)`: cuánto tiene a favor y de
--      qué transferencias.
--    - Los bolívares calculados (sin `p_amount_ves`) suman el sobrante a la
--      tasa del dólar del día del pago.
--    - El libro no cambia: la transferencia entera es debe en
--      `merchant_payable` y haber en `cash`. El acreedor del médico ya se
--      abonó entero al confirmar la orden, así que el sobrante solo adelanta
--      lo que ya se le debe; si un día se le pagara más que todo lo que se le
--      debe, `merchant_payable` quedaría con saldo deudor (no hay ninguna
--      restricción que lo impida: es lo que el médico le debe a Helios).
--    - El correo a la clínica dice la parte que queda como adelanto de sus
--      próximos pagos.
--
-- Se leen con: `admin_merchant_payouts` (+ `saldo_usd`), `admin_payout_detail`
-- (+ `saldo_usd`, cada item + `del_saldo`).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Columnas
-- ---------------------------------------------------------------------------

alter table public.merchant_payouts
  add column if not exists saldo_usd numeric(18,4) not null default 0;

alter table public.merchant_payouts
  add constraint merchant_payouts_saldo_usd_check check (saldo_usd >= 0 and saldo_usd <= amount_usd);

comment on column public.merchant_payouts.saldo_usd is
  'Saldo a favor del médico: lo de esta transferencia que todavía no cubre ninguna liquidación (se pagó de más). Se aplica solo a sus liquidaciones abiertas (helios_aplicar_saldo_a_favor). consultas_usd + comisiones_usd + saldo_usd = amount_usd.';

-- Las transferencias con saldo de un médico: lo mira el trigger de cada
-- liquidación nueva, que casi siempre no encuentra nada.
create index if not exists merchant_payouts_saldo_idx
  on public.merchant_payouts (merchant_id)
  where saldo_usd > 0;

alter table public.merchant_payout_items
  add column if not exists del_saldo  boolean not null default false,
  add column if not exists created_at timestamptz;

-- Las de antes: cuando se registró su transferencia.
update public.merchant_payout_items it
   set created_at = p.created_at
  from public.merchant_payouts p
 where p.id = it.payout_id
   and it.created_at is null;

alter table public.merchant_payout_items
  alter column created_at set default now(),
  alter column created_at set not null;

comment on column public.merchant_payout_items.del_saldo is
  'true: esta parte se pagó con el saldo a favor que dejó la transferencia (lo que se pagó de más), no con lo que se marcó al registrarla.';

-- ---------------------------------------------------------------------------
-- 2. La mitad del médico, en un solo sitio
-- ---------------------------------------------------------------------------
-- El cuerpo es el del cron de 20261117202000 (una orden, un día): las
-- condiciones vigentes el día de la orden, la idempotencia por orden y día,
-- el monto `neto × per_installment_pct / 100` con tope en lo que falta del
-- neto (la comisión del personal no cuenta). Devuelve el id de la liquidación
-- creada, o null si no tocaba (política que no es `scheduled`, ya existe,
-- nada que liquidar, orden que no está activa, paciente de prueba: el
-- trigger `settlements_aa_paciente_de_prueba` la descarta).
--
-- El candado por orden: el cron y un adelanto de la misma mitad a la vez no
-- la crean dos veces.

create or replace function public.helios_crear_mitad_del_medico(p_charge_id uuid, p_due_date date)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_c      record;
  v_terms  public.merchant_terms;
  v_amount numeric(18,4);
  v_room   numeric(18,4);
  v_id     uuid;
begin
  if p_charge_id is null or p_due_date is null then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('helios_mitad_del_medico:' || p_charge_id::text, 0));

  select c.id, c.merchant_id, c.business_date, c.status,
         coalesce(c.merchant_net_usd, c.amount_usd) as net_usd
    into v_c
  from public.charges c
  where c.id = p_charge_id;

  if not found or v_c.status <> 'confirmed' then
    return null;
  end if;

  select * into v_terms
  from public.helios_terms_at(v_c.merchant_id, coalesce(v_c.business_date, p_due_date));

  if coalesce(v_terms.policy::text, '') <> 'scheduled' then
    return null;
  end if;

  if exists (
    select 1 from public.settlements
    where charge_id = p_charge_id
      and reason = 'scheduled_installment'
      and business_date = p_due_date
  ) then
    return null;
  end if;

  v_amount := round(v_c.net_usd * v_terms.per_installment_pct / 100, 4);

  -- Por una orden nunca se devenga más que su neto. La comisión del personal
  -- no es parte del neto de la consulta y no cuenta.
  select v_c.net_usd - coalesce(sum(s.amount_usd), 0)
    into v_room
  from public.settlements s
  where s.charge_id = p_charge_id
    and s.reason <> 'staff_commission';

  v_amount := least(v_amount, v_room);

  if v_amount <= 0 then
    return null;
  end if;

  insert into public.settlements
    (merchant_id, charge_id, installment_id, reason, amount_usd, business_date, due_date, status)
  values
    (v_c.merchant_id, p_charge_id, null, 'scheduled_installment',
     v_amount, p_due_date, p_due_date, 'pending')
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.helios_crear_mitad_del_medico(uuid, date) is
  'Crea la mitad del médico de una orden para un día (su settlement_due_date), como siempre la creó el cron: mismo monto, idempotente por orden y día. Devuelve el id o null si no tocaba. Interna: la usan run_scheduled_settlements_batch y el adelanto de admin_report_merchant_payout.';

revoke all on function public.helios_crear_mitad_del_medico(uuid, date) from public, anon, authenticated;

-- El cron, igual que en 20261117202000, pero la mitad la crea la función de
-- arriba. Única diferencia visible: `created` ya no cuenta la mitad de un
-- paciente de prueba que el trigger descartaba (antes contaba el insert
-- aunque no escribiera nada).
create or replace function public.run_scheduled_settlements_batch(p_business_date date, p_after uuid, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_charge  record;
  v_last    uuid := p_after;
  v_seen    integer := 0;
  v_created integer := 0;
begin
  for v_charge in
    select distinct c.id as charge_id, c.merchant_id
    from public.installments i
    join public.charges c on c.id = i.charge_id
    where i.settlement_due_date = p_business_date
      and c.status = 'confirmed'
      and c.id > p_after
    order by c.id
    limit p_limit
  loop
    v_last := v_charge.charge_id;
    v_seen := v_seen + 1;

    begin
      if public.helios_crear_mitad_del_medico(v_charge.charge_id, p_business_date) is not null then
        v_created := v_created + 1;
      end if;
    exception when others then
      raise warning 'Liquidación programada fallida para el consumo % (comercio %): %',
        v_charge.charge_id, v_charge.merchant_id, sqlerrm;
    end;
  end loop;

  return jsonb_build_object('last', v_last, 'seen', v_seen, 'created', v_created);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. El saldo a favor se aplica solo
-- ---------------------------------------------------------------------------
-- Las transferencias del médico con saldo, de la más vieja a la más nueva,
-- cubren sus liquidaciones abiertas de la más antigua a la más nueva. Cada
-- parte, como en el reparto del pago: en la moneda de la liquidación, lo que
-- falta si la salda, la proporción si no. Va como item de la transferencia
-- que tenía el saldo, con `del_saldo`. Devuelve el saldo que le queda al
-- médico.
--
-- El candado por médico (el mismo que toma el registro del pago) pone en fila
-- a dos que reparten a la vez.

create or replace function public.helios_aplicar_saldo_a_favor(p_merchant_id uuid)
returns numeric
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payouts    uuid[];
  v_saldos     numeric[];
  v_antes      numeric[];
  v_n          integer;
  v_k          integer := 1;
  v_s          record;
  v_falta      numeric(18,4);
  v_paid       numeric(18,4);
  v_paid_c     numeric(18,4);
  v_aplicado   numeric(18,4);
  v_aplicado_c numeric(18,4);
  v_saldada    boolean;
  v_i          integer;
begin
  if p_merchant_id is null then
    return 0;
  end if;

  if not exists (
    select 1 from public.merchant_payouts
    where merchant_id = p_merchant_id and saldo_usd > 0
  ) then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('helios_saldo_a_favor:' || p_merchant_id::text, 0));

  perform 1 from public.merchant_payouts
  where merchant_id = p_merchant_id and saldo_usd > 0
  for update;

  select array_agg(q.id order by q.dia, q.created_at, q.id),
         array_agg(q.saldo_usd order by q.dia, q.created_at, q.id)
    into v_payouts, v_saldos
  from (
    select id, coalesce(paid_on, business_date) as dia, created_at, saldo_usd
    from public.merchant_payouts
    where merchant_id = p_merchant_id and saldo_usd > 0
  ) q;

  v_n := coalesce(array_length(v_payouts, 1), 0);
  if v_n = 0 then
    return 0;
  end if;
  v_antes := v_saldos;

  for v_s in
    select id, amount_usd, paid_usd, currency,
           coalesce(amount_cur, amount_usd) as amount_cur, paid_cur
    from public.settlements
    where merchant_id = p_merchant_id
      and status in ('pending', 'partial')
      and amount_usd > paid_usd
      -- La comisión del personal nace al confirmar la orden con la fecha de
      -- la primera mitad: si el saldo la pagara ese mismo día, la orden ya
      -- no se podría revertir (helios_charge_reverse_blocker) sin que se le
      -- haya transferido nada. Se cubre en su día, cuando el cron crea la
      -- mitad y este reparto vuelve a correr.
      and (reason <> 'staff_commission' or due_date <= public.helios_business_date(now()))
    order by due_date, id
    -- La que tenga otro (un pago masivo que la está registrando) se queda
    -- para la próxima vez: esperarla invierte el orden de los bloqueos.
    for update skip locked
  loop
    exit when v_k > v_n;

    v_paid   := v_s.paid_usd;
    v_paid_c := v_s.paid_cur;
    v_falta  := v_s.amount_usd - v_paid;
    v_saldada := false;

    while v_falta > 0 and v_k <= v_n and not v_saldada loop
      if v_saldos[v_k] <= 0 then
        v_k := v_k + 1;
        continue;
      end if;

      v_aplicado := least(v_falta, v_saldos[v_k]);
      v_saldada  := v_paid + v_aplicado >= v_s.amount_usd - 0.005;
      v_aplicado_c := case
        when v_saldada then v_s.amount_cur - v_paid_c
        else round(v_aplicado * v_s.amount_cur / v_s.amount_usd, 2)
      end;

      -- Al quedar 'paid', `settlements_sync_staff_commission` marca la
      -- comisión del personal como pagada.
      update public.settlements
         set paid_usd = paid_usd + v_aplicado,
             paid_cur = paid_cur + v_aplicado_c,
             status = case when v_saldada then 'paid'::public.settlement_status
                           else 'partial'::public.settlement_status end
       where id = v_s.id;

      -- Una transferencia nunca reparte dos veces a la misma liquidación (si
      -- la dejó a medias es porque se quedó sin nada), pero por si acaso la
      -- parte se suma al item que ya hubiera.
      insert into public.merchant_payout_items as it
        (payout_id, settlement_id, amount_usd, currency, amount_cur, del_saldo)
      values
        (v_payouts[v_k], v_s.id, v_aplicado, v_s.currency, v_aplicado_c, true)
      on conflict (payout_id, settlement_id) do update
        set amount_usd = it.amount_usd + excluded.amount_usd,
            amount_cur = coalesce(it.amount_cur, 0) + excluded.amount_cur;

      v_paid   := v_paid + v_aplicado;
      v_paid_c := v_paid_c + v_aplicado_c;
      v_falta  := v_falta - v_aplicado;
      v_saldos[v_k] := v_saldos[v_k] - v_aplicado;
    end loop;
  end loop;

  -- Cada transferencia que repartió: su saldo y su desglose.
  for v_i in 1 .. v_n loop
    continue when v_saldos[v_i] = v_antes[v_i];

    update public.merchant_payouts p
       set saldo_usd = greatest(v_saldos[v_i], 0),
           consultas_usd = d.consultas,
           comisiones_usd = d.comisiones
      from (
        select coalesce(sum(it.amount_usd) filter (where s.reason <> 'staff_commission'), 0) as consultas,
               coalesce(sum(it.amount_usd) filter (where s.reason = 'staff_commission'), 0) as comisiones
        from public.merchant_payout_items it
        join public.settlements s on s.id = it.settlement_id
        where it.payout_id = v_payouts[v_i]
      ) d
     where p.id = v_payouts[v_i];
  end loop;

  return (
    select coalesce(sum(saldo_usd), 0)
    from public.merchant_payouts
    where merchant_id = p_merchant_id and saldo_usd > 0
  );
end;
$$;

comment on function public.helios_aplicar_saldo_a_favor(uuid) is
  'Aplica el saldo a favor del médico (merchant_payouts.saldo_usd, de la transferencia más vieja a la más nueva) a sus liquidaciones abiertas, de la más antigua a la más nueva. Items con del_saldo en la transferencia original. Devuelve el saldo que le queda. Interna.';

revoke all on function public.helios_aplicar_saldo_a_favor(uuid) from public, anon, authenticated;

-- Cada liquidación nueva (la mitad del cron, la comisión del personal, un
-- adelanto) se lleva el saldo que haya. DIFERIDO, al final de la
-- transacción: la comisión del personal inserta su `staff_commissions`
-- después de su liquidación, y el cron corre cada orden en su propio bloque
-- de excepción. Un fallo aquí no tumba nada: queda un WARNING y el saldo se
-- aplica con la siguiente liquidación o el siguiente pago.
create or replace function public.helios_settlement_aplica_el_saldo()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Si otro tiene el turno de este médico (un pago en curso), no se le
  -- espera: ese pago reparte el saldo al terminar, y si no, la próxima
  -- liquidación. Esperar aquí, con el cron sosteniendo el candado de la
  -- orden, es como se cruzan dos bloqueos.
  if exists (
    select 1 from public.merchant_payouts
    where merchant_id = new.merchant_id and saldo_usd > 0
  ) and pg_try_advisory_xact_lock(hashtextextended('helios_saldo_a_favor:' || new.merchant_id::text, 0)) then
    begin
      perform public.helios_aplicar_saldo_a_favor(new.merchant_id);
    exception when others then
      raise warning 'saldo a favor: no se pudo aplicar al médico % (liquidación %): %',
        new.merchant_id, new.id, sqlerrm;
    end;
  end if;
  return null;
end;
$$;

revoke all on function public.helios_settlement_aplica_el_saldo() from public, anon, authenticated;

drop trigger if exists settlements_aplica_el_saldo on public.settlements;
create constraint trigger settlements_aplica_el_saldo
  after insert on public.settlements
  deferrable initially deferred
  for each row execute function public.helios_settlement_aplica_el_saldo();

-- ---------------------------------------------------------------------------
-- 4. El pago al médico: adelantos y saldo a favor
-- ---------------------------------------------------------------------------
-- Cuerpo de 20261007000200 con:
--   - `p_adelantos`: mitades por vencer que se crean ahora y se pagan.
--   - Sin el freno de pagar de más: el sobrante queda en `saldo_usd` y se
--     aplica al final a lo que el médico tenga abierto.
--   - Los bolívares calculados suman el sobrante a la tasa del dólar.
--   - Bitácora y respuesta con el saldo y los adelantos.
-- Una firma nueva crearía otra sobrecarga: se borra la de 10 argumentos. El
-- pago masivo la llama con nombres y sigue igual.

drop function if exists public.admin_report_merchant_payout(uuid, uuid[], text, text, numeric, numeric, text, numeric, date, text);

create function public.admin_report_merchant_payout(
  p_merchant_id    uuid,
  p_settlement_ids uuid[],
  p_method         text,
  p_reference      text default null,
  p_amount_ves     numeric default null,
  p_fx_rate        numeric default null,
  p_note           text default null,
  p_amount_usd     numeric default null,
  p_paid_on        date default null,
  p_receipt_path   text default null,
  p_adelantos      jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, ledger, audit, pg_temp
as $$
declare
  v_actor       uuid := auth.uid();
  v_ids         uuid[] := coalesce(p_settlement_ids, '{}'::uuid[]);
  v_pendiente   numeric(18,4);
  v_total       numeric(18,4);
  v_restante    numeric(18,4);
  v_aplicado    numeric(18,4);
  v_aplicado_c  numeric(18,4);
  v_excedente   numeric(18,4) := 0;
  v_debe        numeric(18,4);
  v_saldo_med   numeric(18,4);
  v_count       integer;
  v_bdate       date;
  v_paid_on     date;
  v_payout      public.merchant_payouts%rowtype;
  v_tx          uuid;
  v_acct_pay    uuid;
  v_acct_cash   uuid;
  v_fx          numeric;
  v_fx_eur      numeric;
  v_ves         numeric;
  v_fila        record;
  v_consultas   numeric(18,4);
  v_comisiones  numeric(18,4);
  v_parte_usd   numeric(18,4) := 0;
  v_parte_eur   numeric(18,4) := 0;
  v_hay_usd     boolean;
  v_hay_eur     boolean;
  v_note        text := nullif(trim(coalesce(p_note, '')), '');
  v_adelanto    jsonb;
  v_ad_charge   uuid;
  v_ad_due      date;
  v_ad_id       uuid;
  v_adelantos   jsonb := '[]'::jsonb;
  v_lista       jsonb;
begin
  perform public.helios_assert_super_admin('registrar pagos a comercios');

  -- PODA (Helios): el método 'boveda' se fue con la bóveda.
  if p_method = 'boveda' then
    raise exception 'Helios no tiene bóveda: registra la transferencia' using errcode = '22023';
  end if;

  -- Sin adelantos: null, el null de JSON o una lista vacía.
  if coalesce(jsonb_typeof(p_adelantos), 'null') not in ('array', 'null') then
    raise exception 'Las mitades por adelantar van en una lista' using errcode = '22023';
  end if;
  v_lista := case when jsonb_typeof(p_adelantos) = 'array' then p_adelantos else '[]'::jsonb end;

  if array_length(v_ids, 1) is null and jsonb_array_length(v_lista) = 0 then
    raise exception 'Selecciona al menos una liquidación' using errcode = '22023';
  end if;

  v_bdate   := public.helios_business_date(now());
  v_paid_on := coalesce(p_paid_on, v_bdate);

  if v_paid_on > v_bdate then
    raise exception 'La fecha del pago no puede ser posterior a hoy' using errcode = '22023';
  end if;

  -- Dos pagos al mismo médico (o un pago y su saldo a favor) van en fila.
  perform pg_advisory_xact_lock(hashtextextended('helios_saldo_a_favor:' || p_merchant_id::text, 0));

  -- Las mitades que se adelantan: por vencer (hoy o después, todavía sin
  -- crear), de una orden activa de este médico y de un paciente de verdad.
  -- Se crean como las crearía el cron en su día.
  for v_adelanto in
    select e.value from jsonb_array_elements(v_lista) e
  loop
    begin
      v_ad_charge := nullif(v_adelanto->>'charge_id', '')::uuid;
      v_ad_due    := nullif(v_adelanto->>'due_date', '')::date;
    exception when others then
      v_ad_charge := null;
      v_ad_due    := null;
    end;

    v_ad_id := null;
    if v_ad_charge is not null and v_ad_due is not null and v_ad_due >= v_bdate
       and exists (
         select 1 from public.charges c
         where c.id = v_ad_charge
           and c.merchant_id = p_merchant_id
           and c.status = 'confirmed'
           and exists (
             select 1 from public.installments i
             where i.charge_id = c.id and i.settlement_due_date = v_ad_due
           )
       )
       and not public.helios_charge_of_test_patient(v_ad_charge, null) then
      v_ad_id := public.helios_crear_mitad_del_medico(v_ad_charge, v_ad_due);
    end if;

    if v_ad_id is null then
      raise exception 'Esa mitad ya no está por vencer o no es de este médico' using errcode = '22023';
    end if;

    v_ids := v_ids || v_ad_id;
    v_adelantos := v_adelantos || jsonb_build_object(
      'charge_id', v_ad_charge, 'due_date', v_ad_due, 'settlement_id', v_ad_id);
  end loop;

  perform 1 from public.settlements
  where id = any(v_ids) for update;

  select coalesce(sum(amount_usd - paid_usd), 0), count(*),
         coalesce(bool_or(currency = 'USD'), false), coalesce(bool_or(currency = 'EUR'), false)
    into v_pendiente, v_count, v_hay_usd, v_hay_eur
  from public.settlements
  where id = any(v_ids)
    and merchant_id = p_merchant_id
    and status in ('pending', 'partial');

  if v_count <> array_length(v_ids, 1) then
    raise exception 'Alguna liquidación no es de este comercio o ya está pagada entera'
      using errcode = '22023';
  end if;

  -- Una tasa escrita a mano es la de UNA moneda: con liquidaciones en dólares
  -- y en euros a la vez no se sabría de cuál.
  if p_fx_rate is not null and v_hay_usd and v_hay_eur then
    raise exception 'Hay liquidaciones en dólares y en euros: deja la tasa vacía (se usa la BCV de cada moneda) o escribe solo el total en bolívares'
      using errcode = '22023';
  end if;

  v_total := coalesce(p_amount_usd, v_pendiente);

  if v_total <= 0 then
    raise exception 'El importe tiene que ser mayor que cero' using errcode = '22023';
  end if;

  -- NUEVO (2026-12-04): pagar de más ya no se frena. El sobrante queda como
  -- saldo a favor del médico (abajo).
  --
  -- Menos de un céntimo de más no es saldo: es redondeo, y un saldo de
  -- $0,0044 dejaría a medias la próxima mitad (y su orden sin poder
  -- revertirse).
  if v_total > v_pendiente and v_total - v_pendiente < 0.01 then
    v_total := v_pendiente;
  end if;

  -- Pero tiene un techo: lo que Helios le debe al médico en total
  -- (merchant_payable: todas sus órdenes activas, las mitades por vencer
  -- incluidas, menos lo ya transferido). Un 5000 escrito por 50 no puede
  -- convertirse en meses de mitades «pagadas» sin que nadie lo vea. El
  -- pasivo tiene saldo normal acreedor: lo que se debe es −balance.
  if v_total > v_pendiente then
    v_debe := -ledger.account_balance(ledger.get_or_create_account('merchant_payable', p_merchant_id));
    if v_total > v_debe + 0.005 then
      raise exception 'No puedes pagarle % a este médico: Helios le debe % en total, contando lo que aún no toca',
        public.helios_money_text(v_total), public.helios_money_text(greatest(v_debe, 0))
        using errcode = '22023';
    end if;
  end if;

  insert into public.merchant_payouts
    (merchant_id, amount_usd, amount_ves, fx_rate, method, reference, note,
     paid_by, business_date, paid_on, receipt_path)
  values
    (p_merchant_id, v_total, null, null, p_method, p_reference, v_note,
     v_actor, v_bdate, v_paid_on, nullif(trim(coalesce(p_receipt_path, '')), ''))
  returning * into v_payout;

  -- El reparto: de la más antigua a la más nueva. La última que alcanza queda
  -- parcial con su resto y sigue apareciendo en el cierre. Cada parte lleva
  -- también su monto en la moneda de la liquidación: lo que falta si la salda
  -- entera, la proporción si no.
  v_restante := v_total;

  for v_fila in
    select id, amount_usd, paid_usd, due_date, currency,
           coalesce(amount_cur, amount_usd) as amount_cur, paid_cur
    from public.settlements
    where id = any(v_ids)
    order by due_date, id
  loop
    exit when v_restante <= 0;

    v_aplicado := least(v_restante, v_fila.amount_usd - v_fila.paid_usd);
    if v_aplicado <= 0 then
      continue;
    end if;

    v_aplicado_c := case
      when v_fila.paid_usd + v_aplicado >= v_fila.amount_usd - 0.005
        then v_fila.amount_cur - v_fila.paid_cur
      else round(v_aplicado * v_fila.amount_cur / v_fila.amount_usd, 2)
    end;

    -- Al quedar 'paid', el trigger `settlements_sync_staff_commission` marca
    -- la comisión como pagada.
    update public.settlements
    set paid_usd = paid_usd + v_aplicado,
        paid_cur = paid_cur + v_aplicado_c,
        status = case
          when paid_usd + v_aplicado >= amount_usd - 0.005 then 'paid'::public.settlement_status
          else 'partial'::public.settlement_status
        end
    where id = v_fila.id;

    insert into public.merchant_payout_items (payout_id, settlement_id, amount_usd, currency, amount_cur)
    values (v_payout.id, v_fila.id, v_aplicado, v_fila.currency, v_aplicado_c);

    if v_fila.currency = 'EUR' then
      v_parte_eur := v_parte_eur + v_aplicado_c;
    else
      v_parte_usd := v_parte_usd + v_aplicado_c;
    end if;

    v_restante := v_restante - v_aplicado;
  end loop;

  -- NUEVO: lo que no cubrió nada de lo marcado es saldo a favor del médico.
  v_excedente := greatest(v_restante, 0);

  -- Los bolívares: cada parte con la tasa BCV de su moneda del día del pago
  -- (o la escrita, si es una sola moneda). El sobrante, a la del dólar.
  if p_method in ('pago_movil', 'transferencia') then
    v_fx := case when not v_hay_eur and p_fx_rate is not null then p_fx_rate
                 else public.current_fx_rate('BCV', v_paid_on) end;
    if v_parte_eur > 0 then
      v_fx_eur := case when not v_hay_usd and p_fx_rate is not null then p_fx_rate
                       else public.current_fx_rate('BCV_EUR', v_paid_on) end;
      if v_fx_eur is null then
        raise exception 'No hay tasa BCV del euro de ese día: cárgala en Ajustes › Tasa BCV'
          using errcode = '22023';
      end if;
    end if;
    if p_amount_ves is null and v_excedente > 0 and v_fx is null then
      raise exception 'No hay tasa BCV del dólar de ese día: cárgala en Ajustes › Tasa BCV'
        using errcode = '22023';
    end if;
    v_ves := coalesce(p_amount_ves,
                      round(v_parte_usd * coalesce(v_fx, 0), 2)
                      + round(v_parte_eur * coalesce(v_fx_eur, 0), 2)
                      + round(v_excedente * coalesce(v_fx, 0), 2));
  else
    v_fx  := p_fx_rate;
    v_ves := p_amount_ves;
  end if;

  -- Helios: la transferencia partida en consultas y comisiones del personal.
  select coalesce(sum(it.amount_usd) filter (where s.reason <> 'staff_commission'), 0),
         coalesce(sum(it.amount_usd) filter (where s.reason = 'staff_commission'), 0)
    into v_consultas, v_comisiones
  from public.merchant_payout_items it
  join public.settlements s on s.id = it.settlement_id
  where it.payout_id = v_payout.id;

  update public.merchant_payouts
     set consultas_usd = v_consultas, comisiones_usd = v_comisiones,
         saldo_usd = v_excedente,
         amount_ves = v_ves, fx_rate = v_fx,
         amount_eur = nullif(v_parte_eur, 0), fx_rate_eur = v_fx_eur
   where id = v_payout.id;

  v_acct_pay  := ledger.get_or_create_account('merchant_payable', p_merchant_id);
  v_acct_cash := ledger.get_or_create_account('cash', null);

  insert into ledger.transactions (type, idempotency_key, business_date, reference_id, memo)
  values (
    'merchant_settlement', 'payout:' || v_payout.id::text, v_bdate, v_payout.id,
    format('Pago al comercio (%s liquidaciones)', v_count)
  )
  returning id into v_tx;

  insert into ledger.entries (transaction_id, account_id, debit, credit) values
    (v_tx, v_acct_pay, v_total, 0),
    (v_tx, v_acct_cash, 0, v_total);

  -- El saldo a favor (este sobrante y el que el médico ya tuviera) cubre lo
  -- que le quede abierto. Luego la transferencia tal como quedó.
  v_saldo_med := public.helios_aplicar_saldo_a_favor(p_merchant_id);
  select * into v_payout from public.merchant_payouts where id = v_payout.id;

  perform audit.log(v_actor, 'merchant.payout', p_merchant_id,
    jsonb_build_object(
      'payout_id', v_payout.id, 'amount_usd', v_total,
      'consultas_usd', v_payout.consultas_usd, 'comisiones_usd', v_payout.comisiones_usd,
      'pending_usd', v_pendiente,
      'partial', v_total < v_pendiente - 0.005,
      'saldo_usd', v_excedente,
      'saldo_restante_usd', v_payout.saldo_usd,
      'adelantos', v_adelantos,
      'settlements', v_count, 'method', p_method, 'reference', p_reference,
      'paid_on', v_paid_on, 'amount_ves', v_ves, 'fx_rate', v_fx,
      'amount_eur', nullif(v_parte_eur, 0), 'fx_rate_eur', v_fx_eur,
      'has_receipt', p_receipt_path is not null,
      'note', v_note
    ));

  return jsonb_build_object(
    'ok', true, 'payout_id', v_payout.id,
    'amount_usd', v_total, 'pending_usd', v_pendiente, 'settlements', v_count,
    'consultas_usd', v_payout.consultas_usd, 'comisiones_usd', v_payout.comisiones_usd,
    'amount_ves', v_ves, 'fx_rate', v_fx,
    'amount_eur', nullif(v_parte_eur, 0), 'fx_rate_eur', v_fx_eur,
    'paid_on', v_paid_on,
    'excedente_usd', v_excedente,
    'saldo_usd', v_saldo_med,
    'saldo_transferencia_usd', v_payout.saldo_usd,
    'adelantadas', jsonb_array_length(v_adelantos),
    'adelantos', v_adelantos
  );
end;
$$;

comment on function public.admin_report_merchant_payout(uuid, uuid[], text, text, numeric, numeric, text, numeric, date, text, jsonb) is
  'Registra una transferencia ya hecha a un médico. Se reparte de la liquidación más antigua a la más nueva; de menos, la última queda partial; de más, el sobrante queda como saldo a favor (saldo_usd) y se aplica solo a lo que tenga abierto. p_adelantos: mitades por vencer [{charge_id, due_date}] que se crean ya (como el cron) y se pagan. Solo super admin.';

revoke all on function public.admin_report_merchant_payout(uuid, uuid[], text, text, numeric, numeric, text, numeric, date, text, jsonb)
  from public, anon;
grant execute on function public.admin_report_merchant_payout(uuid, uuid[], text, text, numeric, numeric, text, numeric, date, text, jsonb)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Leer el saldo a favor
-- ---------------------------------------------------------------------------

create or replace function public.admin_merchant_saldo_a_favor(p_merchant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_out jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'saldo_usd', coalesce(sum(p.saldo_usd), 0),
    'transferencias', coalesce(jsonb_agg(
      jsonb_build_object(
        'payout_id',  p.id,
        'paid_on',    coalesce(p.paid_on, p.business_date),
        'amount_usd', p.amount_usd,
        'saldo_usd',  p.saldo_usd
      ) order by coalesce(p.paid_on, p.business_date), p.created_at, p.id
    ), '[]'::jsonb)
  )
  into v_out
  from public.merchant_payouts p
  where p.merchant_id = p_merchant_id
    and p.saldo_usd > 0;

  return v_out;
end;
$$;

comment on function public.admin_merchant_saldo_a_favor(uuid) is
  'El saldo a favor de un médico (lo que se le pagó de más y aún no cubre ninguna liquidación) y de qué transferencias sale. Solo el equipo.';

revoke all on function public.admin_merchant_saldo_a_favor(uuid) from public, anon;
grant execute on function public.admin_merchant_saldo_a_favor(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Las lecturas de las transferencias: el saldo y lo que se pagó con él
-- ---------------------------------------------------------------------------
-- Cuerpos de 20261007000200 con `saldo_usd` (y `del_saldo` en cada item).

create or replace function public.admin_merchant_payouts(
  p_merchant_id uuid default null,
  p_from        date default null,
  p_to          date default null,
  p_method      text default null,
  p_limit       integer default 200
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select coalesce(
           jsonb_agg(to_jsonb(q) order by q.paid_on desc, q.created_at desc),
           '[]'::jsonb
         )
  into v_rows
  from (
    select
      p.id,
      p.merchant_id,
      m.name                             as merchant_name,
      m.is_test,
      coalesce(p.paid_on, p.business_date) as paid_on,
      p.business_date,
      p.created_at,
      p.amount_usd,
      p.consultas_usd,
      p.comisiones_usd,
      p.saldo_usd,
      p.amount_ves,
      p.fx_rate,
      p.amount_eur,
      p.fx_rate_eur,
      p.method,
      p.reference,
      p.note,
      p.receipt_path is not null         as tiene_comprobante,
      pa.full_name                       as actor_name,
      coalesce(i.lineas, 0)::int         as lineas,
      i.primer_vencimiento,
      i.ultimo_vencimiento
    from public.merchant_payouts p
    join public.merchants m on m.id = p.merchant_id
    left join public.platform_admins pa on pa.user_id = p.paid_by
    left join lateral (
      select
        count(*)                                            as lineas,
        min(coalesce(s.due_date, s.business_date))          as primer_vencimiento,
        max(coalesce(s.due_date, s.business_date))          as ultimo_vencimiento
      from public.merchant_payout_items it
      join public.settlements s on s.id = it.settlement_id
      where it.payout_id = p.id
    ) i on true
    where (p_merchant_id is null or p.merchant_id = p_merchant_id)
      and (p_from is null or coalesce(p.paid_on, p.business_date) >= p_from)
      and (p_to   is null or coalesce(p.paid_on, p.business_date) <= p_to)
      and (p_method is null or p.method = p_method)
    order by coalesce(p.paid_on, p.business_date) desc, p.created_at desc
    limit least(coalesce(p_limit, 200), 500)
  ) q;

  return v_rows;
end;
$$;

create or replace function public.admin_payout_detail(p_payout_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_payout public.merchant_payouts%rowtype;
  v_out    jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select * into v_payout from public.merchant_payouts where id = p_payout_id;

  if not found then
    raise exception 'No existe esa transferencia' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
    'id',             v_payout.id,
    'paid_on',        coalesce(v_payout.paid_on, v_payout.business_date),
    'business_date',  v_payout.business_date,
    'created_at',     v_payout.created_at,
    'amount_usd',     v_payout.amount_usd,
    'consultas_usd',  v_payout.consultas_usd,
    'comisiones_usd', v_payout.comisiones_usd,
    'saldo_usd',      v_payout.saldo_usd,
    'amount_ves',     v_payout.amount_ves,
    'fx_rate',        v_payout.fx_rate,
    'amount_eur',     v_payout.amount_eur,
    'fx_rate_eur',    v_payout.fx_rate_eur,
    'method',         v_payout.method,
    'reference',      v_payout.reference,
    'note',           v_payout.note,
    'receipt_path',   v_payout.receipt_path,
    'actor_name',     (
      select pa.full_name from public.platform_admins pa
      where pa.user_id = v_payout.paid_by
    ),
    'merchant', (
      select jsonb_build_object(
        'id', m.id, 'name', m.name, 'tax_id', m.tax_id, 'is_test', m.is_test,
        'status', m.status::text
      )
      from public.merchants m where m.id = v_payout.merchant_id
    ),
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'settlement_id',   s.id,
          'reason',          s.reason,
          'status',          s.status,
          'applied_usd',     it.amount_usd,
          'settlement_usd',  s.amount_usd,
          'paid_usd',        s.paid_usd,
          'pending_usd',     s.amount_usd - s.paid_usd,
          'currency',        it.currency,
          'applied_cur',     coalesce(it.amount_cur, it.amount_usd),
          'del_saldo',       it.del_saldo,
          'due_date',        coalesce(s.due_date, s.business_date),
          'run_date',        public.helios_settlement_run_for(
                               coalesce(s.due_date, s.business_date)),
          'charge_id',       c.id,
          'order_number',    c.order_number,
          'charge_date',     c.business_date,
          -- Helios: de quién es la comisión.
          'staff_user_id',   sc.staff_user_id,
          'staff_name',      case when sc.staff_user_id is not null
                                  then public.helios_staff_name(sc.staff_user_id) end
        )
        order by coalesce(s.due_date, s.business_date), s.id
      )
      from public.merchant_payout_items it
      join public.settlements s on s.id = it.settlement_id
      left join public.charges c on c.id = s.charge_id
      left join public.staff_commissions sc on sc.settlement_id = s.id
      where it.payout_id = v_payout.id
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. El correo a la clínica dice el adelanto
-- ---------------------------------------------------------------------------
-- Cuerpo de 20261020100100. El correo sale al final de la transacción del
-- registro, con el saldo ya repartido: `saldo_usd` es lo que queda como
-- adelanto de sus próximos pagos («Es el pago de sus consultas ($50) y un
-- adelanto de sus próximos pagos ($20)»).

create or replace function public.helios_notify_clinic_of_payout(p_payout_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_p          public.merchant_payouts%rowtype;
  v_clinica    text;
  v_medio      text;
  v_monto      text;
  v_ref        text;
  v_dia        text;
  v_consultas  text;
  v_comisiones text;
  v_adelanto   text;
  v_de_que     text;
  v_texto      text;
  v_html       text;
  v_n          integer := 0;
  v_dest       record;
begin
  if not exists (
    select 1 from public.notification_templates where key = 'pago_a_clinica' and enabled
  ) then
    return 0;
  end if;

  select * into v_p from public.merchant_payouts where id = p_payout_id;
  if not found then
    return 0;
  end if;

  select m.name into v_clinica from public.merchants m where m.id = v_p.merchant_id;

  v_medio := case v_p.method
    when 'pago_movil' then 'Pago Móvil'
    when 'transferencia' then 'transferencia'
    else v_p.method end;
  v_monto := case when v_p.amount_ves is not null then public.helios_ves_text(v_p.amount_ves)
                  else public.helios_money_text(v_p.amount_usd) end;
  v_ref := nullif(btrim(coalesce(v_p.reference, '')), '');
  v_dia := to_char(coalesce(v_p.paid_on, v_p.business_date), 'DD/MM/YYYY');

  -- Cada parte solo si tiene importe. Sin reparto guardado, todo es consulta.
  v_adelanto := case when coalesce(v_p.saldo_usd, 0) > 0 then public.helios_money_text(v_p.saldo_usd) end;
  v_consultas := case
    when coalesce(v_p.consultas_usd, 0) > 0 then public.helios_money_text(v_p.consultas_usd)
    when coalesce(v_p.comisiones_usd, 0) = 0 and coalesce(v_p.saldo_usd, 0) = 0
      then public.helios_money_text(v_p.amount_usd)
  end;
  v_comisiones := case when coalesce(v_p.comisiones_usd, 0) > 0 then public.helios_money_text(v_p.comisiones_usd) end;
  v_de_que := concat_ws(' y ',
    case when v_consultas is not null then format('sus consultas (%s)', v_consultas) end,
    case when v_comisiones is not null then format('las comisiones de su personal (%s)', v_comisiones) end,
    case when v_adelanto is not null then format('un adelanto de sus próximos pagos (%s)', v_adelanto) end);

  v_texto := format(
    E'Hola:\n\nHelios le transfirió %s a %s por %s el %s%s.\n\nEs el pago de %s.\n\nEl equipo de Helios',
    v_monto, v_clinica, v_medio, v_dia,
    case when v_ref is not null then format(', referencia %s', v_ref) else '' end,
    v_de_que);

  v_html := format(
    '<!doctype html><html lang="es"><body style="margin:0;padding:0;background:#F4F6FA">'
    '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="background:#F4F6FA"><tr><td align="center" style="padding:24px 12px">'
    '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E3E8F1;border-radius:16px;font-family:''Source Sans 3'',''Segoe UI'',Arial,sans-serif;color:#050F2C;font-size:15px;line-height:1.5">'
    '<tr><td style="padding:24px 28px 8px"><img src="https://conhelios.com/correo/logo-helios.png" width="120" height="49" alt="Helios" style="display:block;border:0;color:#002770;font-weight:700;font-size:22px"></td></tr>'
    '<tr><td style="padding:8px 28px 28px">'
    '<h1 style="margin:0 0 12px;font-family:Outfit,''Segoe UI'',Arial,sans-serif;font-size:22px;color:#002770">Te transferimos %s</h1>'
    '<p style="margin:0 0 12px">Helios le transfirió a <b>%s</b> por %s el %s.</p>'
    '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="background:#E8F3FF;border-radius:12px;margin:8px 0 16px"><tr><td style="padding:14px 18px">'
    '%s%s%s%s'
    '</td></tr></table>'
    '<p style="margin:0;color:#6B7690;font-size:13px">Lo ves también en el panel, en Pagos.</p>'
    '</td></tr></table>'
    '<p style="margin:16px 0 0;color:#6B7690;font-size:12px;font-family:Arial,sans-serif">El equipo de Helios</p>'
    '</td></tr></table></body></html>',
    public.helios_html_escape(v_monto),
    public.helios_html_escape(v_clinica),
    public.helios_html_escape(v_medio),
    v_dia,
    case when v_consultas is not null then format(
      '<p style="margin:0;color:#46526F;font-size:13px">Sus consultas</p><p style="margin:0 0 8px;font-size:15px">%s</p>',
      public.helios_html_escape(v_consultas)) else '' end,
    case when v_comisiones is not null then format(
      '<p style="margin:0;color:#46526F;font-size:13px">Comisiones de su personal</p><p style="margin:0 0 8px;font-size:15px">%s</p>',
      public.helios_html_escape(v_comisiones)) else '' end,
    case when v_adelanto is not null then format(
      '<p style="margin:0;color:#46526F;font-size:13px">Adelanto de sus próximos pagos</p><p style="margin:0 0 8px;font-size:15px">%s</p>',
      public.helios_html_escape(v_adelanto)) else '' end,
    case when v_ref is not null then format(
      '<p style="margin:0;color:#46526F;font-size:13px">Referencia</p><p style="margin:0;font-family:Consolas,Menlo,monospace;font-size:15px">%s</p>',
      public.helios_html_escape(v_ref)) else '' end);

  for v_dest in
    select distinct mu.user_id, lower(au.email) as email
    from public.merchant_users mu
    join auth.users au on au.id = mu.user_id
    where mu.merchant_id = v_p.merchant_id
      and mu.role = 'gerente'
      and mu.is_active
      and au.email is not null
  loop
    insert into public.outbound_messages (
      channel, template_key, profile_id, recipient_staff_id, recipient,
      subject, rendered_text, html, status, next_attempt_at, dedupe_key
    ) values (
      'email', 'pago_a_clinica', null, v_dest.user_id, v_dest.email,
      format('Helios te transfirió %s · %s', v_monto, v_clinica), v_texto, v_html,
      'pendiente', now(),
      format('pago_a_clinica:%s:%s', v_p.id, v_dest.user_id)
    )
    on conflict (dedupe_key) do nothing;
    v_n := v_n + 1;
  end loop;

  return v_n;
exception when others then
  -- Un aviso que no sale no puede tumbar el registro de la transferencia.
  raise warning 'pago_a_clinica: no se pudo avisar de la transferencia %: %', p_payout_id, sqlerrm;
  return 0;
end;
$$;

revoke all on function public.helios_notify_clinic_of_payout(uuid) from public, anon, authenticated;
