-- ============================================================================
-- Helios — Centros Médicos: Pagos Consolidados, Pago Masivo (.xlsm) y Avisos
-- (2026-12-10)
--
-- Construye sobre `20261210120000_centros_medicos_cimientos.sql`:
--   1. Tabla `public.center_payouts` (con RLS, privilegios mínimos e índices),
--      columna `public.merchant_payouts.center_payout_id` y evolución de
--      `public.bulk_payout_lines` para líneas de médico o centro médico.
--   2. Notificaciones de transferencia (Decisión A3):
--      - `helios_notify_clinic_of_payout`: omite filas hijas de un pago de
--        centro (`center_payout_id is not null`) y, en pagos individuales a
--        un médico afiliado a centro, dirige el aviso a los `gerente`s activos
--        del centro (no al médico individual).
--      - `helios_notify_center_of_payout` + trigger diferido
--        `center_payouts_notify_center`: envía UN solo correo consolidado por
--        gerente activo del centro con desglose y resumen por especialista.
--   3. Sincronización del saldo a favor (`helios_aplicar_saldo_a_favor`) con
--      `center_payouts` cuando una transferencia consolidada deja excedente.
--   4. Pagos consolidados de administración (Decisión A1):
--      - `admin_merchant_payables`, `admin_run_payables`,
--        `admin_center_payables_detail`, `admin_report_center_payout`,
--        `admin_center_payout_detail`, `admin_merchant_payouts`.
--   5. Pago masivo del banco (`.xlsm`) con soporte mixto médico + centro:
--      - `helios_bulk_payout_center_due`, `helios_bulk_payout_line_state`,
--        `admin_bulk_payout_sheet`, `admin_create_bulk_payout`,
--        `admin_bulk_payouts`, `admin_register_bulk_payout`.
--
-- Regla contable preservada:
--   El libro (`ledger.accounts` / `ledger.transactions` / `ledger.entries`)
--   sigue registrando el pasivo por `merchant_id` (`merchant_payable`). Cada
--   transferencia consolidada crea 1 fila en `center_payouts` y 1 fila hija en
--   `merchant_payouts` + 1 asiento balanceado (`Dr merchant_payable / Cr cash`)
--   por cada especialista incluido.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tablas, columnas, restricciones, índices, RLS y privilegios
-- ---------------------------------------------------------------------------

create table if not exists public.center_payouts (
  id                uuid primary key default gen_random_uuid(),
  medical_center_id uuid not null references public.medical_centers(id),
  amount_usd        numeric(18,4) not null check (amount_usd > 0),
  consultas_usd     numeric(18,4) not null default 0 check (consultas_usd >= 0),
  comisiones_usd    numeric(18,4) not null default 0 check (comisiones_usd >= 0),
  saldo_usd         numeric(18,4) not null default 0 check (saldo_usd >= 0 and saldo_usd <= amount_usd),
  amount_ves        numeric(18,2),
  fx_rate           numeric(18,6),
  amount_eur        numeric(18,4),
  fx_rate_eur       numeric(18,6),
  method            text not null check (method in ('pago_movil', 'transferencia', 'zelle', 'usdt', 'efectivo')),
  reference         text,
  note              text,
  paid_by           uuid not null references auth.users(id),
  business_date     date not null,
  paid_on           date not null,
  receipt_path      text,
  created_at        timestamptz not null default now()
);

comment on table  public.center_payouts is 'Transferencias consolidadas de Helios a centros médicos; cada fila agrupa una o más filas hijas en `merchant_payouts` por especialista.';
comment on column public.center_payouts.saldo_usd is 'Saldo a favor remanente de esta transferencia consolidada (suma del `saldo_usd` de sus filas hijas en `merchant_payouts`).';

create index if not exists center_payouts_center_idx
  on public.center_payouts (medical_center_id, paid_on desc, created_at desc);

create index if not exists center_payouts_paid_on_idx
  on public.center_payouts (paid_on desc, created_at desc);

revoke all on public.center_payouts from public, anon, authenticated;
grant select on public.center_payouts to authenticated;
grant all on public.center_payouts to service_role;

alter table public.center_payouts enable row level security;

drop policy if exists center_payouts_read_admin on public.center_payouts;
create policy center_payouts_read_admin
  on public.center_payouts
  for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists center_payouts_read_gerente on public.center_payouts;
create policy center_payouts_read_gerente
  on public.center_payouts
  for select
  to authenticated
  using (
    medical_center_id in (
      select public.my_medical_center_ids_with_role(array['gerente'::public.merchant_role])
    )
  );

-- Enlace desde cada pago hijo por especialista hacia su pago consolidado de centro.
alter table public.merchant_payouts
  add column if not exists center_payout_id uuid references public.center_payouts(id);

comment on column public.merchant_payouts.center_payout_id is 'Transferencia consolidada de centro médico a la que pertenece esta fila hija (null si fue un pago directo al especialista).';

create index if not exists merchant_payouts_center_payout_idx
  on public.merchant_payouts (center_payout_id)
  where center_payout_id is not null;

-- Evolución de `public.bulk_payout_lines` para soportar médicos y centros médicos.
alter table public.bulk_payout_lines
  alter column merchant_id drop not null;

alter table public.bulk_payout_lines
  add column if not exists medical_center_id uuid references public.medical_centers(id);

alter table public.bulk_payout_lines
  add column if not exists center_payout_id uuid references public.center_payouts(id) unique;

comment on column public.bulk_payout_lines.medical_center_id is 'Centro médico destinatario de esta línea del archivo masivo (mutuamente excluyente con `merchant_id`).';
comment on column public.bulk_payout_lines.center_payout_id is 'Transferencia consolidada registrada al confirmar esta línea de centro médico.';

alter table public.bulk_payout_lines
  drop constraint if exists bulk_payout_lines_bulk_payout_id_merchant_id_key;

create unique index if not exists bulk_payout_lines_bulk_merchant_uidx
  on public.bulk_payout_lines (bulk_payout_id, merchant_id)
  where merchant_id is not null;

create unique index if not exists bulk_payout_lines_bulk_center_uidx
  on public.bulk_payout_lines (bulk_payout_id, medical_center_id)
  where medical_center_id is not null;

create index if not exists bulk_payout_lines_center_idx
  on public.bulk_payout_lines (medical_center_id)
  where medical_center_id is not null;

alter table public.bulk_payout_lines
  drop constraint if exists bulk_payout_lines_destino_xor;
alter table public.bulk_payout_lines
  add constraint bulk_payout_lines_destino_xor
  check ((merchant_id is not null) <> (medical_center_id is not null));

alter table public.bulk_payout_lines
  drop constraint if exists bulk_payout_lines_payout_coherente;
alter table public.bulk_payout_lines
  add constraint bulk_payout_lines_payout_coherente
  check (
    (payout_id is null or merchant_id is not null)
    and (center_payout_id is null or medical_center_id is not null)
  );

-- ---------------------------------------------------------------------------
-- 2. Notificaciones de transferencia (Decisión A3)
-- ---------------------------------------------------------------------------

create or replace function public.helios_notify_clinic_of_payout(p_payout_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_p          public.merchant_payouts%rowtype;
  v_clinica    text;
  v_center_id  uuid;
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

  -- Si forma parte de una transferencia consolidada a un centro médico, el
  -- aviso único lo envía `center_payouts_notify_center`.
  if v_p.center_payout_id is not null then
    return 0;
  end if;

  select m.name, m.medical_center_id
    into v_clinica, v_center_id
  from public.merchants m
  where m.id = v_p.merchant_id;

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

  -- Si el especialista pertenece a un centro médico, el aviso siempre va a
  -- los administradores (`gerente`) del centro, nunca al especialista individual.
  if v_center_id is not null then
    for v_dest in
      select distinct mcu.user_id, lower(au.email) as email
      from public.medical_center_users mcu
      join auth.users au on au.id = mcu.user_id
      where mcu.medical_center_id = v_center_id
        and mcu.role = 'gerente'
        and mcu.is_active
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
  else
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
  end if;

  return v_n;
exception when others then
  -- Un aviso que no sale no puede tumbar el registro de la transferencia.
  raise warning 'pago_a_clinica: no se pudo avisar de la transferencia %: %', p_payout_id, sqlerrm;
  return 0;
end;
$$;

revoke all on function public.helios_notify_clinic_of_payout(uuid) from public, anon, authenticated;
grant execute on function public.helios_notify_clinic_of_payout(uuid) to service_role;

create or replace function public.helios_notify_center_of_payout(p_center_payout_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cp         public.center_payouts%rowtype;
  v_centro     text;
  v_medio      text;
  v_monto      text;
  v_ref        text;
  v_dia        text;
  v_consultas  text;
  v_comisiones text;
  v_adelanto   text;
  v_de_que     text;
  v_esp_txt    text;
  v_esp_html   text;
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

  select * into v_cp from public.center_payouts where id = p_center_payout_id;
  if not found then
    return 0;
  end if;

  select mc.name into v_centro
  from public.medical_centers mc
  where mc.id = v_cp.medical_center_id;

  v_medio := case v_cp.method
    when 'pago_movil' then 'Pago Móvil'
    when 'transferencia' then 'transferencia'
    else v_cp.method end;
  v_monto := case when v_cp.amount_ves is not null then public.helios_ves_text(v_cp.amount_ves)
                  else public.helios_money_text(v_cp.amount_usd) end;
  v_ref := nullif(btrim(coalesce(v_cp.reference, '')), '');
  v_dia := to_char(coalesce(v_cp.paid_on, v_cp.business_date), 'DD/MM/YYYY');

  v_adelanto := case when coalesce(v_cp.saldo_usd, 0) > 0 then public.helios_money_text(v_cp.saldo_usd) end;
  v_consultas := case
    when coalesce(v_cp.consultas_usd, 0) > 0 then public.helios_money_text(v_cp.consultas_usd)
    when coalesce(v_cp.comisiones_usd, 0) = 0 and coalesce(v_cp.saldo_usd, 0) = 0
      then public.helios_money_text(v_cp.amount_usd)
  end;
  v_comisiones := case when coalesce(v_cp.comisiones_usd, 0) > 0 then public.helios_money_text(v_cp.comisiones_usd) end;
  v_de_que := concat_ws(' y ',
    case when v_consultas is not null then format('las consultas (%s)', v_consultas) end,
    case when v_comisiones is not null then format('las comisiones de su personal (%s)', v_comisiones) end,
    case when v_adelanto is not null then format('un adelanto de sus próximos pagos (%s)', v_adelanto) end);

  select
    string_agg(
      format('• %s: %s', public.helios_doctor_name(mp.merchant_id), public.helios_money_text(mp.amount_usd)),
      E'\n'
      order by public.helios_doctor_name(mp.merchant_id), mp.merchant_id
    ),
    string_agg(
      format(
        '<li style="margin:2px 0">%s: <b>%s</b></li>',
        public.helios_html_escape(public.helios_doctor_name(mp.merchant_id)),
        public.helios_html_escape(public.helios_money_text(mp.amount_usd))
      ),
      ''
      order by public.helios_doctor_name(mp.merchant_id), mp.merchant_id
    )
  into v_esp_txt, v_esp_html
  from public.merchant_payouts mp
  where mp.center_payout_id = v_cp.id;

  v_texto := format(
    E'Hola:\n\nHelios le transfirió %s a %s por %s el %s%s.\n\nEs el pago consolidado de %s.%s\n\nEl equipo de Helios',
    v_monto, v_centro, v_medio, v_dia,
    case when v_ref is not null then format(', referencia %s', v_ref) else '' end,
    v_de_que,
    case when v_esp_txt is not null then E'\n\nEspecialistas incluidos:\n' || v_esp_txt else '' end);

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
    '%s'
    '<p style="margin:0;color:#6B7690;font-size:13px">Lo ves también en el panel del centro, en Pagos.</p>'
    '</td></tr></table>'
    '<p style="margin:16px 0 0;color:#6B7690;font-size:12px;font-family:Arial,sans-serif">El equipo de Helios</p>'
    '</td></tr></table></body></html>',
    public.helios_html_escape(v_monto),
    public.helios_html_escape(v_centro),
    public.helios_html_escape(v_medio),
    v_dia,
    case when v_consultas is not null then format(
      '<p style="margin:0;color:#46526F;font-size:13px">Consultas</p><p style="margin:0 0 8px;font-size:15px">%s</p>',
      public.helios_html_escape(v_consultas)) else '' end,
    case when v_comisiones is not null then format(
      '<p style="margin:0;color:#46526F;font-size:13px">Comisiones del personal</p><p style="margin:0 0 8px;font-size:15px">%s</p>',
      public.helios_html_escape(v_comisiones)) else '' end,
    case when v_adelanto is not null then format(
      '<p style="margin:0;color:#46526F;font-size:13px">Adelanto de próximos pagos</p><p style="margin:0 0 8px;font-size:15px">%s</p>',
      public.helios_html_escape(v_adelanto)) else '' end,
    case when v_ref is not null then format(
      '<p style="margin:0;color:#46526F;font-size:13px">Referencia</p><p style="margin:0;font-family:Consolas,Menlo,monospace;font-size:15px">%s</p>',
      public.helios_html_escape(v_ref)) else '' end,
    case when v_esp_html is not null then format(
      '<p style="margin:0 0 6px;color:#46526F;font-size:13px;font-weight:600">Especialistas incluidos</p>'
      '<ul style="margin:0 0 16px;padding-left:18px;font-size:14px;color:#050F2C">%s</ul>',
      v_esp_html) else '' end);

  for v_dest in
    select distinct mcu.user_id, lower(au.email) as email
    from public.medical_center_users mcu
    join auth.users au on au.id = mcu.user_id
    where mcu.medical_center_id = v_cp.medical_center_id
      and mcu.role = 'gerente'
      and mcu.is_active
      and au.email is not null
  loop
    insert into public.outbound_messages (
      channel, template_key, profile_id, recipient_staff_id, recipient,
      subject, rendered_text, html, status, next_attempt_at, dedupe_key
    ) values (
      'email', 'pago_a_clinica', null, v_dest.user_id, v_dest.email,
      format('Helios te transfirió %s · %s', v_monto, v_centro), v_texto, v_html,
      'pendiente', now(),
      format('pago_a_centro:%s:%s', v_cp.id, v_dest.user_id)
    )
    on conflict (dedupe_key) do nothing;
    v_n := v_n + 1;
  end loop;

  return v_n;
exception when others then
  -- Un aviso que no sale no puede tumbar el registro de la transferencia.
  raise warning 'pago_a_centro: no se pudo avisar de la transferencia %: %', p_center_payout_id, sqlerrm;
  return 0;
end;
$$;

revoke all on function public.helios_notify_center_of_payout(uuid) from public, anon, authenticated;
grant execute on function public.helios_notify_center_of_payout(uuid) to service_role;

create or replace function public.helios_center_payout_notify_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.helios_notify_center_of_payout(new.id);
  return null;
end;
$$;

revoke all on function public.helios_center_payout_notify_trigger() from public, anon, authenticated;
grant execute on function public.helios_center_payout_notify_trigger() to service_role;

drop trigger if exists center_payouts_notify_center on public.center_payouts;
create constraint trigger center_payouts_notify_center
  after insert on public.center_payouts
  deferrable initially deferred
  for each row execute function public.helios_center_payout_notify_trigger();

-- ---------------------------------------------------------------------------
-- 3. Sincronización de saldo a favor en pagos consolidados
-- ---------------------------------------------------------------------------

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
      -- la primera mitad: se cubre en su día cuando corresponde.
      and (reason <> 'staff_commission' or due_date <= public.helios_business_date(now()))
    order by due_date, id
    for update skip locked
  loop
    exit when v_k > v_n;

    v_paid    := v_s.paid_usd;
    v_paid_c  := v_s.paid_cur;
    v_falta   := v_s.amount_usd - v_paid;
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

      update public.settlements
         set paid_usd = paid_usd + v_aplicado,
             paid_cur = paid_cur + v_aplicado_c,
             status = case when v_saldada then 'paid'::public.settlement_status
                           else 'partial'::public.settlement_status end
       where id = v_s.id;

      insert into public.merchant_payout_items as it
        (payout_id, settlement_id, amount_usd, currency, amount_cur, del_saldo)
      values
        (v_payouts[v_k], v_s.id, v_aplicado, v_s.currency, v_aplicado_c, true)
      on conflict (payout_id, settlement_id) do update
        set amount_usd = it.amount_usd + excluded.amount_usd,
            amount_cur = coalesce(it.amount_cur, 0) + excluded.amount_cur;

      v_paid        := v_paid + v_aplicado;
      v_paid_c      := v_paid_c + v_aplicado_c;
      v_falta       := v_falta - v_aplicado;
      v_saldos[v_k] := v_saldos[v_k] - v_aplicado;
    end loop;
  end loop;

  -- Cada transferencia que repartió: su saldo y su desglose.
  for v_i in 1 .. v_n loop
    continue when v_saldos[v_i] = v_antes[v_i];

    update public.merchant_payouts p
       set saldo_usd      = greatest(v_saldos[v_i], 0),
           consultas_usd  = d.consultas,
           comisiones_usd = d.comisiones
      from (
        select coalesce(sum(it.amount_usd) filter (where s.reason <> 'staff_commission'), 0) as consultas,
               coalesce(sum(it.amount_usd) filter (where s.reason = 'staff_commission'), 0)  as comisiones
        from public.merchant_payout_items it
        join public.settlements s on s.id = it.settlement_id
        where it.payout_id = v_payouts[v_i]
      ) d
     where p.id = v_payouts[v_i];
  end loop;

  -- Sincroniza cualquier transferencia consolidada de centro cuyas filas hijas
  -- hayan consumido saldo a favor.
  update public.center_payouts cp
     set consultas_usd  = agg.consultas,
         comisiones_usd = agg.comisiones,
         saldo_usd      = agg.saldo
    from (
      select
        mp.center_payout_id,
        coalesce(sum(mp.consultas_usd), 0)  as consultas,
        coalesce(sum(mp.comisiones_usd), 0) as comisiones,
        coalesce(sum(mp.saldo_usd), 0)      as saldo
      from public.merchant_payouts mp
      where mp.center_payout_id in (
        select distinct mp2.center_payout_id
        from public.merchant_payouts mp2
        where mp2.id = any(v_payouts)
          and mp2.center_payout_id is not null
      )
      group by mp.center_payout_id
    ) agg
   where cp.id = agg.center_payout_id;

  return (
    select coalesce(sum(saldo_usd), 0)
    from public.merchant_payouts
    where merchant_id = p_merchant_id and saldo_usd > 0
  );
end;
$$;

revoke all on function public.helios_aplicar_saldo_a_favor(uuid) from public, anon, authenticated;
grant execute on function public.helios_aplicar_saldo_a_favor(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. RPCs de pagos consolidados de administración (Decisión A1)
-- ---------------------------------------------------------------------------

create or replace function public.admin_merchant_payables(p_merchant_id uuid default null)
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
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  -- Si se pide un médico concreto, se mantiene la fila exacta por médico
  -- (pertenezca o no a un centro médico) con las claves nuevas añadidas.
  if p_merchant_id is not null then
    select coalesce(jsonb_agg(to_jsonb(q) order by q.total_pending_usd desc), '[]'::jsonb)
    into v_rows
    from (
      select
        'merchant'::text                     as entity_type,
        m.id                                 as merchant_id,
        m.medical_center_id                  as medical_center_id,
        mc.name                              as medical_center_name,
        1::int                               as doctors_count,
        m.name                               as merchant_name,
        m.tax_id,
        m.is_test,
        public.helios_doctor_name(m.id)      as doctor_name,
        o.*,
        o.accrued_consultas_usd              as consultas_usd,
        o.accrued_comisiones_usd             as comisiones_usd,
        np.run_date                          as next_pay_date,
        coalesce(np.usd, 0)                  as next_pay_usd,
        coalesce(np.consultas, 0)            as next_pay_consultas_usd,
        coalesce(np.comisiones, 0)           as next_pay_comisiones_usd,
        coalesce(mon.monedas, '{}'::text[])  as monedas,
        coalesce(mon.next_run_eur, 0)        as next_run_eur
      from public.merchants m
      left join public.medical_centers mc on mc.id = m.medical_center_id
      cross join lateral public.helios_settlement_outlook(m.id) o
      left join lateral (
        select
          l.run_date,
          sum(l.usd)                                                          as usd,
          coalesce(sum(l.usd) filter (where l.reason <> 'staff_commission'), 0) as consultas,
          coalesce(sum(l.usd) filter (where l.reason = 'staff_commission'), 0)  as comisiones
        from (
          select public.helios_settlement_run_for(coalesce(s.due_date, s.business_date)) as run_date,
                 s.reason::text                                                          as reason,
                 s.amount_usd - s.paid_usd                                               as usd
          from public.settlements s
          where s.merchant_id = m.id
            and s.status in ('pending', 'partial')
          union all
          select (u->>'run_date')::date, u->>'reason', (u->>'amount_usd')::numeric
          from jsonb_array_elements(public.admin_merchant_upcoming_settlements(m.id)) u
        ) l
        where l.run_date > o.next_run_date
          and l.usd > 0.005
        group by l.run_date
        order by l.run_date
        limit 1
      ) np on true
      left join lateral (
        select
          array_agg(distinct x.currency order by x.currency desc) as monedas,
          coalesce(sum(x.cur) filter (
            where x.currency = 'EUR' and x.due_date < o.next_run_date
          ), 0)                                                   as next_run_eur
        from (
          select s.currency,
                 coalesce(s.amount_cur, s.amount_usd) - s.paid_cur as cur,
                 coalesce(s.due_date, s.business_date)             as due_date
          from public.settlements s
          where s.merchant_id = m.id
            and s.status in ('pending', 'partial')
          union all
          select u->>'currency', (u->>'amount_cur')::numeric, (u->>'due_date')::date
          from jsonb_array_elements(public.admin_merchant_upcoming_settlements(m.id)) u
        ) x
        where x.cur > 0.005
      ) mon on true
      where m.id = p_merchant_id
        and (o.accrued_usd > 0 or o.upcoming_usd > 0)
    ) q;

    return v_rows;
  end if;

  -- Lista general: médicos independientes + 1 sola fila consolidada por centro.
  with cal as (
    select
      public.helios_business_date(now())      as today_date,
      public.helios_next_settlement_run(now()) as next_run_date
  ),
  standalone as (
    select
      'merchant'::text                     as entity_type,
      m.id                                 as merchant_id,
      null::uuid                           as medical_center_id,
      null::text                           as medical_center_name,
      1::int                               as doctors_count,
      m.name                               as merchant_name,
      m.tax_id,
      m.is_test,
      public.helios_doctor_name(m.id)      as doctor_name,
      o.today_date,
      o.next_run_date,
      o.next_run_usd,
      o.accrued_usd,
      o.accrued_count,
      o.overdue_usd,
      o.oldest_due_date,
      o.upcoming_usd,
      o.total_pending_usd,
      o.last_payout_on,
      o.last_payout_usd,
      o.accrued_consultas_usd,
      o.accrued_comisiones_usd,
      o.next_run_consultas_usd,
      o.next_run_comisiones_usd,
      o.accrued_consultas_usd              as consultas_usd,
      o.accrued_comisiones_usd             as comisiones_usd,
      np.run_date                          as next_pay_date,
      coalesce(np.usd, 0)                  as next_pay_usd,
      coalesce(np.consultas, 0)            as next_pay_consultas_usd,
      coalesce(np.comisiones, 0)           as next_pay_comisiones_usd,
      coalesce(mon.monedas, '{}'::text[])  as monedas,
      coalesce(mon.next_run_eur, 0)        as next_run_eur
    from public.merchants m
    cross join lateral public.helios_settlement_outlook(m.id) o
    left join lateral (
      select
        l.run_date,
        sum(l.usd)                                                          as usd,
        coalesce(sum(l.usd) filter (where l.reason <> 'staff_commission'), 0) as consultas,
        coalesce(sum(l.usd) filter (where l.reason = 'staff_commission'), 0)  as comisiones
      from (
        select public.helios_settlement_run_for(coalesce(s.due_date, s.business_date)) as run_date,
               s.reason::text                                                          as reason,
               s.amount_usd - s.paid_usd                                               as usd
        from public.settlements s
        where s.merchant_id = m.id
          and s.status in ('pending', 'partial')
        union all
        select (u->>'run_date')::date, u->>'reason', (u->>'amount_usd')::numeric
        from jsonb_array_elements(public.admin_merchant_upcoming_settlements(m.id)) u
      ) l
      where l.run_date > o.next_run_date
        and l.usd > 0.005
      group by l.run_date
      order by l.run_date
      limit 1
    ) np on true
    left join lateral (
      select
        array_agg(distinct x.currency order by x.currency desc) as monedas,
        coalesce(sum(x.cur) filter (
          where x.currency = 'EUR' and x.due_date < o.next_run_date
        ), 0)                                                   as next_run_eur
      from (
        select s.currency,
               coalesce(s.amount_cur, s.amount_usd) - s.paid_cur as cur,
               coalesce(s.due_date, s.business_date)             as due_date
        from public.settlements s
        where s.merchant_id = m.id
          and s.status in ('pending', 'partial')
        union all
        select u->>'currency', (u->>'amount_cur')::numeric, (u->>'due_date')::date
        from jsonb_array_elements(public.admin_merchant_upcoming_settlements(m.id)) u
      ) x
      where x.cur > 0.005
    ) mon on true
    where m.medical_center_id is null
      and (o.accrued_usd > 0 or o.upcoming_usd > 0)
  ),
  center_docs as (
    select
      m.medical_center_id,
      m.id as merchant_id,
      o.*
    from public.merchants m
    cross join lateral public.helios_settlement_outlook(m.id) o
    where m.medical_center_id is not null
      and (o.accrued_usd > 0 or o.upcoming_usd > 0)
  ),
  centers_agg as (
    select
      cd.medical_center_id,
      count(distinct cd.merchant_id)::int    as doctors_count,
      sum(cd.next_run_usd)                   as next_run_usd,
      sum(cd.accrued_usd)                    as accrued_usd,
      sum(cd.accrued_count)::int             as accrued_count,
      sum(cd.overdue_usd)                    as overdue_usd,
      min(cd.oldest_due_date)                as oldest_due_date,
      sum(cd.upcoming_usd)                   as upcoming_usd,
      sum(cd.total_pending_usd)              as total_pending_usd,
      sum(cd.accrued_consultas_usd)          as accrued_consultas_usd,
      sum(cd.accrued_comisiones_usd)         as accrued_comisiones_usd,
      sum(cd.next_run_consultas_usd)         as next_run_consultas_usd,
      sum(cd.next_run_comisiones_usd)        as next_run_comisiones_usd
    from center_docs cd
    group by cd.medical_center_id
  ),
  centers as (
    select
      'center'::text                        as entity_type,
      null::uuid                            as merchant_id,
      mc.id                                 as medical_center_id,
      mc.name                               as medical_center_name,
      ca.doctors_count,
      mc.name                               as merchant_name,
      mc.tax_id,
      mc.is_test,
      mc.name                               as doctor_name,
      cal.today_date,
      cal.next_run_date,
      ca.next_run_usd,
      ca.accrued_usd,
      ca.accrued_count,
      ca.overdue_usd,
      ca.oldest_due_date,
      ca.upcoming_usd,
      ca.total_pending_usd,
      lp.last_on                            as last_payout_on,
      lp.last_usd                           as last_payout_usd,
      ca.accrued_consultas_usd,
      ca.accrued_comisiones_usd,
      ca.next_run_consultas_usd,
      ca.next_run_comisiones_usd,
      ca.accrued_consultas_usd              as consultas_usd,
      ca.accrued_comisiones_usd             as comisiones_usd,
      np.run_date                           as next_pay_date,
      coalesce(np.usd, 0)                   as next_pay_usd,
      coalesce(np.consultas, 0)             as next_pay_consultas_usd,
      coalesce(np.comisiones, 0)            as next_pay_comisiones_usd,
      coalesce(mon.monedas, '{}'::text[])   as monedas,
      coalesce(mon.next_run_eur, 0)         as next_run_eur
    from centers_agg ca
    join public.medical_centers mc on mc.id = ca.medical_center_id
    cross join cal
    left join lateral (
      select lp_all.paid_on as last_on, lp_all.amount_usd as last_usd
      from (
        select cp.paid_on, cp.amount_usd, cp.created_at
        from public.center_payouts cp
        where cp.medical_center_id = mc.id
        union all
        select coalesce(mp.paid_on, mp.business_date) as paid_on, mp.amount_usd, mp.created_at
        from public.merchant_payouts mp
        join public.merchants m on m.id = mp.merchant_id
        where m.medical_center_id = mc.id
          and mp.center_payout_id is null
      ) lp_all
      order by lp_all.paid_on desc nulls last, lp_all.created_at desc
      limit 1
    ) lp on true
    left join lateral (
      select
        l.run_date,
        sum(l.usd)                                                          as usd,
        coalesce(sum(l.usd) filter (where l.reason <> 'staff_commission'), 0) as consultas,
        coalesce(sum(l.usd) filter (where l.reason = 'staff_commission'), 0)  as comisiones
      from (
        select public.helios_settlement_run_for(coalesce(s.due_date, s.business_date)) as run_date,
               s.reason::text                                                          as reason,
               s.amount_usd - s.paid_usd                                               as usd
        from public.settlements s
        join center_docs cd on cd.merchant_id = s.merchant_id and cd.medical_center_id = mc.id
        where s.status in ('pending', 'partial')
        union all
        select (u->>'run_date')::date, u->>'reason', (u->>'amount_usd')::numeric
        from center_docs cd
        cross join lateral jsonb_array_elements(public.admin_merchant_upcoming_settlements(cd.merchant_id)) u
        where cd.medical_center_id = mc.id
      ) l
      where l.run_date > cal.next_run_date
        and l.usd > 0.005
      group by l.run_date
      order by l.run_date
      limit 1
    ) np on true
    left join lateral (
      select
        array_agg(distinct x.currency order by x.currency desc) as monedas,
        coalesce(sum(x.cur) filter (
          where x.currency = 'EUR' and x.due_date < cal.next_run_date
        ), 0)                                                   as next_run_eur
      from (
        select s.currency,
               coalesce(s.amount_cur, s.amount_usd) - s.paid_cur as cur,
               coalesce(s.due_date, s.business_date)             as due_date
        from public.settlements s
        join center_docs cd on cd.merchant_id = s.merchant_id and cd.medical_center_id = mc.id
        where s.status in ('pending', 'partial')
        union all
        select u->>'currency', (u->>'amount_cur')::numeric, (u->>'due_date')::date
        from center_docs cd
        cross join lateral jsonb_array_elements(public.admin_merchant_upcoming_settlements(cd.merchant_id)) u
        where cd.medical_center_id = mc.id
      ) x
      where x.cur > 0.005
    ) mon on true
  )
  select coalesce(jsonb_agg(to_jsonb(q) order by q.total_pending_usd desc, q.merchant_name), '[]'::jsonb)
  into v_rows
  from (
    select * from standalone
    union all
    select * from centers
  ) q;

  return v_rows;
end;
$$;

revoke all on function public.admin_merchant_payables(uuid) from public, anon;
grant execute on function public.admin_merchant_payables(uuid) to authenticated, service_role;

create or replace function public.admin_run_payables(p_run_date date)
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

  if p_run_date is null then
    raise exception 'Falta el cierre' using errcode = '22023';
  end if;

  select coalesce(
           jsonb_agg(to_jsonb(q) order by q.pendiente_usd desc, q.generado_usd desc, q.merchant_name),
           '[]'::jsonb
         )
  into v_rows
  from (
    -- Médicos independientes
    select
      'merchant'::text                            as entity_type,
      m.id                                        as merchant_id,
      null::uuid                                  as medical_center_id,
      m.name                                      as merchant_name,
      m.tax_id,
      m.is_test,
      1::int                                      as doctors_count,
      sum(s.amount_usd)                           as generado_usd,
      sum(s.paid_usd)                             as transferido_usd,
      sum(s.amount_usd - s.paid_usd)              as pendiente_usd,
      count(*)::int                               as lineas,
      min(coalesce(s.due_date, s.business_date))  as primer_vencimiento
    from public.settlements s
    join public.merchants m on m.id = s.merchant_id
    where m.medical_center_id is null
      and public.helios_settlement_run_for(coalesce(s.due_date, s.business_date)) = p_run_date
    group by m.id, m.name, m.tax_id, m.is_test

    union all

    -- Centros médicos consolidados
    select
      'center'::text                              as entity_type,
      null::uuid                                  as merchant_id,
      mc.id                                       as medical_center_id,
      mc.name                                     as merchant_name,
      mc.tax_id,
      mc.is_test,
      count(distinct m.id)::int                   as doctors_count,
      sum(s.amount_usd)                           as generado_usd,
      sum(s.paid_usd)                             as transferido_usd,
      sum(s.amount_usd - s.paid_usd)              as pendiente_usd,
      count(*)::int                               as lineas,
      min(coalesce(s.due_date, s.business_date))  as primer_vencimiento
    from public.settlements s
    join public.merchants m on m.id = s.merchant_id
    join public.medical_centers mc on mc.id = m.medical_center_id
    where m.medical_center_id is not null
      and public.helios_settlement_run_for(coalesce(s.due_date, s.business_date)) = p_run_date
    group by mc.id, mc.name, mc.tax_id, mc.is_test
  ) q;

  return v_rows;
end;
$$;

revoke all on function public.admin_run_payables(date) from public, anon;
grant execute on function public.admin_run_payables(date) to authenticated, service_role;

create or replace function public.admin_center_payables_detail(p_center_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_mc           public.medical_centers%rowtype;
  v_hoy          date    := public.helios_business_date(now());
  v_next_run     date    := public.helios_next_settlement_run(now());
  v_usd          numeric := public.current_fx_rate('BCV', v_hoy);
  v_eur          numeric := public.current_fx_rate('BCV_EUR', v_hoy);
  v_payout_acct  jsonb;
  v_outlook      jsonb;
  v_doctors      jsonb;
  v_settlements  jsonb;
  v_upcoming     jsonb;
  v_saldo_total  numeric(18,4);
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  select * into v_mc from public.medical_centers where id = p_center_id;
  if not found then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
    'medical_center_id', ca.medical_center_id,
    'bank',              ca.bank,
    'account_holder',    ca.account_holder,
    'holder_document',   ca.holder_document,
    'account_number',    ca.account_number,
    'pago_movil_phone',  ca.pago_movil_phone,
    'pago_movil_bank',   ca.pago_movil_bank,
    'updated_at',        ca.updated_at,
    'updated_by_name',   (select pa.full_name from public.platform_admins pa where pa.user_id = ca.updated_by)
  )
  into v_payout_acct
  from public.medical_center_payout_accounts ca
  where ca.medical_center_id = p_center_id;

  -- Previsión consolidada del centro (siempre presente, incluso si todo es 0).
  with docs as (
    select m.id as merchant_id, o.*
    from public.merchants m
    cross join lateral public.helios_settlement_outlook(m.id) o
    where m.medical_center_id = p_center_id
  ),
  lp as (
    select x.paid_on, x.amount_usd
    from (
      select cp.paid_on, cp.amount_usd, cp.created_at
      from public.center_payouts cp
      where cp.medical_center_id = p_center_id
      union all
      select coalesce(mp.paid_on, mp.business_date) as paid_on, mp.amount_usd, mp.created_at
      from public.merchant_payouts mp
      join public.merchants m on m.id = mp.merchant_id
      where m.medical_center_id = p_center_id
        and mp.center_payout_id is null
    ) x
    order by x.paid_on desc nulls last, x.created_at desc
    limit 1
  ),
  np as (
    select
      l.run_date,
      sum(l.usd)                                                          as usd,
      coalesce(sum(l.usd) filter (where l.reason <> 'staff_commission'), 0) as consultas,
      coalesce(sum(l.usd) filter (where l.reason = 'staff_commission'), 0)  as comisiones
    from (
      select public.helios_settlement_run_for(coalesce(s.due_date, s.business_date)) as run_date,
             s.reason::text                                                          as reason,
             s.amount_usd - s.paid_usd                                               as usd
      from public.settlements s
      join public.merchants m on m.id = s.merchant_id
      where m.medical_center_id = p_center_id
        and s.status in ('pending', 'partial')
      union all
      select (u->>'run_date')::date, u->>'reason', (u->>'amount_usd')::numeric
      from public.merchants m
      cross join lateral jsonb_array_elements(public.admin_merchant_upcoming_settlements(m.id)) u
      where m.medical_center_id = p_center_id
    ) l
    where l.run_date > v_next_run
      and l.usd > 0.005
    group by l.run_date
    order by l.run_date
    limit 1
  ),
  mon as (
    select
      array_agg(distinct x.currency order by x.currency desc) as monedas,
      coalesce(sum(x.cur) filter (
        where x.currency = 'EUR' and x.due_date < v_next_run
      ), 0)                                                   as next_run_eur
    from (
      select s.currency,
             coalesce(s.amount_cur, s.amount_usd) - s.paid_cur as cur,
             coalesce(s.due_date, s.business_date)             as due_date
      from public.settlements s
      join public.merchants m on m.id = s.merchant_id
      where m.medical_center_id = p_center_id
        and s.status in ('pending', 'partial')
      union all
      select u->>'currency', (u->>'amount_cur')::numeric, (u->>'due_date')::date
      from public.merchants m
      cross join lateral jsonb_array_elements(public.admin_merchant_upcoming_settlements(m.id)) u
      where m.medical_center_id = p_center_id
    ) x
    where x.cur > 0.005
  )
  select jsonb_build_object(
    'today_date',              v_hoy,
    'next_run_date',           v_next_run,
    'next_run_usd',            coalesce(sum(d.next_run_usd), 0),
    'accrued_usd',             coalesce(sum(d.accrued_usd), 0),
    'accrued_count',           coalesce(sum(d.accrued_count), 0)::int,
    'overdue_usd',             coalesce(sum(d.overdue_usd), 0),
    'oldest_due_date',         min(d.oldest_due_date),
    'upcoming_usd',            coalesce(sum(d.upcoming_usd), 0),
    'total_pending_usd',       coalesce(sum(d.total_pending_usd), 0),
    'accrued_consultas_usd',   coalesce(sum(d.accrued_consultas_usd), 0),
    'accrued_comisiones_usd',  coalesce(sum(d.accrued_comisiones_usd), 0),
    'next_run_consultas_usd',  coalesce(sum(d.next_run_consultas_usd), 0),
    'next_run_comisiones_usd', coalesce(sum(d.next_run_comisiones_usd), 0),
    'consultas_usd',           coalesce(sum(d.accrued_consultas_usd), 0),
    'comisiones_usd',          coalesce(sum(d.accrued_comisiones_usd), 0),
    'last_payout_on',          (select paid_on from lp),
    'last_payout_usd',         (select amount_usd from lp),
    'next_pay_date',           (select run_date from np),
    'next_pay_usd',            coalesce((select usd from np), 0),
    'next_pay_consultas_usd',  coalesce((select consultas from np), 0),
    'next_pay_comisiones_usd', coalesce((select comisiones from np), 0),
    'monedas',                 coalesce((select monedas from mon), '{}'::text[]),
    'next_run_eur',            coalesce((select next_run_eur from mon), 0)
  )
  into v_outlook
  from docs d;

  -- Resumen por especialista del centro.
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'merchant_id',       q.merchant_id,
        'doctor_name',       q.doctor_name,
        'specialty',         q.specialty,
        'status',            q.status,
        'is_test',           q.is_test,
        'accrued_usd',       q.accrued_usd,
        'upcoming_usd',      q.upcoming_usd,
        'total_pending_usd', q.total_pending_usd,
        'saldo_a_favor_usd', q.saldo_a_favor_usd,
        'pending_count',     q.pending_count
      )
      order by q.total_pending_usd desc, q.doctor_name
    ),
    '[]'::jsonb
  )
  into v_doctors
  from (
    select
      m.id                                       as merchant_id,
      public.helios_doctor_name(m.id)            as doctor_name,
      m.specialty,
      m.status::text                             as status,
      m.is_test,
      o.accrued_usd,
      o.upcoming_usd,
      o.total_pending_usd,
      coalesce((
        select sum(mp.saldo_usd)
        from public.merchant_payouts mp
        where mp.merchant_id = m.id and mp.saldo_usd > 0
      ), 0)                                      as saldo_a_favor_usd,
      o.accrued_count                            as pending_count
    from public.merchants m
    cross join lateral public.helios_settlement_outlook(m.id) o
    where m.medical_center_id = p_center_id
  ) q;

  -- Liquidaciones abiertas (pendientes y parciales) de todos los especialistas.
  select coalesce(jsonb_agg(to_jsonb(q) order by q.due_date, q.id), '[]'::jsonb)
  into v_settlements
  from (
    select
      s.id,
      s.merchant_id,
      public.helios_doctor_name(s.merchant_id)            as doctor_name,
      c.id                                                as charge_id,
      c.order_number,
      s.reason,
      s.status,
      s.amount_usd,
      s.paid_usd,
      s.amount_usd - s.paid_usd                           as pending_usd,
      s.currency,
      coalesce(s.amount_cur, s.amount_usd)                as amount_cur,
      s.paid_cur,
      coalesce(s.amount_cur, s.amount_usd) - s.paid_cur   as pending_cur,
      round(
        (coalesce(s.amount_cur, s.amount_usd) - s.paid_cur)
        * case s.currency when 'EUR' then v_eur else v_usd end,
        2
      )                                                   as pending_ves_hoy,
      coalesce(s.due_date, s.business_date)               as due_date,
      coalesce(s.due_date, s.business_date) <= v_hoy      as is_due,
      coalesce(s.due_date, s.business_date) < v_next_run  as in_next_run,
      public.helios_settlement_run_for(
        coalesce(s.due_date, s.business_date)
      )                                                   as run_date,
      s.business_date,
      case s.currency when 'EUR' then v_eur else v_usd end as tasa_hoy,
      cp.cuotas,
      cp.cuotas_pagadas,
      cp.paid_on                                          as paciente_pago_el,
      cp.fx_rate                                          as paciente_tasa,
      sc.staff_user_id,
      case when sc.staff_user_id is not null
           then public.helios_staff_name(sc.staff_user_id) end as staff_name
    from public.settlements s
    join public.merchants m on m.id = s.merchant_id
    left join public.charges c on c.id = s.charge_id
    left join public.staff_commissions sc on sc.settlement_id = s.id
    left join lateral public.helios_cuota_pagada(s.charge_id, s.business_date) cp
      on s.reason = 'scheduled_installment'
    where m.medical_center_id = p_center_id
      and s.status in ('pending', 'partial')
  ) q;

  -- Próximas mitades por vencer de todos los especialistas del centro.
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'merchant_id',      q.merchant_id,
        'doctor_name',      q.doctor_name,
        'charge_id',        q.u->'charge_id',
        'order_number',     q.u->'order_number',
        'reason',           q.u->'reason',
        'amount_usd',       q.u->'amount_usd',
        'currency',         q.u->'currency',
        'amount_cur',       q.u->'amount_cur',
        'pending_ves_hoy',  q.u->'pending_ves_hoy',
        'due_date',         q.u->'due_date',
        'run_date',         q.u->'run_date',
        'tasa_hoy',         q.u->'tasa_hoy',
        'cuotas',           q.u->'cuotas',
        'cuotas_pagadas',   q.u->'cuotas_pagadas',
        'paciente_pago_el', q.u->'paciente_pago_el',
        'paciente_tasa',    q.u->'paciente_tasa'
      )
      order by (q.u->>'due_date')::date, q.doctor_name, q.u->>'order_number'
    ),
    '[]'::jsonb
  )
  into v_upcoming
  from (
    select
      m.id                            as merchant_id,
      public.helios_doctor_name(m.id) as doctor_name,
      u
    from public.merchants m
    cross join lateral jsonb_array_elements(public.admin_merchant_upcoming_settlements(m.id)) u
    where m.medical_center_id = p_center_id
  ) q;

  select coalesce(sum(mp.saldo_usd), 0)
    into v_saldo_total
  from public.merchant_payouts mp
  join public.merchants m on m.id = mp.merchant_id
  where m.medical_center_id = p_center_id
    and mp.saldo_usd > 0;

  return jsonb_build_object(
    'center', jsonb_build_object(
      'id',         v_mc.id,
      'name',       v_mc.name,
      'legal_name', v_mc.legal_name,
      'tax_id',     v_mc.tax_id,
      'status',     v_mc.status::text,
      'is_test',    v_mc.is_test,
      'phone',      v_mc.phone,
      'email',      v_mc.email,
      'address',    v_mc.address,
      'city',       v_mc.city
    ),
    'payout_account',          v_payout_acct,
    'outlook',                 v_outlook,
    'doctors',                 v_doctors,
    'settlements',             v_settlements,
    'upcoming',                v_upcoming,
    'saldo_a_favor_total_usd', v_saldo_total,
    'fx_rate_usd',             v_usd,
    'fx_rate_eur',             v_eur,
    'today_date',              v_hoy
  );
end;
$$;

revoke all on function public.admin_center_payables_detail(uuid) from public, anon;
grant execute on function public.admin_center_payables_detail(uuid) to authenticated, service_role;

create or replace function public.admin_report_center_payout(
  p_center_id      uuid,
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
  v_actor             uuid;
  v_center_name       text;
  v_center_merchants  uuid[];
  v_mid               uuid;
  v_ids               uuid[] := coalesce(p_settlement_ids, '{}'::uuid[]);
  v_lista             jsonb;
  v_bdate             date;
  v_paid_on           date;
  v_ref               text := nullif(btrim(coalesce(p_reference, '')), '');
  v_note              text := nullif(btrim(coalesce(p_note, '')), '');
  v_receipt           text := nullif(btrim(coalesce(p_receipt_path, '')), '');
  v_adelanto          jsonb;
  v_ad_charge         uuid;
  v_ad_due            date;
  v_ad_merchant       uuid;
  v_ad_id             uuid;
  v_adelantos         jsonb := '[]'::jsonb;
  v_pendiente         numeric(18,4);
  v_count             integer;
  v_hay_usd           boolean;
  v_hay_eur           boolean;
  v_total             numeric(18,4);
  v_debe_total        numeric(18,4) := 0;
  v_cp                public.center_payouts%rowtype;
  v_restante          numeric(18,4);
  v_aplicado          numeric(18,4);
  v_aplicado_c        numeric(18,4);
  v_fila              record;
  v_allocs            jsonb := '[]'::jsonb;
  v_parte_usd         numeric(18,4) := 0;
  v_parte_eur         numeric(18,4) := 0;
  v_excedente         numeric(18,4) := 0;
  v_exc_rem           numeric(18,4) := 0;
  v_saldos_por_medico jsonb := '{}'::jsonb;
  v_cand              record;
  v_asig              numeric(18,4);
  v_first_cand        uuid;
  v_fx                numeric(18,6);
  v_fx_eur            numeric(18,6);
  v_ves               numeric(18,2);
  v_acct_cash         uuid;
  v_acct_pay          uuid;
  v_doc               record;
  v_doc_idx           integer := 0;
  v_doc_total_cnt     integer := 0;
  v_doc_ves           numeric(18,2);
  v_ves_acum          numeric(18,2) := 0;
  v_mp_id             uuid;
  v_tx                uuid;
  v_tot_consultas     numeric(18,4) := 0;
  v_tot_comisiones    numeric(18,4) := 0;
  v_tot_saldo         numeric(18,4) := 0;
  v_doctors_count     integer := 0;
  v_saldo_center      numeric(18,4) := 0;
  v_child_payouts     jsonb := '[]'::jsonb;
begin
  v_actor := public.helios_assert_super_admin('registrar pagos a centros médicos');

  select mc.name into v_center_name
  from public.medical_centers mc
  where mc.id = p_center_id;

  if not found then
    raise exception 'Centro médico no encontrado' using errcode = 'P0002';
  end if;

  if p_method = 'boveda' then
    raise exception 'Helios no tiene bóveda: registra la transferencia' using errcode = '22023';
  end if;

  if p_method not in ('pago_movil', 'transferencia', 'zelle', 'usdt', 'efectivo') then
    raise exception 'Medio de pago inválido' using errcode = '22023';
  end if;

  if coalesce(jsonb_typeof(p_adelantos), 'null') not in ('array', 'null') then
    raise exception 'Las mitades por adelantar van en una lista' using errcode = '22023';
  end if;
  v_lista := case when jsonb_typeof(p_adelantos) = 'array' then p_adelantos else '[]'::jsonb end;

  if coalesce(array_length(v_ids, 1), 0) = 0 and jsonb_array_length(v_lista) = 0 then
    raise exception 'Selecciona al menos una liquidación' using errcode = '22023';
  end if;

  v_bdate   := public.helios_business_date(now());
  v_paid_on := coalesce(p_paid_on, v_bdate);

  if v_paid_on > v_bdate then
    raise exception 'La fecha del pago no puede ser posterior a hoy' using errcode = '22023';
  end if;

  -- Todos los especialistas del centro, bloqueados en orden ascendente de UUID
  -- para evitar interbloqueos frente a pagos simultáneos o saldo a favor.
  select array_agg(m.id order by m.id)
    into v_center_merchants
  from public.merchants m
  where m.medical_center_id = p_center_id;

  if coalesce(array_length(v_center_merchants, 1), 0) = 0 then
    raise exception 'Este centro médico no tiene especialistas asignados' using errcode = '22023';
  end if;

  foreach v_mid in array v_center_merchants loop
    perform pg_advisory_xact_lock(hashtextextended('helios_saldo_a_favor:' || v_mid::text, 0));
  end loop;

  -- Mitades por vencer que se adelantan (validadas contra especialistas del centro).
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

    v_ad_id       := null;
    v_ad_merchant := null;
    if v_ad_charge is not null and v_ad_due is not null and v_ad_due >= v_bdate then
      select c.merchant_id into v_ad_merchant
      from public.charges c
      join public.merchants m on m.id = c.merchant_id
      where c.id = v_ad_charge
        and m.medical_center_id = p_center_id
        and c.status = 'confirmed'
        and exists (
          select 1 from public.installments i
          where i.charge_id = c.id and i.settlement_due_date = v_ad_due
        )
        and not public.helios_charge_of_test_patient(c.id, null);

      if v_ad_merchant is not null then
        v_ad_id := public.helios_crear_mitad_del_medico(v_ad_charge, v_ad_due);
      end if;
    end if;

    if v_ad_id is null then
      raise exception 'Esa mitad ya no está por vencer o no pertenece a este centro médico'
        using errcode = '22023';
    end if;

    v_ids := v_ids || v_ad_id;
    v_adelantos := v_adelantos || jsonb_build_object(
      'charge_id',     v_ad_charge,
      'merchant_id',   v_ad_merchant,
      'due_date',      v_ad_due,
      'settlement_id', v_ad_id
    );
  end loop;

  perform 1 from public.settlements
  where id = any(v_ids)
  order by id
  for update;

  select coalesce(sum(s.amount_usd - s.paid_usd), 0), count(*),
         coalesce(bool_or(s.currency = 'USD'), false),
         coalesce(bool_or(s.currency = 'EUR'), false)
    into v_pendiente, v_count, v_hay_usd, v_hay_eur
  from public.settlements s
  join public.merchants m on m.id = s.merchant_id
  where s.id = any(v_ids)
    and m.medical_center_id = p_center_id
    and s.status in ('pending', 'partial');

  if v_count <> array_length(v_ids, 1) then
    raise exception 'Alguna liquidación no pertenece a este centro médico o ya está pagada entera'
      using errcode = '22023';
  end if;

  if p_fx_rate is not null and v_hay_usd and v_hay_eur then
    raise exception 'Hay liquidaciones en dólares y en euros: deja la tasa vacía (se usa la BCV de cada moneda) o escribe solo el total en bolívares'
      using errcode = '22023';
  end if;

  v_total := coalesce(p_amount_usd, v_pendiente);

  if v_total <= 0 then
    raise exception 'El importe tiene que ser mayor que cero' using errcode = '22023';
  end if;

  -- Menos de un céntimo de más se absorbe como redondeo, no como saldo a favor.
  if v_total > v_pendiente and v_total - v_pendiente < 0.01 then
    v_total := v_pendiente;
  end if;

  -- Techo del sobrepago: suma del pasivo total (`-merchant_payable`) de los
  -- especialistas del centro (incluidas mitades por vencer).
  if v_total > v_pendiente then
    select coalesce(sum(-ledger.account_balance(ledger.get_or_create_account('merchant_payable', m_id))), 0)
      into v_debe_total
    from unnest(v_center_merchants) as m_id;

    if v_total > v_debe_total + 0.005 then
      raise exception 'No puedes pagarle % a este centro médico: Helios le debe % en total, contando lo que aún no toca',
        public.helios_money_text(v_total), public.helios_money_text(greatest(v_debe_total, 0))
        using errcode = '22023';
    end if;
  end if;

  -- 1. Cabecera consolidada del centro (el trigger diferido lee los totales
  --    finales al cierre de la transacción).
  insert into public.center_payouts (
    medical_center_id, amount_usd, consultas_usd, comisiones_usd, saldo_usd,
    amount_ves, fx_rate, amount_eur, fx_rate_eur,
    method, reference, note, paid_by, business_date, paid_on, receipt_path
  ) values (
    p_center_id, v_total, 0, 0, 0,
    null, null, null, null,
    p_method, v_ref, v_note, v_actor, v_bdate, v_paid_on, v_receipt
  )
  returning * into v_cp;

  -- 2. Reparto FIFO por `(due_date, id)` sobre las liquidaciones seleccionadas.
  v_restante := v_total;

  for v_fila in
    select s.id, s.merchant_id, s.reason, s.amount_usd, s.paid_usd, s.due_date, s.currency,
           coalesce(s.amount_cur, s.amount_usd) as amount_cur, s.paid_cur
    from public.settlements s
    where s.id = any(v_ids)
    order by s.due_date, s.id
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

    update public.settlements
       set paid_usd = paid_usd + v_aplicado,
           paid_cur = paid_cur + v_aplicado_c,
           status = case
             when paid_usd + v_aplicado >= amount_usd - 0.005 then 'paid'::public.settlement_status
             else 'partial'::public.settlement_status
           end
     where id = v_fila.id;

    v_allocs := v_allocs || jsonb_build_object(
      'settlement_id', v_fila.id,
      'merchant_id',   v_fila.merchant_id,
      'reason',        v_fila.reason::text,
      'currency',      v_fila.currency,
      'amount_usd',    v_aplicado,
      'amount_cur',    v_aplicado_c
    );

    if v_fila.currency = 'EUR' then
      v_parte_eur := v_parte_eur + v_aplicado_c;
    else
      v_parte_usd := v_parte_usd + v_aplicado_c;
    end if;

    v_restante := v_restante - v_aplicado;
  end loop;

  -- 3. Excedente sobre lo seleccionado: se asigna al especialista con mayor
  --    pasivo abierto restante (y si excede su pasivo individual, derrama al
  --    siguiente con mayor pasivo abierto para no dejar pasivos positivos).
  v_excedente := greatest(v_restante, 0);
  if v_excedente > 0 then
    v_exc_rem    := v_excedente;
    v_first_cand := null;

    for v_cand in
      select
        m_id as merchant_id,
        greatest(
          -ledger.account_balance(ledger.get_or_create_account('merchant_payable', m_id))
          - coalesce((
              select sum((a->>'amount_usd')::numeric)
              from jsonb_array_elements(v_allocs) a
              where (a->>'merchant_id')::uuid = m_id
            ), 0),
          0
        ) as room_usd
      from unnest(v_center_merchants) as m_id
      order by 2 desc, m_id asc
    loop
      exit when v_exc_rem <= 0;
      if v_first_cand is null then
        v_first_cand := v_cand.merchant_id;
      end if;
      if v_cand.room_usd <= 0 then
        exit;
      end if;

      v_asig := least(v_exc_rem, v_cand.room_usd);
      v_saldos_por_medico := jsonb_set(
        v_saldos_por_medico,
        array[v_cand.merchant_id::text],
        to_jsonb(coalesce((v_saldos_por_medico->>(v_cand.merchant_id::text))::numeric, 0) + v_asig),
        true
      );
      v_exc_rem := v_exc_rem - v_asig;
    end loop;

    -- Margen de redondeo residual (<= 0.005) sobre el primer candidato.
    if v_exc_rem > 0 and v_first_cand is not null then
      v_saldos_por_medico := jsonb_set(
        v_saldos_por_medico,
        array[v_first_cand::text],
        to_jsonb(coalesce((v_saldos_por_medico->>(v_first_cand::text))::numeric, 0) + v_exc_rem),
        true
      );
      v_exc_rem := 0;
    end if;
  end if;

  -- 4. Bolívares y tasas BCV del pago consolidado.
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
    v_ves := coalesce(
      p_amount_ves,
      round(v_parte_usd * coalesce(v_fx, 0), 2)
      + round(v_parte_eur * coalesce(v_fx_eur, 0), 2)
      + round(v_excedente * coalesce(v_fx, 0), 2)
    );
  else
    v_fx  := p_fx_rate;
    v_ves := p_amount_ves;
  end if;

  -- 5. Filas hijas por especialista en `merchant_payouts`, `merchant_payout_items`
  --    y 1 asiento contable balanceado (`Dr merchant_payable / Cr cash`) cada uno.
  v_acct_cash := ledger.get_or_create_account('cash', null);

  select count(*)::int into v_doc_total_cnt
  from (
    select m_id
    from unnest(v_center_merchants) as m_id
    where coalesce((
            select sum((a->>'amount_usd')::numeric)
            from jsonb_array_elements(v_allocs) a
            where (a->>'merchant_id')::uuid = m_id
          ), 0)
          + coalesce((v_saldos_por_medico->>(m_id::text))::numeric, 0) > 0
  ) active_docs;

  for v_doc in
    select
      m_id as merchant_id,
      coalesce(al.total_usd, 0) as alloc_usd,
      coalesce(al.consultas_usd, 0) as consultas_usd,
      coalesce(al.comisiones_usd, 0) as comisiones_usd,
      coalesce(al.usd_part, 0) as usd_part,
      coalesce(al.eur_part, 0) as eur_part,
      coalesce(al.line_count, 0) as line_count,
      coalesce((v_saldos_por_medico->>(m_id::text))::numeric, 0) as saldo_usd,
      coalesce(al.total_usd, 0) + coalesce((v_saldos_por_medico->>(m_id::text))::numeric, 0) as doc_total_usd
    from unnest(v_center_merchants) as m_id
    left join lateral (
      select
        sum((a->>'amount_usd')::numeric)                                                   as total_usd,
        coalesce(sum((a->>'amount_usd')::numeric) filter (where a->>'reason' <> 'staff_commission'), 0) as consultas_usd,
        coalesce(sum((a->>'amount_usd')::numeric) filter (where a->>'reason' = 'staff_commission'), 0)  as comisiones_usd,
        coalesce(sum((a->>'amount_cur')::numeric) filter (where a->>'currency' is distinct from 'EUR'), 0) as usd_part,
        coalesce(sum((a->>'amount_cur')::numeric) filter (where a->>'currency' = 'EUR'), 0) as eur_part,
        count(*)::int                                                                       as line_count
      from jsonb_array_elements(v_allocs) a
      where (a->>'merchant_id')::uuid = m_id
    ) al on true
    where coalesce(al.total_usd, 0) + coalesce((v_saldos_por_medico->>(m_id::text))::numeric, 0) > 0
    order by m_id asc
  loop
    v_doc_idx := v_doc_idx + 1;

    -- Bolívares por especialista: suman exactamente `v_ves` del centro.
    if v_ves is null then
      v_doc_ves := null;
    elsif v_doc_idx = v_doc_total_cnt then
      v_doc_ves := v_ves - v_ves_acum;
    elsif p_amount_ves is null and p_method in ('pago_movil', 'transferencia') then
      v_doc_ves := round(v_doc.usd_part * coalesce(v_fx, 0), 2)
                 + round(v_doc.eur_part * coalesce(v_fx_eur, 0), 2)
                 + round(v_doc.saldo_usd * coalesce(v_fx, 0), 2);
      v_doc_ves := least(v_doc_ves, v_ves - v_ves_acum);
    else
      v_doc_ves := round(v_ves * v_doc.doc_total_usd / v_total, 2);
      v_doc_ves := least(v_doc_ves, v_ves - v_ves_acum);
    end if;
    if v_doc_ves is not null then
      v_ves_acum := v_ves_acum + v_doc_ves;
    end if;

    insert into public.merchant_payouts (
      merchant_id, center_payout_id, amount_usd,
      consultas_usd, comisiones_usd, saldo_usd,
      amount_ves, fx_rate, amount_eur, fx_rate_eur,
      method, reference, note, paid_by, business_date, paid_on, receipt_path
    ) values (
      v_doc.merchant_id, v_cp.id, v_doc.doc_total_usd,
      v_doc.consultas_usd, v_doc.comisiones_usd, v_doc.saldo_usd,
      v_doc_ves, v_fx, nullif(v_doc.eur_part, 0),
      case when v_doc.eur_part > 0 then v_fx_eur end,
      p_method, v_ref, v_note, v_actor, v_bdate, v_paid_on, v_receipt
    )
    returning id into v_mp_id;

    insert into public.merchant_payout_items (payout_id, settlement_id, amount_usd, currency, amount_cur)
    select
      v_mp_id,
      (a->>'settlement_id')::uuid,
      (a->>'amount_usd')::numeric,
      a->>'currency',
      (a->>'amount_cur')::numeric
    from jsonb_array_elements(v_allocs) a
    where (a->>'merchant_id')::uuid = v_doc.merchant_id;

    v_acct_pay := ledger.get_or_create_account('merchant_payable', v_doc.merchant_id);

    insert into ledger.transactions (type, idempotency_key, business_date, reference_id, memo)
    values (
      'merchant_settlement',
      'payout:' || v_mp_id::text,
      v_bdate,
      v_mp_id,
      format('Pago consolidado al centro médico %s (%s liquidaciones)', v_center_name, v_doc.line_count)
    )
    returning id into v_tx;

    insert into ledger.entries (transaction_id, account_id, debit, credit) values
      (v_tx, v_acct_pay,  v_doc.doc_total_usd, 0),
      (v_tx, v_acct_cash, 0, v_doc.doc_total_usd);

    -- Si este especialista recibió excedente, se aplica al instante a cualquier
    -- otra liquidación suya que estuviera abierta.
    if v_doc.saldo_usd > 0 then
      perform public.helios_aplicar_saldo_a_favor(v_doc.merchant_id);
    end if;
  end loop;

  -- 6. Totales finales del pago consolidado del centro (tras aplicar saldo a favor).
  select
    coalesce(sum(mp.consultas_usd), 0),
    coalesce(sum(mp.comisiones_usd), 0),
    coalesce(sum(mp.saldo_usd), 0),
    count(*)::int
  into v_tot_consultas, v_tot_comisiones, v_tot_saldo, v_doctors_count
  from public.merchant_payouts mp
  where mp.center_payout_id = v_cp.id;

  update public.center_payouts
     set consultas_usd  = v_tot_consultas,
         comisiones_usd = v_tot_comisiones,
         saldo_usd      = v_tot_saldo,
         amount_ves     = v_ves,
         fx_rate        = v_fx,
         amount_eur     = nullif(v_parte_eur, 0),
         fx_rate_eur    = case when v_parte_eur > 0 then v_fx_eur end
   where id = v_cp.id;

  select coalesce(sum(mp.saldo_usd), 0)
    into v_saldo_center
  from public.merchant_payouts mp
  where mp.merchant_id = any(v_center_merchants)
    and mp.saldo_usd > 0;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'payout_id',      mp.id,
        'merchant_id',    mp.merchant_id,
        'doctor_name',    public.helios_doctor_name(mp.merchant_id),
        'amount_usd',     mp.amount_usd,
        'consultas_usd',  mp.consultas_usd,
        'comisiones_usd', mp.comisiones_usd,
        'saldo_usd',      mp.saldo_usd,
        'amount_ves',     mp.amount_ves,
        'amount_eur',     mp.amount_eur
      )
      order by public.helios_doctor_name(mp.merchant_id), mp.merchant_id
    ),
    '[]'::jsonb
  )
  into v_child_payouts
  from public.merchant_payouts mp
  where mp.center_payout_id = v_cp.id;

  perform audit.log(v_actor, 'center.payout', p_center_id,
    jsonb_build_object(
      'center_payout_id',   v_cp.id,
      'amount_usd',         v_total,
      'consultas_usd',      v_tot_consultas,
      'comisiones_usd',     v_tot_comisiones,
      'pending_usd',        v_pendiente,
      'partial',            v_total < v_pendiente - 0.005,
      'saldo_usd',          v_excedente,
      'saldo_restante_usd', v_tot_saldo,
      'adelantos',          v_adelantos,
      'settlements',        v_count,
      'doctors_count',      v_doctors_count,
      'method',             p_method,
      'reference',          v_ref,
      'paid_on',            v_paid_on,
      'amount_ves',         v_ves,
      'fx_rate',            v_fx,
      'amount_eur',         nullif(v_parte_eur, 0),
      'fx_rate_eur',        case when v_parte_eur > 0 then v_fx_eur end,
      'has_receipt',        v_receipt is not null,
      'note',               v_note,
      'merchant_payouts',   v_child_payouts
    ));

  return jsonb_build_object(
    'ok',                      true,
    'center_payout_id',        v_cp.id,
    'amount_usd',              v_total,
    'pending_usd',             v_pendiente,
    'settlements',             v_count,
    'doctors_count',           v_doctors_count,
    'consultas_usd',           v_tot_consultas,
    'comisiones_usd',          v_tot_comisiones,
    'amount_ves',              v_ves,
    'fx_rate',                 v_fx,
    'amount_eur',              nullif(v_parte_eur, 0),
    'fx_rate_eur',             case when v_parte_eur > 0 then v_fx_eur end,
    'paid_on',                 v_paid_on,
    'excedente_usd',           v_excedente,
    'saldo_usd',               v_saldo_center,
    'saldo_transferencia_usd', v_tot_saldo,
    'adelantadas',             jsonb_array_length(v_adelantos),
    'adelantos',               v_adelantos,
    'merchant_payouts',        v_child_payouts
  );
end;
$$;

revoke all on function public.admin_report_center_payout(uuid, uuid[], text, text, numeric, numeric, text, numeric, date, text, jsonb) from public, anon;
grant execute on function public.admin_report_center_payout(uuid, uuid[], text, text, numeric, numeric, text, numeric, date, text, jsonb) to authenticated, service_role;

create or replace function public.admin_center_payout_detail(p_center_payout_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_cp  public.center_payouts%rowtype;
  v_out jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select * into v_cp from public.center_payouts where id = p_center_payout_id;
  if not found then
    raise exception 'No existe esa transferencia' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
    'id',             v_cp.id,
    'paid_on',        coalesce(v_cp.paid_on, v_cp.business_date),
    'business_date',  v_cp.business_date,
    'created_at',     v_cp.created_at,
    'amount_usd',     v_cp.amount_usd,
    'consultas_usd',  v_cp.consultas_usd,
    'comisiones_usd', v_cp.comisiones_usd,
    'saldo_usd',      v_cp.saldo_usd,
    'amount_ves',     v_cp.amount_ves,
    'fx_rate',        v_cp.fx_rate,
    'amount_eur',     v_cp.amount_eur,
    'fx_rate_eur',    v_cp.fx_rate_eur,
    'method',         v_cp.method,
    'reference',      v_cp.reference,
    'note',           v_cp.note,
    'receipt_path',   v_cp.receipt_path,
    'actor_name',     (
      select pa.full_name from public.platform_admins pa
      where pa.user_id = v_cp.paid_by
    ),
    'center', (
      select jsonb_build_object(
        'id',      mc.id,
        'name',    mc.name,
        'tax_id',  mc.tax_id,
        'is_test', mc.is_test,
        'status',  mc.status::text,
        'phone',   mc.phone,
        'email',   mc.email
      )
      from public.medical_centers mc
      where mc.id = v_cp.medical_center_id
    ),
    'by_doctor', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'payout_id',      mp.id,
          'merchant_id',    mp.merchant_id,
          'doctor_name',    public.helios_doctor_name(mp.merchant_id),
          'specialty',      m.specialty,
          'amount_usd',     mp.amount_usd,
          'consultas_usd',  mp.consultas_usd,
          'comisiones_usd', mp.comisiones_usd,
          'saldo_usd',      mp.saldo_usd,
          'amount_ves',     mp.amount_ves,
          'amount_eur',     mp.amount_eur,
          'lineas',         (select count(*)::int from public.merchant_payout_items it where it.payout_id = mp.id)
        )
        order by public.helios_doctor_name(mp.merchant_id), mp.merchant_id
      )
      from public.merchant_payouts mp
      join public.merchants m on m.id = mp.merchant_id
      where mp.center_payout_id = v_cp.id
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'payout_id',      mp.id,
          'settlement_id',  s.id,
          'merchant_id',    mp.merchant_id,
          'doctor_name',    public.helios_doctor_name(mp.merchant_id),
          'reason',         s.reason,
          'status',         s.status,
          'applied_usd',    it.amount_usd,
          'settlement_usd', s.amount_usd,
          'paid_usd',       s.paid_usd,
          'pending_usd',    s.amount_usd - s.paid_usd,
          'currency',       it.currency,
          'applied_cur',    coalesce(it.amount_cur, it.amount_usd),
          'del_saldo',      it.del_saldo,
          'due_date',       coalesce(s.due_date, s.business_date),
          'run_date',       public.helios_settlement_run_for(coalesce(s.due_date, s.business_date)),
          'charge_id',      c.id,
          'order_number',   c.order_number,
          'charge_date',    c.business_date,
          'staff_user_id',  sc.staff_user_id,
          'staff_name',     case when sc.staff_user_id is not null
                                 then public.helios_staff_name(sc.staff_user_id) end
        )
        order by coalesce(s.due_date, s.business_date), public.helios_doctor_name(mp.merchant_id), s.id
      )
      from public.merchant_payouts mp
      join public.merchant_payout_items it on it.payout_id = mp.id
      join public.settlements s on s.id = it.settlement_id
      left join public.charges c on c.id = s.charge_id
      left join public.staff_commissions sc on sc.settlement_id = s.id
      where mp.center_payout_id = v_cp.id
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

revoke all on function public.admin_center_payout_detail(uuid) from public, anon;
grant execute on function public.admin_center_payout_detail(uuid) to authenticated, service_role;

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

  if p_merchant_id is not null then
    select coalesce(
             jsonb_agg(to_jsonb(q) order by q.paid_on desc, q.created_at desc),
             '[]'::jsonb
           )
    into v_rows
    from (
      select
        'merchant'::text                     as entity_type,
        p.id,
        p.merchant_id,
        m.medical_center_id,
        p.center_payout_id,
        m.name                               as merchant_name,
        m.is_test,
        1::int                               as doctors_count,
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
        p.receipt_path is not null           as tiene_comprobante,
        pa.full_name                         as actor_name,
        coalesce(i.lineas, 0)::int           as lineas,
        i.primer_vencimiento,
        i.ultimo_vencimiento
      from public.merchant_payouts p
      join public.merchants m on m.id = p.merchant_id
      left join public.platform_admins pa on pa.user_id = p.paid_by
      left join lateral (
        select
          count(*)                                   as lineas,
          min(coalesce(s.due_date, s.business_date)) as primer_vencimiento,
          max(coalesce(s.due_date, s.business_date)) as ultimo_vencimiento
        from public.merchant_payout_items it
        join public.settlements s on s.id = it.settlement_id
        where it.payout_id = p.id
      ) i on true
      where p.merchant_id = p_merchant_id
        and (p_from is null or coalesce(p.paid_on, p.business_date) >= p_from)
        and (p_to   is null or coalesce(p.paid_on, p.business_date) <= p_to)
        and (p_method is null or p.method = p_method)
      order by coalesce(p.paid_on, p.business_date) desc, p.created_at desc
      limit least(coalesce(p_limit, 200), 500)
    ) q;

    return v_rows;
  end if;

  select coalesce(
           jsonb_agg(to_jsonb(q) order by q.paid_on desc, q.created_at desc),
           '[]'::jsonb
         )
  into v_rows
  from (
    select *
    from (
      -- Transferencias directas (excluyendo las filas hijas de pagos de centro)
      select
        'merchant'::text                     as entity_type,
        p.id,
        p.merchant_id,
        m.medical_center_id,
        null::uuid                           as center_payout_id,
        m.name                               as merchant_name,
        m.is_test,
        1::int                               as doctors_count,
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
        p.receipt_path is not null           as tiene_comprobante,
        pa.full_name                         as actor_name,
        coalesce(i.lineas, 0)::int           as lineas,
        i.primer_vencimiento,
        i.ultimo_vencimiento
      from public.merchant_payouts p
      join public.merchants m on m.id = p.merchant_id
      left join public.platform_admins pa on pa.user_id = p.paid_by
      left join lateral (
        select
          count(*)                                   as lineas,
          min(coalesce(s.due_date, s.business_date)) as primer_vencimiento,
          max(coalesce(s.due_date, s.business_date)) as ultimo_vencimiento
        from public.merchant_payout_items it
        join public.settlements s on s.id = it.settlement_id
        where it.payout_id = p.id
      ) i on true
      where p.center_payout_id is null
        and (p_from is null or coalesce(p.paid_on, p.business_date) >= p_from)
        and (p_to   is null or coalesce(p.paid_on, p.business_date) <= p_to)
        and (p_method is null or p.method = p_method)

      union all

      -- Transferencias consolidadas a centros médicos
      select
        'center'::text                        as entity_type,
        cp.id,
        null::uuid                            as merchant_id,
        cp.medical_center_id,
        cp.id                                 as center_payout_id,
        mc.name                               as merchant_name,
        mc.is_test,
        coalesce(d.doctors_count, 0)::int     as doctors_count,
        coalesce(cp.paid_on, cp.business_date) as paid_on,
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
        cp.receipt_path is not null           as tiene_comprobante,
        pa.full_name                          as actor_name,
        coalesce(i.lineas, 0)::int            as lineas,
        i.primer_vencimiento,
        i.ultimo_vencimiento
      from public.center_payouts cp
      join public.medical_centers mc on mc.id = cp.medical_center_id
      left join public.platform_admins pa on pa.user_id = cp.paid_by
      left join lateral (
        select count(distinct mp.merchant_id) as doctors_count
        from public.merchant_payouts mp
        where mp.center_payout_id = cp.id
      ) d on true
      left join lateral (
        select
          count(*)                                   as lineas,
          min(coalesce(s.due_date, s.business_date)) as primer_vencimiento,
          max(coalesce(s.due_date, s.business_date)) as ultimo_vencimiento
        from public.merchant_payouts mp
        join public.merchant_payout_items it on it.payout_id = mp.id
        join public.settlements s on s.id = it.settlement_id
        where mp.center_payout_id = cp.id
      ) i on true
      where (p_from is null or coalesce(cp.paid_on, cp.business_date) >= p_from)
        and (p_to   is null or coalesce(cp.paid_on, cp.business_date) <= p_to)
        and (p_method is null or cp.method = p_method)
    ) all_payouts
    order by all_payouts.paid_on desc, all_payouts.created_at desc
    limit least(coalesce(p_limit, 200), 500)
  ) q;

  return v_rows;
end;
$$;

revoke all on function public.admin_merchant_payouts(uuid, date, date, text, integer) from public, anon;
grant execute on function public.admin_merchant_payouts(uuid, date, date, text, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Pago masivo consolidado (`.xlsm`)
-- ---------------------------------------------------------------------------

create or replace function public.helios_bulk_payout_center_due(
  p_center_id uuid,
  p_corte     date,
  p_usd       numeric,
  p_eur       numeric
)
returns table (
  settlement_ids   uuid[],
  pending_usd      numeric,
  pending_usd_part numeric,
  pending_eur      numeric,
  pending_ves      numeric,
  doctors_count    integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    l.ids,
    l.pending_usd,
    l.pending_usd_part,
    l.pending_eur,
    case
      when (l.pending_usd_part > 0 and p_usd is null)
        or (l.pending_eur > 0 and p_eur is null) then null
      else coalesce(round(l.pending_usd_part * p_usd, 2), 0)
         + coalesce(round(l.pending_eur * p_eur, 2), 0)
    end,
    l.doctors_count
  from (
    select
      array_agg(s.id order by coalesce(s.due_date, s.business_date), s.id) as ids,
      coalesce(sum(s.amount_usd - s.paid_usd), 0)                          as pending_usd,
      coalesce(sum(coalesce(s.amount_cur, s.amount_usd) - s.paid_cur)
                 filter (where s.currency is distinct from 'EUR'), 0)      as pending_usd_part,
      coalesce(sum(coalesce(s.amount_cur, s.amount_usd) - s.paid_cur)
                 filter (where s.currency = 'EUR'), 0)                     as pending_eur,
      count(distinct s.merchant_id)::int                                   as doctors_count
    from public.settlements s
    join public.merchants m on m.id = s.merchant_id
    where m.medical_center_id = p_center_id
      and s.status in ('pending', 'partial')
      and coalesce(s.due_date, s.business_date) < p_corte
  ) l;
$$;

revoke all on function public.helios_bulk_payout_center_due(uuid, date, numeric, numeric) from public, anon, authenticated;
grant execute on function public.helios_bulk_payout_center_due(uuid, date, numeric, numeric) to service_role;

create or replace function public.helios_bulk_payout_line_state(p_line public.bulk_payout_lines)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_line.payout_id is not null or p_line.center_payout_id is not null then 'registrada'
    when p_line.merchant_id is not null and (
      select count(*) = cardinality(p_line.settlement_ids)
         and abs(coalesce(sum(s.amount_usd - s.paid_usd), 0) - p_line.amount_usd) <= 0.005
      from public.settlements s
      where s.id = any(p_line.settlement_ids)
        and s.merchant_id = p_line.merchant_id
        and s.status in ('pending', 'partial')
    ) then 'pendiente'
    when p_line.medical_center_id is not null and (
      select count(*) = cardinality(p_line.settlement_ids)
         and abs(coalesce(sum(s.amount_usd - s.paid_usd), 0) - p_line.amount_usd) <= 0.005
      from public.settlements s
      join public.merchants m on m.id = s.merchant_id
      where s.id = any(p_line.settlement_ids)
        and m.medical_center_id = p_line.medical_center_id
        and s.status in ('pending', 'partial')
    ) then 'pendiente'
    else 'cambio'
  end;
$$;

revoke all on function public.helios_bulk_payout_line_state(public.bulk_payout_lines) from public, anon, authenticated;
grant execute on function public.helios_bulk_payout_line_state(public.bulk_payout_lines) to service_role;

create or replace function public.admin_bulk_payout_sheet()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_hoy     date    := public.helios_business_date(now());
  v_corte   date    := public.helios_next_settlement_run(now());
  v_usd     numeric := public.current_fx_rate('BCV', v_hoy);
  v_eur     numeric := public.current_fx_rate('BCV_EUR', v_hoy);
  v_debito  jsonb;
  v_filas   jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  select jsonb_build_object(
           'bank_name',      d.bank_name,
           'holder_name',    d.holder_name,
           'rif',            d.rif,
           'account_number', d.account_number)
  into v_debito
  from public.payment_destinations d
  where d.method = 'transferencia'
    and d.is_active
    and d.account_number is not null
  order by d.sort_order, d.created_at
  limit 1;

  select coalesce(
           jsonb_agg(to_jsonb(q) order by q.merchant_name, coalesce(q.merchant_id, q.medical_center_id)),
           '[]'::jsonb
         )
  into v_filas
  from (
    -- Médicos independientes
    select
      'merchant'::text                  as entity_type,
      m.id                              as merchant_id,
      null::uuid                        as medical_center_id,
      m.name                            as merchant_name,
      1::int                            as doctors_count,
      m.is_test,
      nullif(btrim(m.email), '')        as email,
      a.merchant_id is not null         as has_payout_account,
      a.bank,
      a.account_holder,
      a.holder_document,
      a.account_number,
      a.pago_movil_phone,
      l.lineas,
      l.pending_usd,
      l.pending_usd_part,
      l.pending_eur,
      case
        when (l.pending_usd_part > 0 and v_usd is null)
          or (l.pending_eur > 0 and v_eur is null) then null
        else coalesce(round(l.pending_usd_part * v_usd, 2), 0)
           + coalesce(round(l.pending_eur * v_eur, 2), 0)
      end                               as pending_ves
    from (
      select
        s.merchant_id,
        count(*)::int                                                  as lineas,
        sum(s.amount_usd - s.paid_usd)                                 as pending_usd,
        coalesce(sum(coalesce(s.amount_cur, s.amount_usd) - s.paid_cur)
                   filter (where s.currency is distinct from 'EUR'), 0) as pending_usd_part,
        coalesce(sum(coalesce(s.amount_cur, s.amount_usd) - s.paid_cur)
                   filter (where s.currency = 'EUR'), 0)               as pending_eur
      from public.settlements s
      join public.merchants m2 on m2.id = s.merchant_id
      where m2.medical_center_id is null
        and s.status in ('pending', 'partial')
        and coalesce(s.due_date, s.business_date) < v_corte
      group by s.merchant_id
    ) l
    join public.merchants m on m.id = l.merchant_id
    left join public.merchant_payout_accounts a on a.merchant_id = m.id
    where l.pending_usd > 0.005

    union all

    -- Centros médicos consolidados (cuenta en `medical_center_payout_accounts`)
    select
      'center'::text                    as entity_type,
      null::uuid                        as merchant_id,
      mc.id                             as medical_center_id,
      mc.name                           as merchant_name,
      l.doctors_count,
      mc.is_test,
      nullif(btrim(mc.email), '')       as email,
      ca.medical_center_id is not null  as has_payout_account,
      ca.bank,
      ca.account_holder,
      ca.holder_document,
      ca.account_number,
      ca.pago_movil_phone,
      l.lineas,
      l.pending_usd,
      l.pending_usd_part,
      l.pending_eur,
      case
        when (l.pending_usd_part > 0 and v_usd is null)
          or (l.pending_eur > 0 and v_eur is null) then null
        else coalesce(round(l.pending_usd_part * v_usd, 2), 0)
           + coalesce(round(l.pending_eur * v_eur, 2), 0)
      end                               as pending_ves
    from (
      select
        m2.medical_center_id,
        count(distinct s.merchant_id)::int                             as doctors_count,
        count(*)::int                                                  as lineas,
        sum(s.amount_usd - s.paid_usd)                                 as pending_usd,
        coalesce(sum(coalesce(s.amount_cur, s.amount_usd) - s.paid_cur)
                   filter (where s.currency is distinct from 'EUR'), 0) as pending_usd_part,
        coalesce(sum(coalesce(s.amount_cur, s.amount_usd) - s.paid_cur)
                   filter (where s.currency = 'EUR'), 0)               as pending_eur
      from public.settlements s
      join public.merchants m2 on m2.id = s.merchant_id
      where m2.medical_center_id is not null
        and s.status in ('pending', 'partial')
        and coalesce(s.due_date, s.business_date) < v_corte
      group by m2.medical_center_id
    ) l
    join public.medical_centers mc on mc.id = l.medical_center_id
    left join public.medical_center_payout_accounts ca on ca.medical_center_id = mc.id
    where l.pending_usd > 0.005
  ) q;

  return jsonb_build_object(
    'today_date',    v_hoy,
    'fx_rate_usd',   v_usd,
    'fx_rate_eur',   v_eur,
    'debit_account', v_debito,
    'merchants',     v_filas
  );
end;
$$;

revoke all on function public.admin_bulk_payout_sheet() from public, anon;
grant execute on function public.admin_bulk_payout_sheet() to authenticated, service_role;

create or replace function public.admin_create_bulk_payout(
  p_pay_date      date,
  p_description   text,
  p_debit_account text,
  p_lines         jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor      uuid;
  v_hoy        date    := public.helios_business_date(now());
  v_corte      date    := public.helios_next_settlement_run(now());
  v_usd        numeric := public.current_fx_rate('BCV', v_hoy);
  v_eur        numeric := public.current_fx_rate('BCV_EUR', v_hoy);
  v_desc       text    := btrim(coalesce(p_description, ''));
  v_lote       uuid;
  v_linea      record;
  v_mid        uuid;
  v_cid        uuid;
  v_nombre     text;
  v_is_test    boolean;
  v_m_center   uuid;
  v_sids       uuid[];
  v_pend_usd   numeric;
  v_pend_up    numeric;
  v_pend_eur   numeric;
  v_pend_ves   numeric;
  v_ves        numeric;
  v_ref        text;
  v_n          integer := 0;
  v_tusd       numeric(18,4) := 0;
  v_tves       numeric(18,2) := 0;
begin
  v_actor := public.helios_assert_super_admin('armar el pago masivo');

  if p_pay_date is null or p_pay_date < v_hoy then
    raise exception 'El banco no acepta una fecha de pago anterior a hoy' using errcode = '22023';
  end if;
  if v_desc = '' or length(v_desc) > 60 then
    raise exception 'La descripción va de 1 a 60 caracteres' using errcode = '22023';
  end if;
  if coalesce(p_debit_account, '') !~ '^[0-9]{20}$' then
    raise exception 'La cuenta a debitar tiene 20 dígitos' using errcode = '22023';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'El archivo no lleva ninguna transferencia' using errcode = '22023';
  end if;

  insert into public.bulk_payouts
    (pay_date, description, debit_account, fx_rate_usd, fx_rate_eur, business_date,
     total_usd, total_ves, created_by)
  values
    (p_pay_date, v_desc, p_debit_account, v_usd, v_eur, v_hoy, 0, 0, v_actor)
  returning id into v_lote;

  for v_linea in
    select e.value as l, e.ordinality::int as fila
    from jsonb_array_elements(p_lines) with ordinality e
  loop
    begin
      v_mid := nullif(btrim(coalesce(v_linea.l->>'merchant_id', '')), '')::uuid;
      v_cid := nullif(btrim(coalesce(v_linea.l->>'medical_center_id', '')), '')::uuid;
    exception when others then
      raise exception 'La fila % no tiene un identificador válido', v_linea.fila using errcode = '22023';
    end;

    if (v_mid is not null) = (v_cid is not null) then
      if v_mid is null then
        raise exception 'La fila % no es de ninguna clínica ni centro médico', v_linea.fila using errcode = '22023';
      else
        raise exception 'La fila % no puede llevar clínica y centro médico a la vez', v_linea.fila using errcode = '22023';
      end if;
    end if;

    if v_cid is not null then
      select mc.name, mc.is_test
        into v_nombre, v_is_test
      from public.medical_centers mc
      where mc.id = v_cid;

      if not found then
        raise exception 'La fila % no es de ningún centro médico', v_linea.fila using errcode = '22023';
      end if;
      if v_is_test then
        raise exception '% es de prueba: no se le transfiere', v_nombre using errcode = '22023';
      end if;

      select d.settlement_ids, d.pending_usd, d.pending_usd_part, d.pending_eur, d.pending_ves
        into v_sids, v_pend_usd, v_pend_up, v_pend_eur, v_pend_ves
      from public.helios_bulk_payout_center_due(v_cid, v_corte, v_usd, v_eur) d;
    else
      select m.name, m.is_test, m.medical_center_id
        into v_nombre, v_is_test, v_m_center
      from public.merchants m
      where m.id = v_mid;

      if not found then
        raise exception 'La fila % no es de ninguna clínica', v_linea.fila using errcode = '22023';
      end if;
      if v_is_test then
        raise exception '% es de prueba: no se le transfiere', v_nombre using errcode = '22023';
      end if;
      if v_m_center is not null then
        raise exception '% pertenece a un centro médico: se paga consolidado desde su centro', v_nombre
          using errcode = '22023';
      end if;

      select d.settlement_ids, d.pending_usd, d.pending_usd_part, d.pending_eur, d.pending_ves
        into v_sids, v_pend_usd, v_pend_up, v_pend_eur, v_pend_ves
      from public.helios_bulk_payout_due(v_mid, v_corte, v_usd, v_eur) d;
    end if;

    v_ves := nullif(v_linea.l->>'amount_ves', '')::numeric;

    if v_sids is null or v_pend_usd <= 0.005 then
      raise exception 'A % ya no se le debe nada hoy: cierra la ventana y vuelve a abrirla', v_nombre
        using errcode = '22023';
    end if;
    if v_pend_ves is null then
      raise exception 'Falta la tasa BCV de hoy para pasar a bolívares lo de %', v_nombre
        using errcode = '22023';
    end if;
    if v_ves is null or abs(v_ves - v_pend_ves) > 0.005 then
      raise exception 'Lo que se le debe a % cambió desde que abriste la ventana (ahora son Bs %): ciérrala y vuelve a abrirla',
        v_nombre, v_pend_ves using errcode = '22023';
    end if;

    v_ref := btrim(coalesce(v_linea.l->>'reference', ''));
    if v_ref !~ '^[0-9]{1,10}$' then
      raise exception 'La referencia de % tiene que ser un número de hasta 10 dígitos', v_nombre
        using errcode = '22023';
    end if;
    if coalesce(v_linea.l->>'beneficiary_account', '') !~ '^[0-9]{20}$' then
      raise exception 'La cuenta de % no tiene 20 dígitos', v_nombre using errcode = '22023';
    end if;
    if coalesce(v_linea.l->>'beneficiary_id', '') !~ '^[VEJG][0-9]{1,9}$' then
      raise exception 'El banco no acepta el documento del titular de %', v_nombre using errcode = '22023';
    end if;
    if btrim(coalesce(v_linea.l->>'beneficiary_name', '')) = '' then
      raise exception 'Falta el titular de la cuenta de %', v_nombre using errcode = '22023';
    end if;

    begin
      insert into public.bulk_payout_lines
        (bulk_payout_id, row_number, merchant_id, medical_center_id, settlement_ids,
         amount_usd, amount_usd_part, amount_eur, amount_ves, reference,
         beneficiary_account, beneficiary_id, beneficiary_name)
      values
        (v_lote, v_linea.fila, v_mid, v_cid, v_sids,
         v_pend_usd, v_pend_up, v_pend_eur, v_pend_ves, v_ref,
         v_linea.l->>'beneficiary_account', v_linea.l->>'beneficiary_id',
         left(btrim(v_linea.l->>'beneficiary_name'), 80));
    exception when unique_violation then
      raise exception '% va dos veces en el archivo, o se repite una referencia', v_nombre
        using errcode = '22023';
    end;

    v_n    := v_n + 1;
    v_tusd := v_tusd + v_pend_usd;
    v_tves := v_tves + v_pend_ves;
  end loop;

  update public.bulk_payouts set total_usd = v_tusd, total_ves = v_tves where id = v_lote;

  perform audit.log(v_actor, 'merchant.bulk_payout_file', v_lote,
    jsonb_build_object(
      'pay_date', p_pay_date, 'description', v_desc,
      'lines', v_n, 'total_usd', v_tusd, 'total_ves', v_tves,
      'fx_rate_usd', v_usd, 'fx_rate_eur', v_eur
    ));

  return jsonb_build_object(
    'ok', true, 'bulk_payout_id', v_lote,
    'lines', v_n, 'total_usd', v_tusd, 'total_ves', v_tves
  );
end;
$$;

revoke all on function public.admin_create_bulk_payout(date, text, text, jsonb) from public, anon;
grant execute on function public.admin_create_bulk_payout(date, text, text, jsonb) to authenticated, service_role;

create or replace function public.admin_bulk_payouts(p_limit integer default 10)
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
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc), '[]'::jsonb)
  into v_out
  from (
    select
      b.id,
      b.pay_date,
      b.description,
      b.debit_account,
      b.fx_rate_usd,
      b.fx_rate_eur,
      b.business_date,
      b.total_usd,
      b.total_ves,
      b.created_at,
      pa.full_name as created_by_name,
      (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id',                  l.id,
                 'row_number',          l.row_number,
                 'entity_type',         case when l.medical_center_id is not null then 'center' else 'merchant' end,
                 'merchant_id',         l.merchant_id,
                 'medical_center_id',   l.medical_center_id,
                 'merchant_name',       coalesce(mc.name, m.name),
                 'settlements',         cardinality(l.settlement_ids),
                 'amount_usd',          l.amount_usd,
                 'amount_usd_part',     l.amount_usd_part,
                 'amount_eur',          l.amount_eur,
                 'amount_ves',          l.amount_ves,
                 'reference',           l.reference,
                 'beneficiary_account', l.beneficiary_account,
                 'beneficiary_id',      l.beneficiary_id,
                 'beneficiary_name',    l.beneficiary_name,
                 'state',               public.helios_bulk_payout_line_state(l),
                 'payout_id',           l.payout_id,
                 'center_payout_id',    l.center_payout_id,
                 'payout_reference',    coalesce(cp.reference, p.reference),
                 'registered_at',       l.registered_at
               ) order by l.row_number), '[]'::jsonb)
        from public.bulk_payout_lines l
        left join public.merchants m on m.id = l.merchant_id
        left join public.medical_centers mc on mc.id = l.medical_center_id
        left join public.merchant_payouts p on p.id = l.payout_id
        left join public.center_payouts cp on cp.id = l.center_payout_id
        where l.bulk_payout_id = b.id
      ) as lines
    from public.bulk_payouts b
    left join public.platform_admins pa on pa.user_id = b.created_by
    order by b.created_at desc
    limit greatest(1, least(coalesce(p_limit, 10), 50))
  ) q;

  return v_out;
end;
$$;

revoke all on function public.admin_bulk_payouts(integer) from public, anon;
grant execute on function public.admin_bulk_payouts(integer) to authenticated, service_role;

create or replace function public.admin_register_bulk_payout(
  p_bulk_payout_id uuid,
  p_lines          jsonb,
  p_note           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor         uuid;
  v_hoy           date := public.helios_business_date(now());
  v_lote          public.bulk_payouts%rowtype;
  v_linea         public.bulk_payout_lines%rowtype;
  v_pedida        record;
  v_nombre        text;
  v_ref           text;
  v_estado        text;
  v_res           jsonb;
  v_payout        uuid;
  v_center_payout uuid;
  v_mid           uuid;
  v_note          text := nullif(btrim(coalesce(p_note, '')), '');
  v_hechas        jsonb := '[]'::jsonb;
  v_ya            integer := 0;
  v_tusd          numeric(18,4) := 0;
  v_tves          numeric(18,2) := 0;
begin
  v_actor := public.helios_assert_super_admin('registrar el pago masivo');

  -- El lote bloqueado: dos registros del mismo archivo a la vez van en fila.
  select * into v_lote from public.bulk_payouts where id = p_bulk_payout_id for update;
  if v_lote.id is null then
    raise exception 'No existe ese archivo de pago masivo' using errcode = '22023';
  end if;

  if v_lote.pay_date > v_hoy then
    raise exception 'El banco paga este archivo el %: regístralo ese día o después', to_char(v_lote.pay_date, 'DD/MM/YYYY')
      using errcode = '22023';
  end if;

  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Marca al menos una transferencia' using errcode = '22023';
  end if;

  -- En el orden del archivo; una marcada que no es de él, la primera.
  for v_pedida in
    select q.id, q.ref
    from (
      select distinct on (l.id) l.id, l.row_number, nullif(btrim(e.value->>'reference'), '') as ref
      from jsonb_array_elements(p_lines) e
      left join public.bulk_payout_lines l
        on l.id = nullif(e.value->>'line_id', '')::uuid and l.bulk_payout_id = v_lote.id
      order by l.id
    ) q
    order by q.row_number nulls first
  loop
    if v_pedida.id is null then
      raise exception 'Alguna transferencia marcada no es de este archivo' using errcode = '22023';
    end if;

    select * into v_linea from public.bulk_payout_lines where id = v_pedida.id for update;

    if v_linea.medical_center_id is not null then
      select mc.name into v_nombre from public.medical_centers mc where mc.id = v_linea.medical_center_id;
    else
      select m.name into v_nombre from public.merchants m where m.id = v_linea.merchant_id;
    end if;

    -- Ya registrada: no se repite.
    if v_linea.payout_id is not null or v_linea.center_payout_id is not null then
      v_ya := v_ya + 1;
      continue;
    end if;

    -- Adquirir candados por especialista en orden ascendente de UUID antes de
    -- bloquear las liquidaciones (misma jerarquía que pagos individuales/centro).
    if v_linea.medical_center_id is not null then
      for v_mid in
        select m.id
        from public.merchants m
        where m.medical_center_id = v_linea.medical_center_id
        order by m.id
      loop
        perform pg_advisory_xact_lock(hashtextextended('helios_saldo_a_favor:' || v_mid::text, 0));
      end loop;
    else
      perform pg_advisory_xact_lock(hashtextextended('helios_saldo_a_favor:' || v_linea.merchant_id::text, 0));
    end if;

    -- Las liquidaciones, bloqueadas antes de mirar si siguen igual.
    perform 1 from public.settlements where id = any(v_linea.settlement_ids) order by id for update;
    v_estado := public.helios_bulk_payout_line_state(v_linea);
    if v_estado <> 'pendiente' then
      raise exception 'Lo de % se pagó por otro lado desde que se bajó el archivo: desmárcala y revísala en su página',
        v_nombre using errcode = '22023';
    end if;

    v_ref := coalesce(v_pedida.ref, v_linea.reference);
    if length(v_ref) > 64 then
      raise exception 'La referencia de % es demasiado larga', v_nombre using errcode = '22023';
    end if;

    if v_linea.medical_center_id is not null then
      v_res := public.admin_report_center_payout(
        p_center_id      => v_linea.medical_center_id,
        p_settlement_ids => v_linea.settlement_ids,
        p_method         => 'transferencia',
        p_reference      => v_ref,
        p_amount_ves     => v_linea.amount_ves,
        p_fx_rate        => null,
        p_note           => coalesce(v_note, v_lote.description),
        p_amount_usd     => v_linea.amount_usd,
        p_paid_on        => v_lote.pay_date,
        p_receipt_path   => null
      );
      v_center_payout := (v_res->>'center_payout_id')::uuid;

      -- Las tasas del pago son las del archivo: con ellas se calcularon sus bolívares.
      update public.center_payouts
         set fx_rate     = v_lote.fx_rate_usd,
             fx_rate_eur = case when amount_eur is not null then v_lote.fx_rate_eur end
       where id = v_center_payout;

      update public.merchant_payouts
         set fx_rate     = v_lote.fx_rate_usd,
             fx_rate_eur = case when amount_eur is not null then v_lote.fx_rate_eur end
       where center_payout_id = v_center_payout;

      update public.bulk_payout_lines
         set center_payout_id = v_center_payout, registered_at = now(), registered_by = v_actor
       where id = v_linea.id;

      v_hechas := v_hechas || jsonb_build_object(
        'line_id',           v_linea.id,
        'entity_type',       'center',
        'merchant_id',       null,
        'medical_center_id', v_linea.medical_center_id,
        'payout_id',         null,
        'center_payout_id',  v_center_payout,
        'reference',         v_ref,
        'amount_usd',        v_linea.amount_usd,
        'amount_ves',        v_linea.amount_ves
      );
    else
      v_res := public.admin_report_merchant_payout(
        p_merchant_id    => v_linea.merchant_id,
        p_settlement_ids => v_linea.settlement_ids,
        p_method         => 'transferencia',
        p_reference      => v_ref,
        p_amount_ves     => v_linea.amount_ves,
        p_fx_rate        => null,
        p_note           => coalesce(v_note, v_lote.description),
        p_amount_usd     => v_linea.amount_usd,
        p_paid_on        => v_lote.pay_date,
        p_receipt_path   => null
      );
      v_payout := (v_res->>'payout_id')::uuid;

      -- Las tasas del pago son las del archivo: con ellas se calcularon sus bolívares.
      update public.merchant_payouts
         set fx_rate     = v_lote.fx_rate_usd,
             fx_rate_eur = case when amount_eur is not null then v_lote.fx_rate_eur end
       where id = v_payout;

      update public.bulk_payout_lines
         set payout_id = v_payout, registered_at = now(), registered_by = v_actor
       where id = v_linea.id;

      v_hechas := v_hechas || jsonb_build_object(
        'line_id',           v_linea.id,
        'entity_type',       'merchant',
        'merchant_id',       v_linea.merchant_id,
        'medical_center_id', null,
        'payout_id',         v_payout,
        'center_payout_id',  null,
        'reference',         v_ref,
        'amount_usd',        v_linea.amount_usd,
        'amount_ves',        v_linea.amount_ves
      );
    end if;

    v_tusd := v_tusd + v_linea.amount_usd;
    v_tves := v_tves + v_linea.amount_ves;
  end loop;

  perform audit.log(v_actor, 'merchant.bulk_payout', v_lote.id,
    jsonb_build_object(
      'pay_date',           v_lote.pay_date,
      'registered',         jsonb_array_length(v_hechas),
      'already_registered', v_ya,
      'total_usd',          v_tusd,
      'total_ves',          v_tves,
      'payouts',            v_hechas,
      'note',               v_note
    ));

  return jsonb_build_object(
    'ok',                 true,
    'registered',         jsonb_array_length(v_hechas),
    'already_registered', v_ya,
    'total_usd',          v_tusd,
    'total_ves',          v_tves,
    'payouts',            v_hechas
  );
end;
$$;

revoke all on function public.admin_register_bulk_payout(uuid, jsonb, text) from public, anon;
grant execute on function public.admin_register_bulk_payout(uuid, jsonb, text) to authenticated, service_role;
