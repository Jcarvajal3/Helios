-- ============================================================================
-- Helios — Verificación de identidad con Didit (reemplaza la foto manual
-- de la cédula para pacientes nuevos)
--
--  1. Los pacientes existentes quedan exentos (`profiles.kyc_required = false`);
--     todo paciente nuevo creado después nace con `kyc_required = true`.
--     Los de capacitación (`is_demo` / `is_test`) y quienes ya tienen
--     `kyc_verified_at` o `id_photo_at` no vuelven a pasar por Didit.
--  2. Al tocar «Sí» en una orden pendiente, si el paciente necesita KYC, se
--     reutiliza una sesión `en_curso` vigente (últimos 25 minutos) o se crea
--     un intento en `public.patient_kyc_verifications` (`status = 'creando'`)
--     para que el webhook cree la sesión en Didit y la adjunte con
--     `helios_kyc_attach_session`, enviando un botón CTA URL por WhatsApp.
--  3. Si el paciente envía una imagen o PDF mientras la orden espera KYC,
--     `helios_patient_id_photo` le recuerda usar el botón seguro
--     (`pide_kyc_enlace`) sin enviarlo al lector. Se conserva intacta la rama
--     legacy de `id_photo_requested_at` para órdenes abiertas anteriores.
--  4. El veredicto de Didit (`helios_kyc_record_decision`) valida cédula
--     (bloquea si no coincide: `cedula_distinta` + alerta alta), edad (>= 18),
--     y coteja el nombre (`en_revision` si `In Review` o nombre distinto +
--     alerta media). Al aprobar o quedar en revisión, sella `profiles` y
--     dispara `helios_patient_decision` (50% inicial o confirmación directa)
--     con acuse `kyc_recibido` encolado antes que la bienvenida o la inicial.
--  5. Superadmin: `admin_patient_id_photo` suma el bloque `kyc` con semáforos
--     75/55; `admin_open_patient_id_photo` devuelve `selfie_path` con fallback
--     entre `patient_kyc_verifications` y `patient_id_photos`, siempre dejando
--     `patient.id_photo_viewed` en la bitácora.
--  6. Capacitación: `helios_demo_purge` encola las rutas de Didit en
--     `patient_id_photo_removals` y borra `patient_kyc_verifications`.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Columnas y tabla nueva
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists kyc_required    boolean not null default false,
  add column if not exists kyc_verified_at timestamptz,
  add column if not exists kyc_status      text check (kyc_status in ('aprobado', 'en_revision')),
  add column if not exists kyc_session_id  text;

alter table public.profiles
  alter column kyc_required set default true;

comment on column public.profiles.kyc_required is
  'True en pacientes nuevos tras activar Didit; los existentes quedan en false (exentos).';
comment on column public.profiles.kyc_verified_at is
  'Fecha y hora en que el paciente completó su verificación de identidad con Didit.';
comment on column public.profiles.kyc_status is
  'Resultado guardado de la verificación Didit: aprobado o en_revision.';
comment on column public.profiles.kyc_session_id is
  'Identificador de la sesión de Didit con la que se verificó el paciente.';

alter table public.charges
  add column if not exists kyc_requested_at timestamptz;

comment on column public.charges.kyc_requested_at is
  'Momento en que el paciente tocó «Sí» sin haber verificado su identidad y se inició la solicitud KYC.';

create table if not exists public.patient_kyc_verifications (
  id                   uuid primary key default gen_random_uuid(),
  profile_id           uuid not null references public.profiles(id),
  charge_id            uuid references public.charges(id),
  attempt              smallint not null default 1 check (attempt >= 1),
  status               text not null default 'creando'
                       check (status in (
                         'creando',
                         'en_curso',
                         'aprobado',
                         'en_revision',
                         'rechazado',
                         'abandonado',
                         'error_proveedor'
                       )),
  reason               text
                       check (reason is null or reason in (
                         'proveedor_rechazo',
                         'cedula_distinta',
                         'nombre_no_coincide',
                         'en_revision_didit',
                         'menor_de_edad',
                         'abandonado',
                         'caducado',
                         'error_creacion',
                         'reintento'
                       )),
  didit_session_id     text unique,
  didit_session_url    text,
  didit_status         text,
  didit_synced_at      timestamptz,
  extracted_document   text,
  extracted_name       text,
  extracted_first_name text,
  extracted_last_name  text,
  extracted_birth      date,
  face_match_score     numeric(6,2),
  liveness_score       numeric(6,2),
  liveness_method      text,
  document_type        text,
  issuing_state        text,
  warnings             jsonb not null default '[]'::jsonb,
  signals              jsonb not null default '{}'::jsonb,
  front_image_path     text,
  front_stored_at      timestamptz,
  selfie_image_path    text,
  selfie_stored_at     timestamptz,
  wa_trigger_msg_id    text,
  error                text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  resolved_at          timestamptz
);

comment on table public.patient_kyc_verifications is
  'Intentos y veredictos de verificación de identidad con Didit por paciente y orden. Solo acceso interno y superadmin.';

create index if not exists patient_kyc_verifications_profile_idx
  on public.patient_kyc_verifications (profile_id, created_at desc);

create index if not exists patient_kyc_verifications_charge_idx
  on public.patient_kyc_verifications (charge_id, created_at desc);

create index if not exists patient_kyc_verifications_open_idx
  on public.patient_kyc_verifications (status, created_at)
  where status in ('creando', 'en_curso');

alter table public.patient_kyc_verifications enable row level security;
revoke all on public.patient_kyc_verifications from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Elegibilidad de verificación
-- ---------------------------------------------------------------------------

/** True solo si el perfil existe y debe pasar por verificación de identidad con Didit. */
create or replace function public.helios_patient_needs_kyc(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select p.kyc_required
       and not p.is_demo
       and not p.is_test
       and p.kyc_verified_at is null
       and p.id_photo_at is null
    from public.profiles p
    where p.id = p_profile_id
  ), false);
$$;

comment on function public.helios_patient_needs_kyc(uuid) is
  'True si el paciente debe verificar su identidad con Didit antes de confirmar su pago en cuotas.';

revoke all on function public.helios_patient_needs_kyc(uuid) from public, anon, authenticated;
grant execute on function public.helios_patient_needs_kyc(uuid) to service_role;

/** Compatibilidad: delega en `helios_patient_needs_kyc`. */
create or replace function public.helios_patient_needs_id_photo(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.helios_patient_needs_kyc(p_profile_id);
$$;

comment on function public.helios_patient_needs_id_photo(uuid) is
  'Compatibilidad: delega a helios_patient_needs_kyc(p_profile_id).';

revoke all on function public.helios_patient_needs_id_photo(uuid) from public, anon, authenticated;
grant execute on function public.helios_patient_needs_id_photo(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. WhatsApp CTA URL (`cta_url`)
-- ---------------------------------------------------------------------------

create or replace function public.helios_whatsapp_payload(p_msg public.outbound_messages)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_to          text := regexp_replace(coalesce(p_msg.recipient, ''), '\D', '', 'g');
  v_wa          jsonb := coalesce(p_msg.wa_template, '{}'::jsonb);
  v_kind        text := nullif(btrim(coalesce(v_wa ->> 'kind', '')), '');
  v_buttons     jsonb := coalesce(v_wa -> 'buttons', '[]'::jsonb);
  v_open        boolean := public.helios_whatsapp_window_open(p_msg.recipient);
  v_sections    jsonb;
  v_list_button text;
  v_interactive jsonb;
  v_comp        jsonb;
begin
  -- Lista interactiva dentro de ventana abierta
  if v_open and v_kind = 'list' then
    v_sections := coalesce(v_wa -> 'sections', v_wa -> 'action' -> 'sections');
    if v_sections is not null
       and jsonb_typeof(v_sections) = 'array'
       and jsonb_array_length(v_sections) >= 1 then
      v_list_button := left(
        coalesce(
          nullif(btrim(v_wa ->> 'button'), ''),
          nullif(btrim(v_wa -> 'action' ->> 'button'), ''),
          'Ver opciones'
        ),
        20
      );
      v_interactive := jsonb_build_object(
        'type', 'list',
        'body', jsonb_build_object('text', left(p_msg.rendered_text, 1024)),
        'action', jsonb_build_object(
          'button', v_list_button,
          'sections', v_sections
        )
      );
      if nullif(btrim(coalesce(v_wa ->> 'header', '')), '') is not null then
        v_interactive := v_interactive || jsonb_build_object(
          'header', jsonb_build_object('type', 'text', 'text', left(btrim(v_wa ->> 'header'), 60))
        );
      end if;
      if nullif(btrim(coalesce(v_wa ->> 'footer', '')), '') is not null then
        v_interactive := v_interactive || jsonb_build_object(
          'footer', jsonb_build_object('text', left(btrim(v_wa ->> 'footer'), 60))
        );
      end if;
      return jsonb_build_object(
        'messaging_product', 'whatsapp',
        'recipient_type', 'individual',
        'to', v_to,
        'type', 'interactive',
        'interactive', v_interactive
      );
    end if;
  end if;

  -- Botón CTA URL dentro de ventana abierta
  if v_open and v_kind = 'cta_url' and nullif(btrim(coalesce(v_wa ->> 'url', '')), '') is not null then
    v_interactive := jsonb_build_object(
      'type', 'cta_url',
      'body', jsonb_build_object('text', left(p_msg.rendered_text, 1024)),
      'action', jsonb_build_object(
        'name', 'cta_url',
        'parameters', jsonb_build_object(
          'display_text', left(coalesce(nullif(btrim(v_wa ->> 'button'), ''), 'Verificar identidad'), 20),
          'url', btrim(v_wa ->> 'url')
        )
      )
    );
    if nullif(btrim(coalesce(v_wa ->> 'footer', '')), '') is not null then
      v_interactive := v_interactive || jsonb_build_object(
        'footer', jsonb_build_object('text', left(btrim(v_wa ->> 'footer'), 60))
      );
    end if;
    return jsonb_build_object(
      'messaging_product', 'whatsapp',
      'recipient_type', 'individual',
      'to', v_to,
      'type', 'interactive',
      'interactive', v_interactive
    );
  end if;

  -- Lógica existente intacta: texto, botones interactivos y plantilla
  if v_open and jsonb_array_length(v_buttons) = 0 then
    return jsonb_build_object(
      'messaging_product', 'whatsapp', 'recipient_type', 'individual', 'to', v_to,
      'type', 'text',
      'text', jsonb_build_object('body', left(p_msg.rendered_text, 4096), 'preview_url', false));
  end if;

  if v_open and length(p_msg.rendered_text) <= 1024 then
    return jsonb_build_object(
      'messaging_product', 'whatsapp', 'recipient_type', 'individual', 'to', v_to,
      'type', 'interactive',
      'interactive', jsonb_build_object(
        'type', 'button',
        'body', jsonb_build_object('text', p_msg.rendered_text),
        'action', jsonb_build_object('buttons', (
          select jsonb_agg(jsonb_build_object(
                   'type', 'reply',
                   'reply', jsonb_build_object('id', b ->> 'id', 'title', b ->> 'title'))
                 order by i)
          from jsonb_array_elements(v_buttons) with ordinality as e(b, i)))));
  end if;

  if nullif(v_wa ->> 'name', '') is null then
    return null;
  end if;

  v_comp := jsonb_build_array(jsonb_build_object(
    'type', 'body',
    'parameters', coalesce((
      select jsonb_agg(jsonb_build_object('type', 'text', 'text', p) order by i)
      from jsonb_array_elements_text(coalesce(v_wa -> 'params', '[]'::jsonb)) with ordinality as e(p, i)
    ), '[]'::jsonb)));

  v_comp := v_comp || coalesce((
    select jsonb_agg(jsonb_build_object(
             'type', 'button', 'sub_type', 'quick_reply', 'index', (i - 1)::text,
             'parameters', jsonb_build_array(jsonb_build_object('type', 'payload', 'payload', b ->> 'id')))
           order by i)
    from jsonb_array_elements(v_buttons) with ordinality as e(b, i)
  ), '[]'::jsonb);

  return jsonb_build_object(
    'messaging_product', 'whatsapp', 'recipient_type', 'individual', 'to', v_to,
    'type', 'template',
    'template', jsonb_build_object(
      'name', v_wa ->> 'name',
      'language', jsonb_build_object('code', coalesce(v_wa ->> 'language', 'es')),
      'components', v_comp));
end;
$$;

revoke all on function public.helios_whatsapp_payload(public.outbound_messages) from public, anon, authenticated;
grant execute on function public.helios_whatsapp_payload(public.outbound_messages) to service_role;

/** Encola un mensaje con botón CTA URL para el paciente si la ventana de 24 h está abierta. */
create or replace function public.helios_whatsapp_patient_cta(
  p_to         text,
  p_text       text,
  p_button     text,
  p_url        text,
  p_profile_id uuid default null,
  p_charge_id  uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_phone text := public.helios_wa_e164(p_to);
  v_text  text := nullif(btrim(coalesce(p_text, '')), '');
  v_url   text := nullif(btrim(coalesce(p_url, '')), '');
  v_id    uuid;
begin
  if v_phone is null or v_text is null or v_url is null then
    return null;
  end if;
  if not public.helios_whatsapp_window_open(v_phone) then
    return null;
  end if;

  insert into public.outbound_messages (
    channel, template_key, profile_id, charge_id, recipient, subject,
    rendered_text, status, next_attempt_at, wa_template
  ) values (
    'whatsapp', 'bot_paciente', p_profile_id, p_charge_id, v_phone, 'Helios',
    left(p_text, 4096), 'pendiente', now(),
    jsonb_build_object(
      'kind', 'cta_url',
      'button', left(coalesce(nullif(btrim(p_button), ''), 'Verificar identidad'), 20),
      'url', v_url
    )
  )
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.helios_whatsapp_patient_cta(text, text, text, text, uuid, uuid) is
  'Encola un mensaje interactivo cta_url para abrir la verificación de identidad si la ventana 24 h está abierta.';

revoke all on function public.helios_whatsapp_patient_cta(text, text, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.helios_whatsapp_patient_cta(text, text, text, text, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Textos al paciente
-- ---------------------------------------------------------------------------

create or replace function public.helios_patient_decision_text(p_charge_id uuid, p_kind text)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_c      public.charges%rowtype;
  v_nombre text;
  v_med    text;
  v_txt    text;
begin
  select * into v_c from public.charges where id = p_charge_id;
  if not found then
    return null;
  end if;

  select coalesce(nullif(btrim(p.first_name), ''), nullif(split_part(btrim(coalesce(p.full_name, '')), ' ', 1), ''))
    into v_nombre
  from public.profiles p where p.id = v_c.user_id;
  v_med := public.helios_doctor_ref(v_c.merchant_id);

  v_txt := case p_kind
    when 'no' then
      format(E'Entendido%s. No se registró ningún pago en cuotas y no debes nada 💙\nSi fue un error, pídele a %s que te lo envíe de nuevo.',
             coalesce(', ' || v_nombre, ''), v_med)
    when 'vencida' then
      coalesce(v_nombre || ', ', '') ||
      format(E'esta solicitud venció porque pasaron más de 2 horas ⌛. No te preocupes: no se registró nada.\nSi aún quieres pagar tu consulta en cuotas, pídele a %s que te la envíe otra vez.',
             v_med)
    when 'cuota_vencida' then
      coalesce(v_nombre || ', ', '') ||
      'no pudimos confirmar este pago en cuotas porque tienes una cuota pendiente. En cuanto la pagues podrás volver a usar Helios 💙'
    when 'no_disponible' then
      coalesce(v_nombre || ', ', '') ||
      'en este momento no pudimos confirmar tu pago en cuotas y no se registró ningún cargo. Si quieres, te ayudamos por aquí.'
    when 'pide_cedula' then
      'Para confirmar tu pago en cuotas necesitamos una foto de tu cédula 🪪. Envíala por aquí.'
    when 'cedula_recibida' then
      case when v_c.status = 'awaiting_down_payment'
        then format('✅ ¡Gracias%s! Recibimos tu cédula. Ya solo falta tu inicial para activar tu pago en cuotas 👇',
                    coalesce(', ' || v_nombre, ''))
        else format('✅ ¡Gracias%s! Recibimos tu cédula y tu pago en cuotas quedó confirmado.',
                    coalesce(', ' || v_nombre, ''))
      end
    when 'inicial_vencida' then
      coalesce(v_nombre || ', ', '') ||
      format(E'tu pago en cuotas #%s con %s se anuló porque no recibimos tu inicial a tiempo ⌛. No debes nada.\nSi ya la pagaste, envíanos el comprobante por aquí y lo revisamos. Si aún quieres pagar tu consulta en cuotas, pídele a tu médico que te lo registre de nuevo.',
             v_c.order_number, v_med)
    when 'pide_kyc' then
      'Para confirmar tu pago en cuotas necesitamos verificar tu identidad con tu cédula y una selfie rápida 🪪🤳. Toca el botón para abrir la cámara:'
    when 'pide_kyc_enlace' then
      'Para verificar tu identidad usa el botón seguro con tu cámara (no hace falta enviar foto por este chat) 🪪🤳:'
    when 'kyc_recibido' then
      case when v_c.status = 'awaiting_down_payment'
        then format('✅ ¡Gracias%s! Verificamos tu identidad. Ya solo falta tu inicial para activar tu pago en cuotas 👇',
                    coalesce(', ' || v_nombre, ''))
        else format('✅ ¡Gracias%s! Verificamos tu identidad y tu pago en cuotas quedó confirmado.',
                    coalesce(', ' || v_nombre, ''))
      end
    when 'kyc_declinado' then
      'No pudimos validar tu identidad en este intento 🪪🤳. Asegúrate de tener buena luz y usar tu cédula original, e inténtalo de nuevo:'
    when 'kyc_cedula_distinta' then
      'La cédula escaneada no coincide con la registrada para tu pago en cuotas. Escanea tu propia cédula o escríbenos si hubo un error al registrarla:'
    when 'kyc_menor' then
      'No pudimos confirmar tu pago en cuotas porque debes ser mayor de edad. Si hubo un error, escríbenos por aquí:'
    when 'kyc_abandonado' then
      'Tu enlace de verificación venció antes de completarse ⌛. Toca el botón para generar uno nuevo:'
    when 'kyc_limite_intentos' then
      'No pudimos completar tu verificación automática después de varios intentos. Toca el botón para que nuestro equipo te ayude por aquí 💙'
    when 'kyc_error_proveedor' then
      'Tuvimos un inconveniente al abrir el enlace de verificación. Toca el botón para intentarlo de nuevo:'
  end;

  -- Sin nombre, la frase empieza con mayúscula.
  return upper(left(v_txt, 1)) || substr(v_txt, 2);
end;
$$;

revoke all on function public.helios_patient_decision_text(uuid, text) from public, anon, authenticated;
grant execute on function public.helios_patient_decision_text(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Flujo de sesión, reintento, adjunto despistado, veredicto, imágenes y sync
-- ---------------------------------------------------------------------------

/** Prepara o reutiliza una sesión KYC de Didit para una orden pendiente. */
create or replace function public.helios_kyc_request_for_charge(
  p_charge_id     uuid,
  p_wa_message_id text default null,
  p_force_new     boolean default false,
  p_kind          text default 'pide_kyc'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_c    public.charges%rowtype;
  v_p    public.profiles%rowtype;
  v_k    public.patient_kyc_verifications%rowtype;
  v_msg  text := nullif(btrim(coalesce(p_wa_message_id, '')), '');
  v_kind text := coalesce(nullif(btrim(coalesce(p_kind, '')), ''), 'pide_kyc');
  v_prev integer;
  v_max  integer;
begin
  select * into v_c from public.charges where id = p_charge_id for update;
  if not found then
    raise exception 'Orden no encontrada: %', p_charge_id using errcode = 'P0002';
  end if;

  select * into v_p from public.profiles where id = v_c.user_id for update;
  if not found then
    raise exception 'Paciente no encontrado para la orden: %', p_charge_id using errcode = 'P0002';
  end if;

  update public.charges
     set kyc_requested_at = coalesce(kyc_requested_at, now())
   where id = v_c.id;

  if not coalesce(p_force_new, false) then
    select * into v_k
    from public.patient_kyc_verifications
    where profile_id = v_p.id
      and status = 'en_curso'
      and didit_session_url is not null
      and created_at > now() - interval '25 minutes'
    order by created_at desc
    limit 1
    for update;

    if found then
      update public.patient_kyc_verifications
         set charge_id = p_charge_id,
             updated_at = now()
       where id = v_k.id;

      perform public.helios_whatsapp_patient_cta(
        v_p.phone_e164,
        public.helios_patient_decision_text(v_c.id, v_kind),
        'Verificar identidad',
        v_k.didit_session_url,
        v_p.id,
        v_c.id
      );

      return jsonb_build_object(
        'ok', true,
        'status', 'pending',
        'reason', 'pide_kyc',
        'charge_id', v_c.id,
        'order_number', v_c.order_number,
        'verification_id', v_k.id,
        'attempt', v_k.attempt,
        'needs_provider_session', false,
        'session_url', v_k.didit_session_url
      );
    end if;
  else
    update public.patient_kyc_verifications
       set status = 'abandonado',
           reason = coalesce(reason, 'reintento'),
           resolved_at = coalesce(resolved_at, now()),
           updated_at = now()
     where profile_id = v_p.id
       and status in ('creando', 'en_curso');
  end if;

  select count(*)::integer into v_prev
  from public.patient_kyc_verifications
  where charge_id = p_charge_id
    and status not in ('error_proveedor', 'creando');

  v_max := greatest(1, coalesce(public.helios_parameter('kyc_max_attempts_per_charge', 3)::integer, 3));

  if v_prev >= v_max then
    perform public.helios_tell_patient(
      v_c.user_id,
      public.helios_patient_decision_text(v_c.id, 'kyc_limite_intentos'),
      '[{"id":"paciente:ayuda","title":"Hablar con alguien"}]'::jsonb
    );

    return jsonb_build_object(
      'ok', false,
      'status', 'pending',
      'reason', 'kyc_limite_intentos',
      'charge_id', v_c.id,
      'order_number', v_c.order_number,
      'needs_provider_session', false
    );
  end if;

  v_k := null;
  if not coalesce(p_force_new, false) then
    select * into v_k
    from public.patient_kyc_verifications
    where charge_id = p_charge_id
      and status = 'creando'
      and created_at > now() - interval '1 minute'
    order by created_at desc
    limit 1
    for update;
  end if;

  if v_k.id is null then
    insert into public.patient_kyc_verifications (
      profile_id, charge_id, attempt, status, wa_trigger_msg_id
    ) values (
      v_p.id, v_c.id, (v_prev + 1)::smallint, 'creando', v_msg
    )
    returning * into v_k;
  else
    update public.patient_kyc_verifications
       set updated_at = now()
     where id = v_k.id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'status', 'pending',
    'reason', 'pide_kyc',
    'charge_id', v_c.id,
    'order_number', v_c.order_number,
    'verification_id', v_k.id,
    'attempt', v_k.attempt,
    'needs_provider_session', true
  );
end;
$$;

revoke all on function public.helios_kyc_request_for_charge(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.helios_kyc_request_for_charge(uuid, text, boolean, text) to service_role;

create or replace function public.helios_patient_decision(
  p_charge_id     uuid,
  p_decision      text,
  p_from_phone    text,
  p_wa_message_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, ledger, audit, pg_temp
as $$
declare
  v_c        public.charges%rowtype;
  v_p        public.profiles%rowtype;
  v_decision text := lower(btrim(coalesce(p_decision, '')));
  v_msg_id   text := nullif(btrim(coalesce(p_wa_message_id, '')), '');
  v_ok       boolean;
  v_limit    numeric(18,4);
begin
  if v_decision not in ('si', 'no') or v_msg_id is null then
    return jsonb_build_object('ok', false, 'reason', 'peticion_invalida');
  end if;

  -- Un reintento del mismo mensaje: lo que ya se decidió.
  select * into v_c from public.charges where answer_wa_message_id = v_msg_id;
  if found then
    return jsonb_build_object('ok', v_c.status in ('confirmed', 'declined', 'awaiting_down_payment'), 'duplicate', true,
                              'charge_id', v_c.id, 'status', v_c.status::text,
                              'order_number', v_c.order_number);
  end if;

  select * into v_c from public.charges where id = p_charge_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_existe');
  end if;

  if v_c.status <> 'pending' then
    -- Pulsó el botón de una orden que ya venció.
    if v_c.status = 'expired' and v_c.answered_at is null then
      perform public.helios_tell_patient(v_c.user_id, public.helios_patient_decision_text(v_c.id, 'vencida'));
    end if;
    return jsonb_build_object('ok', false, 'reason', 'no_pendiente', 'status', v_c.status::text);
  end if;

  if v_c.expires_at <= now() then
    update public.charges set status = 'expired' where id = v_c.id;
    perform public.helios_notify_staff_of_charge(v_c.id, 'vencida');
    perform public.helios_tell_patient(v_c.user_id, public.helios_patient_decision_text(v_c.id, 'vencida'));
    return jsonb_build_object('ok', false, 'reason', 'vencida', 'status', 'expired');
  end if;

  select * into v_p from public.profiles where id = v_c.user_id for update;

  if regexp_replace(coalesce(p_from_phone, ''), '\D', '', 'g')
     <> regexp_replace(coalesce(v_p.phone_e164, '-'), '\D', '', 'g') then
    return jsonb_build_object('ok', false, 'reason', 'otro_telefono');
  end if;

  -- Si necesita verificación con Didit, el «Sí» inicia o reenvía el enlace
  -- sin cerrar la orden todavía.
  if v_decision = 'si' and public.helios_patient_needs_kyc(v_p.id) then
    return public.helios_kyc_request_for_charge(v_c.id, v_msg_id, false, 'pide_kyc');
  end if;

  update public.charges
     set answered_at = now(), answer_wa_message_id = v_msg_id
   where id = v_c.id;

  if v_decision = 'no' then
    update public.charges
       set status = 'declined', decline_reason = 'paciente'
     where id = v_c.id;
    perform public.helios_notify_staff_of_charge(v_c.id, 'rechazada');
    perform public.helios_tell_patient(v_c.user_id, public.helios_patient_decision_text(v_c.id, 'no'));
    return jsonb_build_object('ok', true, 'charge_id', v_c.id, 'status', 'declined',
                              'decline_reason', 'paciente', 'order_number', v_c.order_number);
  end if;

  -- «Sí»: revalidar lo que pudo cambiar mientras esperaba.
  v_ok := v_p.status = 'active'
          and not v_p.is_blacklisted
          and not public.helios_spend_blocked(v_p.id)
          and public.can_take_debt(v_p.id);

  if v_ok then
    begin
      perform public.helios_assert_merchant_operating(v_c.merchant_id);
    exception when others then
      v_ok := false;
    end;
  end if;

  if v_ok then
    -- El cupo ocupado incluye ya la reserva de ESTA orden.
    select l.monthly_limit_usd into v_limit from public.levels l where l.level = v_p.level;
    v_ok := public.helios_credit_used_usd(v_p.id) <= coalesce(v_limit, 0);
  end if;

  if v_ok then
    begin
      perform public.helios_finalize_charge(v_c.id, 'whatsapp', null);
    exception when others then
      -- Se deshace todo lo de la confirmación; la orden se rechaza abajo.
      v_ok := false;
    end;
  end if;

  if not v_ok then
    update public.charges
       set status = 'declined', decline_reason = 'no_disponible'
     where id = v_c.id;
    perform public.helios_notify_staff_of_charge(v_c.id, 'rechazada');
    -- Al paciente: si debe una cuota, que la pague; si no, sin detalles.
    if public.helios_available_blocked_reason(v_p.id) = 'cuota_vencida' then
      perform public.helios_tell_patient(v_c.user_id, public.helios_patient_decision_text(v_c.id, 'cuota_vencida'),
                                         '[{"id":"paciente:pagar","title":"Pagar mi cuota"}]'::jsonb);
    else
      perform public.helios_tell_patient(v_c.user_id, public.helios_patient_decision_text(v_c.id, 'no_disponible'),
                                         '[{"id":"paciente:ayuda","title":"Hablar con alguien"}]'::jsonb);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'no_disponible', 'charge_id', v_c.id,
                              'status', 'declined', 'order_number', v_c.order_number);
  end if;

  -- Con inicial, la orden espera el pago y al médico se le avisa cuando se apruebe.
  select * into v_c from public.charges where id = v_c.id;
  if v_c.status = 'awaiting_down_payment' then
    return jsonb_build_object('ok', true, 'charge_id', v_c.id, 'status', 'awaiting_down_payment',
                              'down_payment_due_at', v_c.down_payment_due_at,
                              'order_number', v_c.order_number);
  end if;

  perform public.helios_notify_staff_of_charge(v_c.id, 'aceptada');
  return jsonb_build_object('ok', true, 'charge_id', v_c.id, 'status', 'confirmed',
                            'order_number', v_c.order_number);
end;
$$;

revoke all on function public.helios_patient_decision(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.helios_patient_decision(uuid, text, text, text) to service_role;

/** Reintento de verificación Didit desde el botón `kyc_reintentar:<charge_id>`. */
create or replace function public.helios_patient_kyc_retry(
  p_charge_id     uuid,
  p_from_phone    text,
  p_wa_message_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_c      public.charges%rowtype;
  v_p      public.profiles%rowtype;
  v_msg_id text := nullif(btrim(coalesce(p_wa_message_id, '')), '');
begin
  if v_msg_id is null then
    return jsonb_build_object('ok', false, 'reason', 'peticion_invalida');
  end if;

  select * into v_c from public.charges where id = p_charge_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_existe');
  end if;

  if v_c.status <> 'pending' then
    if v_c.status = 'expired' and v_c.answered_at is null then
      perform public.helios_tell_patient(v_c.user_id, public.helios_patient_decision_text(v_c.id, 'vencida'));
    end if;
    return jsonb_build_object('ok', false, 'reason', 'no_pendiente', 'status', v_c.status::text);
  end if;

  if v_c.expires_at <= now() then
    update public.charges set status = 'expired' where id = v_c.id;
    perform public.helios_notify_staff_of_charge(v_c.id, 'vencida');
    perform public.helios_tell_patient(v_c.user_id, public.helios_patient_decision_text(v_c.id, 'vencida'));
    return jsonb_build_object('ok', false, 'reason', 'vencida', 'status', 'expired');
  end if;

  select * into v_p from public.profiles where id = v_c.user_id for update;

  if regexp_replace(coalesce(p_from_phone, ''), '\D', '', 'g')
     <> regexp_replace(coalesce(v_p.phone_e164, '-'), '\D', '', 'g') then
    return jsonb_build_object('ok', false, 'reason', 'otro_telefono');
  end if;

  if not public.helios_patient_needs_kyc(v_p.id) then
    return public.helios_patient_decision(v_c.id, 'si', p_from_phone, v_msg_id);
  end if;

  return public.helios_kyc_request_for_charge(v_c.id, v_msg_id, true, 'pide_kyc');
end;
$$;

revoke all on function public.helios_patient_kyc_retry(uuid, text, text) from public, anon, authenticated;
grant execute on function public.helios_patient_kyc_retry(uuid, text, text) to service_role;

/** Asocia la sesión de Didit recién creada y encola el botón CTA URL al paciente. */
create or replace function public.helios_kyc_attach_session(
  p_verification_id uuid,
  p_session_id      text,
  p_session_url     text,
  p_kind            text default 'pide_kyc'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_k    public.patient_kyc_verifications%rowtype;
  v_p    public.profiles%rowtype;
  v_sid  text := nullif(btrim(coalesce(p_session_id, '')), '');
  v_url  text := nullif(btrim(coalesce(p_session_url, '')), '');
  v_kind text := coalesce(nullif(btrim(coalesce(p_kind, '')), ''), 'pide_kyc');
begin
  select * into v_k
  from public.patient_kyc_verifications
  where id = p_verification_id
  for update;

  if not found then
    raise exception 'Verificación no encontrada: %', p_verification_id using errcode = 'P0002';
  end if;

  if v_k.status not in ('creando', 'en_curso') then
    return jsonb_build_object('ok', false, 'reason', 'ya_resuelta', 'status', v_k.status);
  end if;

  if v_sid is null or v_url is null then
    raise exception 'Faltan los datos de la sesión de Didit' using errcode = '22023';
  end if;

  update public.patient_kyc_verifications
     set status = 'en_curso',
         didit_session_id = v_sid,
         didit_session_url = v_url,
         updated_at = now()
   where id = v_k.id;

  select * into v_p from public.profiles where id = v_k.profile_id;

  perform public.helios_whatsapp_patient_cta(
    v_p.phone_e164,
    coalesce(
      public.helios_patient_decision_text(v_k.charge_id, v_kind),
      'Para confirmar tu pago en cuotas necesitamos verificar tu identidad con tu cédula y una selfie rápida 🪪🤳. Toca el botón para abrir la cámara:'
    ),
    'Verificar identidad',
    v_url,
    v_p.id,
    v_k.charge_id
  );

  return jsonb_build_object(
    'ok', true,
    'verification_id', v_k.id,
    'session_id', v_sid,
    'session_url', v_url
  );
end;
$$;

revoke all on function public.helios_kyc_attach_session(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.helios_kyc_attach_session(uuid, text, text, text) to service_role;

/** Marca un intento `creando` que falló al llamar a Didit y avisa al paciente para reintentar. */
create or replace function public.helios_kyc_session_failed(
  p_verification_id uuid,
  p_error           text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_k public.patient_kyc_verifications%rowtype;
begin
  select * into v_k
  from public.patient_kyc_verifications
  where id = p_verification_id
  for update;

  if not found then
    raise exception 'Verificación no encontrada: %', p_verification_id using errcode = 'P0002';
  end if;

  if v_k.status <> 'creando' then
    return jsonb_build_object('ok', false, 'verification_id', v_k.id, 'status', v_k.status);
  end if;

  update public.patient_kyc_verifications
     set status = 'error_proveedor',
         reason = 'error_creacion',
         error = left(coalesce(p_error, ''), 500),
         resolved_at = now(),
         updated_at = now()
   where id = v_k.id;

  if v_k.charge_id is not null then
    perform public.helios_tell_patient(
      v_k.profile_id,
      public.helios_patient_decision_text(v_k.charge_id, 'kyc_error_proveedor'),
      jsonb_build_array(
        jsonb_build_object('id', 'kyc_reintentar:' || v_k.charge_id, 'title', 'Intentar de nuevo'),
        jsonb_build_object('id', 'paciente:ayuda', 'title', 'Hablar con alguien')
      )
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'verification_id', v_k.id,
    'status', 'error_proveedor'
  );
end;
$$;

revoke all on function public.helios_kyc_session_failed(uuid, text) from public, anon, authenticated;
grant execute on function public.helios_kyc_session_failed(uuid, text) to service_role;

create or replace function public.helios_patient_id_photo(
  p_from_phone    text,
  p_wa_message_id text,
  p_media_id      text,
  p_mime          text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_msg   text := nullif(btrim(coalesce(p_wa_message_id, '')), '');
  v_media text := nullif(btrim(coalesce(p_media_id, '')), '');
  v_mime  text := lower(btrim(coalesce(p_mime, '')));
  v_tel   text := regexp_replace(coalesce(p_from_phone, ''), '\D', '', 'g');
  v_c     public.charges%rowtype;
  v_foto  public.patient_id_photos%rowtype;
  v_ext   text;
  v_ruta  text;
  v_res   jsonb;
  v_acuse uuid;
begin
  if v_msg is null or v_tel = '' then
    return jsonb_build_object('ok', false, 'handled', false, 'reason', 'peticion_invalida');
  end if;

  -- Un reintento del mismo mensaje.
  select * into v_foto from public.patient_id_photos where wa_message_id = v_msg;
  if found then
    return jsonb_build_object('ok', true, 'handled', true, 'duplicate', true, 'id_photo_id', v_foto.id,
                              'charge_id', v_foto.charge_id);
  end if;

  -- Si hay una orden esperando verificación con Didit, no se envía al lector:
  -- se le recuerda usar el botón con la cámara.
  select c.* into v_c
  from public.charges c
  join public.profiles p on p.id = c.user_id
  where regexp_replace(coalesce(p.phone_e164, ''), '\D', '', 'g') = v_tel
    and c.status = 'pending'
    and c.expires_at > now()
    and c.kyc_requested_at is not null
    and c.answered_at is null
    and c.kyc_requested_at > now() - interval '24 hours'
    and public.helios_patient_needs_kyc(c.user_id)
  order by c.kyc_requested_at desc
  limit 1
  for update of c;

  if found then
    v_res := public.helios_kyc_request_for_charge(v_c.id, v_msg, false, 'pide_kyc_enlace');
    return v_res || jsonb_build_object(
      'handled', true,
      'skip_lector', true,
      'reason', 'recordatorio_kyc',
      'kyc_kind', 'pide_kyc_enlace'
    );
  end if;

  -- Rama legacy: órdenes viejas abiertas que ya habían pedido foto manual.
  select c.* into v_c
  from public.charges c
  join public.profiles p on p.id = c.user_id
  where regexp_replace(coalesce(p.phone_e164, ''), '\D', '', 'g') = v_tel
    and c.id_photo_requested_at is not null
    and c.answered_at is null
    and (c.status = 'pending' or (c.status = 'expired' and p.id_photo_at is null))
    and c.id_photo_requested_at > now() - interval '24 hours'
  order by c.id_photo_requested_at desc
  limit 1
  for update of c;

  if not found then
    return jsonb_build_object('ok', false, 'handled', false, 'reason', 'no_esperada');
  end if;

  if v_media is null or v_mime not in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf') then
    perform public.helios_tell_patient(v_c.user_id, public.helios_patient_decision_text(v_c.id, 'pide_cedula'));
    return jsonb_build_object('ok', false, 'handled', true, 'reason', 'formato', 'charge_id', v_c.id);
  end if;

  v_ext := case v_mime when 'image/png' then 'png' when 'image/webp' then 'webp'
                       when 'image/heic' then 'heic' when 'application/pdf' then 'pdf' else 'jpg' end;
  v_ruta := v_c.user_id || '/' || regexp_replace(v_msg, '[^A-Za-z0-9._-]', '_', 'g') || '.' || v_ext;

  insert into public.patient_id_photos (profile_id, charge_id, wa_message_id, phone_e164, media_id, mime, storage_path)
  values (v_c.user_id, v_c.id, v_msg, coalesce(public.helios_wa_e164(p_from_phone), p_from_phone), v_media, v_mime, v_ruta)
  returning * into v_foto;

  update public.profiles
     set id_photo_path = v_ruta, id_photo_at = now(), id_photo_wa_message_id = v_msg
   where id = v_c.user_id;

  -- El mismo camino que el «Sí»: con la foto ya guardada, confirma.
  v_res := public.helios_patient_decision(v_c.id, 'si', p_from_phone, v_msg);

  -- El acuse, antes que la bienvenida o la inicial que encoló la confirmación.
  if v_res ->> 'status' in ('confirmed', 'awaiting_down_payment') and public.helios_whatsapp_window_open(p_from_phone) then
    begin
      v_acuse := public.helios_whatsapp_patient_text(
        p_from_phone, public.helios_patient_decision_text(v_c.id, 'cedula_recibida'), v_c.user_id);
      update public.outbound_messages
         set next_attempt_at = now() - interval '1 second'
       where id = v_acuse;
    exception when others then
      raise warning 'No se encoló el acuse de la cédula de %: %', v_c.user_id, sqlerrm;
    end;
  end if;

  return v_res || jsonb_build_object('handled', true, 'id_photo_id', v_foto.id);
end;
$$;

revoke all on function public.helios_patient_id_photo(text, text, text, text) from public, anon, authenticated;
grant execute on function public.helios_patient_id_photo(text, text, text, text) to service_role;

/** Registra el veredicto de Didit, valida cédula/edad/nombre y confirma la orden si aplica. */
create or replace function public.helios_kyc_record_decision(
  p_session_id       text,
  p_status           text,
  p_document         text default null,
  p_first_name       text default null,
  p_last_name        text default null,
  p_full_name        text default null,
  p_birth_date       date default null,
  p_face_match_score numeric default null,
  p_liveness_score   numeric default null,
  p_liveness_method  text default null,
  p_document_type    text default null,
  p_issuing_state    text default null,
  p_warnings         jsonb default '[]'::jsonb,
  p_signals          jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, ledger, audit, pg_temp
as $$
declare
  v_sid        text := btrim(coalesce(p_session_id, ''));
  v_didit_norm text := lower(btrim(coalesce(p_status, '')));
  v_k          public.patient_kyc_verifications%rowtype;
  v_p          public.profiles%rowtype;
  v_c          public.charges%rowtype;
  v_first      text := nullif(btrim(regexp_replace(coalesce(p_first_name, ''), '\s+', ' ', 'g')), '');
  v_last       text := nullif(btrim(regexp_replace(coalesce(p_last_name, ''), '\s+', ' ', 'g')), '');
  v_full       text;
  v_doc        text := nullif(btrim(coalesce(p_document, '')), '');
  v_doc_leido  text;
  v_doc_reg    text;
  v_num_ok     boolean;
  v_birth      date;
  v_age        integer;
  v_suyo       text[];
  v_leido      text[];
  v_nom_ok     boolean;
  v_final      text;
  v_reason     text;
  v_prev       integer := 0;
  v_max        integer;
  v_btns       jsonb;
  v_res        jsonb := null;
  v_acuse      uuid;
begin
  select * into v_k
  from public.patient_kyc_verifications
  where didit_session_id = v_sid
  for update;

  if not found then
    raise exception 'Sesión de Didit desconocida: %', p_session_id using errcode = 'P0002';
  end if;

  if v_k.status in ('aprobado', 'en_revision', 'rechazado', 'abandonado') then
    return jsonb_build_object(
      'ok', true,
      'ignored', 'already_resolved',
      'status', v_k.status,
      'reason', v_k.reason,
      'verification_id', v_k.id,
      'profile_id', v_k.profile_id
    );
  end if;

  v_full := nullif(btrim(regexp_replace(
    coalesce(
      nullif(btrim(concat_ws(' ', v_first, v_last)), ''),
      p_full_name,
      ''
    ),
    '\s+', ' ', 'g'
  )), '');

  update public.patient_kyc_verifications
     set didit_status         = coalesce(nullif(btrim(coalesce(p_status, '')), ''), didit_status),
         extracted_document   = coalesce(v_doc, extracted_document),
         extracted_name       = coalesce(v_full, extracted_name),
         extracted_first_name = coalesce(v_first, extracted_first_name),
         extracted_last_name  = coalesce(v_last, extracted_last_name),
         extracted_birth      = coalesce(p_birth_date, extracted_birth),
         face_match_score     = coalesce(p_face_match_score, face_match_score),
         liveness_score       = coalesce(p_liveness_score, liveness_score),
         liveness_method      = coalesce(nullif(btrim(coalesce(p_liveness_method, '')), ''), liveness_method),
         document_type        = coalesce(nullif(btrim(coalesce(p_document_type, '')), ''), document_type),
         issuing_state        = coalesce(nullif(btrim(coalesce(p_issuing_state, '')), ''), issuing_state),
         warnings             = case when p_warnings is not null and jsonb_typeof(p_warnings) = 'array' then p_warnings else warnings end,
         signals              = coalesce(signals, '{}'::jsonb) || (coalesce(p_signals, '{}'::jsonb) - 'ip' - 'ip_address' - 'device'),
         updated_at           = now()
   where id = v_k.id
  returning * into v_k;

  -- Estados intermedios: sigue en curso.
  if v_didit_norm not in ('abandoned', 'expired', 'kyc expired', 'declined', 'approved', 'in review') then
    return jsonb_build_object(
      'ok', true,
      'status', 'en_curso',
      'pending', true,
      'verification_id', v_k.id,
      'profile_id', v_k.profile_id
    );
  end if;

  select * into v_p from public.profiles where id = v_k.profile_id for update;
  if v_k.charge_id is not null then
    select * into v_c from public.charges where id = v_k.charge_id;
    select count(*)::integer into v_prev
    from public.patient_kyc_verifications
    where charge_id = v_k.charge_id
      and status not in ('error_proveedor', 'creando');
  end if;
  v_max := greatest(1, coalesce(public.helios_parameter('kyc_max_attempts_per_charge', 3)::integer, 3));

  -- Abandono o vencimiento del enlace de Didit.
  if v_didit_norm in ('abandoned', 'expired', 'kyc expired') then
    v_reason := case when v_didit_norm = 'abandoned' then 'abandonado' else 'caducado' end;
    update public.patient_kyc_verifications
       set status = 'abandonado',
           reason = v_reason,
           resolved_at = now(),
           updated_at = now()
     where id = v_k.id;

    if v_c.id is not null and v_c.status = 'pending' and v_c.expires_at > now() then
      if v_prev < v_max then
        v_btns := jsonb_build_array(
          jsonb_build_object('id', 'kyc_reintentar:' || v_c.id, 'title', 'Intentar de nuevo'),
          jsonb_build_object('id', 'paciente:ayuda', 'title', 'Hablar con alguien')
        );
        perform public.helios_tell_patient(
          v_p.id,
          public.helios_patient_decision_text(v_c.id, 'kyc_abandonado'),
          v_btns
        );
      else
        perform public.helios_tell_patient(
          v_p.id,
          public.helios_patient_decision_text(v_c.id, 'kyc_limite_intentos'),
          '[{"id":"paciente:ayuda","title":"Hablar con alguien"}]'::jsonb
        );
      end if;
    end if;

    return jsonb_build_object(
      'ok', false,
      'status', 'abandonado',
      'reason', v_reason,
      'verification_id', v_k.id,
      'profile_id', v_p.id
    );
  end if;

  -- Rechazo directo de Didit.
  if v_didit_norm = 'declined' then
    update public.patient_kyc_verifications
       set status = 'rechazado',
           reason = 'proveedor_rechazo',
           resolved_at = now(),
           updated_at = now()
     where id = v_k.id;

    if v_c.id is not null and v_c.status = 'pending' and v_c.expires_at > now() then
      if v_prev < v_max then
        v_btns := jsonb_build_array(
          jsonb_build_object('id', 'kyc_reintentar:' || v_c.id, 'title', 'Intentar de nuevo'),
          jsonb_build_object('id', 'paciente:ayuda', 'title', 'Hablar con alguien')
        );
        perform public.helios_tell_patient(
          v_p.id,
          public.helios_patient_decision_text(v_c.id, 'kyc_declinado'),
          v_btns
        );
      else
        perform public.helios_tell_patient(
          v_p.id,
          public.helios_patient_decision_text(v_c.id, 'kyc_limite_intentos'),
          '[{"id":"paciente:ayuda","title":"Hablar con alguien"}]'::jsonb
        );
      end if;
    end if;

    return jsonb_build_object(
      'ok', false,
      'status', 'rechazado',
      'reason', 'proveedor_rechazo',
      'verification_id', v_k.id,
      'profile_id', v_p.id
    );
  end if;

  -- Approved / In Review: validar cédula, edad y nombre.
  v_doc_leido := ltrim(regexp_replace(coalesce(v_k.extracted_document, ''), '\D', '', 'g'), '0');
  v_doc_reg   := ltrim(regexp_replace(coalesce(v_p.document_number, ''), '\D', '', 'g'), '0');
  v_num_ok    := v_doc_leido <> '' and v_doc_reg <> '' and v_doc_leido = v_doc_reg;

  if not v_num_ok then
    update public.patient_kyc_verifications
       set status = 'rechazado',
           reason = 'cedula_distinta',
           resolved_at = now(),
           updated_at = now()
     where id = v_k.id;

    if v_c.id is not null and v_c.status = 'pending' and v_c.expires_at > now() then
      if v_prev < v_max then
        v_btns := jsonb_build_array(
          jsonb_build_object('id', 'kyc_reintentar:' || v_c.id, 'title', 'Intentar de nuevo'),
          jsonb_build_object('id', 'paciente:ayuda', 'title', 'Hablar con alguien')
        );
      else
        v_btns := '[{"id":"paciente:ayuda","title":"Hablar con alguien"}]'::jsonb;
      end if;
      perform public.helios_tell_patient(
        v_p.id,
        public.helios_patient_decision_text(v_c.id, 'kyc_cedula_distinta'),
        v_btns
      );
    end if;

    return jsonb_build_object(
      'ok', false,
      'status', 'rechazado',
      'reason', 'cedula_distinta',
      'verification_id', v_k.id,
      'profile_id', v_p.id
    );
  end if;

  v_birth := coalesce(p_birth_date, v_k.extracted_birth);
  v_age := case
    when v_birth is null then null
    else extract(year from age(public.helios_business_date(now()), v_birth))::integer
  end;

  if v_age is not null and v_age < 18 then
    update public.patient_kyc_verifications
       set status = 'rechazado',
           reason = 'menor_de_edad',
           resolved_at = now(),
           updated_at = now()
     where id = v_k.id;

    if v_c.id is not null and v_c.status = 'pending' and v_c.expires_at > now() then
      perform public.helios_tell_patient(
        v_p.id,
        public.helios_patient_decision_text(v_c.id, 'kyc_menor'),
        '[{"id":"paciente:ayuda","title":"Hablar con alguien"}]'::jsonb
      );
    end if;

    return jsonb_build_object(
      'ok', false,
      'status', 'rechazado',
      'reason', 'menor_de_edad',
      'verification_id', v_k.id,
      'profile_id', v_p.id
    );
  end if;

  v_suyo  := public.helios_palabras_del_nombre(
               coalesce(nullif(btrim(v_p.full_name), ''), concat_ws(' ', v_p.first_name, v_p.last_name)));
  v_leido := public.helios_palabras_del_nombre(coalesce(v_k.extracted_name, v_full));
  v_nom_ok := cardinality(v_suyo) > 0 and v_suyo <@ v_leido;

  if v_didit_norm = 'in review' then
    v_final  := 'en_revision';
    v_reason := 'en_revision_didit';
  elsif not v_nom_ok then
    v_final  := 'en_revision';
    v_reason := 'nombre_no_coincide';
  else
    v_final  := 'aprobado';
    v_reason := null;
  end if;

  update public.patient_kyc_verifications
     set status = v_final,
         reason = v_reason,
         resolved_at = now(),
         updated_at = now()
   where id = v_k.id;

  update public.profiles
     set kyc_verified_at = coalesce(kyc_verified_at, now()),
         kyc_status      = v_final,
         kyc_session_id  = v_sid
   where id = v_p.id;

  if v_k.charge_id is not null then
    v_res := public.helios_patient_decision(v_k.charge_id, 'si', v_p.phone_e164, 'didit:' || v_sid);
    if coalesce((v_res ->> 'ok')::boolean, false)
       and v_res ->> 'status' in ('confirmed', 'awaiting_down_payment')
       and public.helios_whatsapp_window_open(v_p.phone_e164) then
      begin
        v_acuse := public.helios_whatsapp_patient_text(
          v_p.phone_e164,
          public.helios_patient_decision_text(v_k.charge_id, 'kyc_recibido'),
          v_p.id
        );
        update public.outbound_messages
           set next_attempt_at = now() - interval '1 second'
         where id = v_acuse;
      exception when others then
        raise warning 'No se encoló el acuse KYC de %: %', v_p.id, sqlerrm;
      end;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'status', v_final,
    'reason', v_reason,
    'verification_id', v_k.id,
    'profile_id', v_p.id,
    'charge_result', v_res
  );
end;
$$;

revoke all on function public.helios_kyc_record_decision(text, text, text, text, text, text, date, numeric, numeric, text, text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.helios_kyc_record_decision(text, text, text, text, text, text, date, numeric, numeric, text, text, text, jsonb, jsonb) to service_role;

/** Guarda las rutas de las imágenes de frente y selfie subidas al bucket privado `patient-ids`. */
create or replace function public.helios_kyc_store_images(
  p_verification_id uuid,
  p_front_path      text default null,
  p_selfie_path     text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_front  text := nullif(btrim(coalesce(p_front_path, '')), '');
  v_selfie text := nullif(btrim(coalesce(p_selfie_path, '')), '');
begin
  if v_front is null and v_selfie is null then
    return false;
  end if;

  update public.patient_kyc_verifications
     set front_image_path  = coalesce(v_front, front_image_path),
         front_stored_at   = case when v_front is not null then coalesce(front_stored_at, now()) else front_stored_at end,
         selfie_image_path = coalesce(v_selfie, selfie_image_path),
         selfie_stored_at  = case when v_selfie is not null then coalesce(selfie_stored_at, now()) else selfie_stored_at end,
         updated_at        = now()
   where id = p_verification_id;

  return found;
end;
$$;

revoke all on function public.helios_kyc_store_images(uuid, text, text) from public, anon, authenticated;
grant execute on function public.helios_kyc_store_images(uuid, text, text) to service_role;

/** Toma turno para consultar el veredicto en Didit con throttle de 10 segundos y devuelve el WhatsApp de Helios. */
create or replace function public.helios_kyc_claim_sync(p_session_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sid         text := nullif(btrim(coalesce(p_session_id, '')), '');
  v_wa          text;
  v_k           public.patient_kyc_verifications%rowtype;
  v_should_sync boolean := false;
begin
  select whatsapp_number into v_wa from public.platform_contact where id;

  if v_sid is null then
    return jsonb_build_object(
      'whatsapp_number', v_wa,
      'should_sync', false,
      'status', null,
      'verification_id', null,
      'profile_id', null
    );
  end if;

  select * into v_k
  from public.patient_kyc_verifications
  where didit_session_id = v_sid
  for update skip locked;

  if not found then
    select * into v_k
    from public.patient_kyc_verifications
    where didit_session_id = v_sid;

    return jsonb_build_object(
      'whatsapp_number', v_wa,
      'should_sync', false,
      'status', v_k.status,
      'verification_id', v_k.id,
      'profile_id', v_k.profile_id
    );
  end if;

  v_should_sync := v_k.status in ('creando', 'en_curso')
                   and (v_k.didit_synced_at is null or v_k.didit_synced_at <= now() - interval '10 seconds');

  if v_should_sync then
    update public.patient_kyc_verifications
       set didit_synced_at = now(),
           updated_at = now()
     where id = v_k.id;
  end if;

  return jsonb_build_object(
    'whatsapp_number', v_wa,
    'should_sync', v_should_sync,
    'status', v_k.status,
    'verification_id', v_k.id,
    'profile_id', v_k.profile_id
  );
end;
$$;

revoke all on function public.helios_kyc_claim_sync(text) from public, anon, authenticated;
grant execute on function public.helios_kyc_claim_sync(text) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Superadmin, Alertas y Capacitación
-- ---------------------------------------------------------------------------

create or replace function public.admin_patient_id_photo(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_p     public.profiles%rowtype;
  v_f     public.patient_id_photos%rowtype;
  v_k     public.patient_kyc_verifications%rowtype;
  v_ord   bigint;
  v_k_ord bigint;
  v_kyc   jsonb := null;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  select * into v_p from public.profiles where id = p_user;
  if not found then
    raise exception 'No existe ese paciente' using errcode = 'P0002';
  end if;

  select * into v_k
  from public.patient_kyc_verifications
  where profile_id = p_user
  order by (didit_session_id = v_p.kyc_session_id) desc nulls last,
           (status in ('aprobado', 'en_revision')) desc,
           created_at desc
  limit 1;

  if v_k.id is not null then
    select c.order_number into v_k_ord from public.charges c where c.id = v_k.charge_id;
    v_kyc := jsonb_build_object(
      'id',                   v_k.id,
      'status',               v_k.status,
      'reason',               v_k.reason,
      'attempt',              v_k.attempt,
      'didit_session_id',     v_k.didit_session_id,
      'didit_status',         v_k.didit_status,
      'didit_synced_at',      v_k.didit_synced_at,
      'extracted_document',   v_k.extracted_document,
      'extracted_name',       v_k.extracted_name,
      'extracted_first_name', v_k.extracted_first_name,
      'extracted_last_name',  v_k.extracted_last_name,
      'extracted_birth',      v_k.extracted_birth,
      'face_match', case
        when v_k.face_match_score is null then 'sin_dato'
        when v_k.face_match_score >= 75 then 'alta'
        when v_k.face_match_score >= 55 then 'media'
        else 'baja'
      end,
      'liveness', case
        when v_k.liveness_score is null then 'sin_dato'
        when v_k.liveness_score >= 75 then 'alta'
        when v_k.liveness_score >= 55 then 'media'
        else 'baja'
      end,
      'liveness_method',  v_k.liveness_method,
      'document_type',    v_k.document_type,
      'issuing_state',    v_k.issuing_state,
      'warnings',         coalesce(v_k.warnings, '[]'::jsonb),
      'has_front_image',  v_k.front_image_path is not null and v_k.front_stored_at is not null,
      'has_selfie_image', v_k.selfie_image_path is not null and v_k.selfie_stored_at is not null,
      'order_number',     v_k_ord,
      'created_at',       v_k.created_at,
      'resolved_at',      v_k.resolved_at
    );
  end if;

  -- Legacy: la de su perfil; si no tiene (no se pudo bajar), la última que mandó.
  select * into v_f from public.patient_id_photos
   where profile_id = p_user
   order by (wa_message_id = v_p.id_photo_wa_message_id) desc nulls last, created_at desc
   limit 1;

  if v_f.id is null then
    return jsonb_build_object(
      'has_photo',       (v_p.id_photo_at is not null or v_p.kyc_verified_at is not null),
      'needs_photo',     public.helios_patient_needs_kyc(p_user),
      'kyc_required',    v_p.kyc_required,
      'kyc_status',      v_p.kyc_status,
      'kyc_verified_at', v_p.kyc_verified_at,
      'kyc',             v_kyc
    );
  end if;

  select c.order_number into v_ord from public.charges c where c.id = v_f.charge_id;

  return jsonb_build_object(
    'has_photo',       (v_p.id_photo_at is not null or v_p.kyc_verified_at is not null),
    'needs_photo',     public.helios_patient_needs_kyc(p_user),
    'kyc_required',    v_p.kyc_required,
    'kyc_status',      v_p.kyc_status,
    'kyc_verified_at', v_p.kyc_verified_at,
    'photo_id',        v_f.id,
    'received_at',     v_f.created_at,
    'stored',          v_f.stored_at is not null,
    'mime',            v_f.mime,
    'status',          v_f.status,
    'reason',          v_f.reason,
    'read_number',     v_f.read_number,
    'read_name',       v_f.read_name,
    'reviewed_at',     v_f.reviewed_at,
    'order_number',    v_ord,
    'kyc',             v_kyc
  );
end;
$$;

revoke all on function public.admin_patient_id_photo(uuid) from public, anon;
grant execute on function public.admin_patient_id_photo(uuid) to authenticated;

create or replace function public.admin_open_patient_id_photo(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_p      public.profiles%rowtype;
  v_f      public.patient_id_photos%rowtype;
  v_k      public.patient_kyc_verifications%rowtype;
  v_front  text;
  v_selfie text;
  v_path   text;
  v_mime   text;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  select * into v_p from public.profiles where id = p_user;
  if not found then
    raise exception 'No existe ese paciente' using errcode = 'P0002';
  end if;

  select * into v_k
  from public.patient_kyc_verifications
  where profile_id = p_user
    and (
      (front_image_path is not null and front_stored_at is not null)
      or (selfie_image_path is not null and selfie_stored_at is not null)
    )
  order by (didit_session_id = v_p.kyc_session_id) desc nulls last,
           (status in ('aprobado', 'en_revision')) desc,
           created_at desc
  limit 1;

  select * into v_f
  from public.patient_id_photos
  where profile_id = p_user and stored_at is not null
  order by (wa_message_id = v_p.id_photo_wa_message_id) desc nulls last, created_at desc
  limit 1;

  v_front  := case when v_k.front_stored_at is not null then nullif(btrim(coalesce(v_k.front_image_path, '')), '') end;
  v_selfie := case when v_k.selfie_stored_at is not null then nullif(btrim(coalesce(v_k.selfie_image_path, '')), '') end;

  v_path := coalesce(v_front, v_f.storage_path, v_selfie);
  if v_path is null then
    raise exception 'Ese paciente no tiene foto de su cédula guardada' using errcode = 'P0002';
  end if;

  if v_front is not null or (v_f.id is null and v_selfie is not null) then
    v_mime := case lower(right(v_path, 4))
      when '.png' then 'image/png'
      when 'webp' then 'image/webp'
      when '.pdf' then 'application/pdf'
      else 'image/jpeg'
    end;
  else
    v_mime := coalesce(v_f.mime, 'image/jpeg');
  end if;

  perform audit.log(auth.uid(), 'patient.id_photo_viewed', p_user,
    jsonb_build_object(
      'verification_id', v_k.id,
      'photo_id', v_f.id,
      'path', v_path,
      'selfie_path', v_selfie
    ));

  return jsonb_build_object(
    'bucket', 'patient-ids',
    'path', v_path,
    'selfie_path', v_selfie,
    'mime', v_mime
  );
end;
$$;

revoke all on function public.admin_open_patient_id_photo(uuid) from public, anon;
grant execute on function public.admin_open_patient_id_photo(uuid) to authenticated;

create or replace function public.admin_review_risk_alert(p_alert_key text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_key   text := trim(coalesce(p_alert_key, ''));
  v_note  text := nullif(trim(coalesce(p_note, '')), '');
  v_at    timestamptz;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  if v_key !~ ('^(relacionada|sobre_cupo|telefono_repetido|correo_repetido|correo_rebotado'
               '|rafaga_de_altas|rafaga_de_pacientes_nuevos|secretaria_concentrada'
               '|impago_primera_cuota_clinica|exposicion_clinica|referencia_repetida'
               '|cupo_al_limite_al_estrenar|consultas_de_cedula_excesivas|cedula_no_coincide'
               '|inicial_atascada|kyc_en_revision|kyc_cedula_no_coincide)'
               ':[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:.+$') then
    raise exception 'No existe la alerta «%»', v_key using errcode = '22023';
  end if;

  insert into public.risk_alert_reviews (alert_key, reviewed_by, reviewed_at, note)
  values (v_key, v_actor, now(), v_note)
  on conflict (alert_key) do update
    set reviewed_by = excluded.reviewed_by,
        reviewed_at = excluded.reviewed_at,
        note        = excluded.note
  returning reviewed_at into v_at;

  perform audit.log(v_actor, 'risk_alert.reviewed', split_part(v_key, ':', 2)::uuid,
    jsonb_build_object(
      'alert_key', v_key,
      'kind',      split_part(v_key, ':', 1),
      'note',      v_note
    ));

  return jsonb_build_object('ok', true, 'alert_key', v_key, 'reviewed_at', v_at);
end;
$$;

revoke all on function public.admin_review_risk_alert(text, text) from public, anon;
grant execute on function public.admin_review_risk_alert(text, text) to authenticated;

create or replace function public.admin_risk_alerts(
  p_limit      integer default 200,
  p_kinds      text[] default null,
  p_subject_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_today   date    := public.helios_business_date(now());
  v_limit   integer := greatest(least(coalesce(p_limit, 200), 1000), 1);
  v_window  constant integer := 90;
  -- Antes de esta fecha los límites cambiaron por migración, sin bitácora.
  c_escalera constant date := date '2026-09-10';
  v_desde   date;
  v_semana  date;
  -- Umbrales (docs/01 §3).
  v_altas     numeric := public.helios_parameter('alert_charges_per_merchant_day', 10);
  v_nuevos    numeric := public.helios_parameter('alert_new_patients_per_merchant_day', 8);
  v_staff_pct numeric := public.helios_parameter('alert_staff_share_pct', 80);
  v_staff_min numeric := public.helios_parameter('alert_staff_share_min_charges', 5);
  v_fpd_pct   numeric := public.helios_parameter('alert_fpd_merchant_pct', 25);
  v_fpd_min   numeric := public.helios_parameter('alert_fpd_min_cases', 5);
  v_expo      numeric := public.helios_parameter('alert_merchant_exposure_usd', 3000);
  v_estreno   numeric := public.helios_parameter('alert_first_charge_limit_pct', 90);
  v_atascada  numeric := public.helios_parameter('alert_down_payment_stuck_hours', 6);
  v_consultas integer := public.helios_eligibility_lookups_per_staff_day();
  v_kinds     text[]  := array[
    'telefono_repetido', 'correo_repetido', 'correo_rebotado',
    'rafaga_de_altas', 'rafaga_de_pacientes_nuevos', 'secretaria_concentrada',
    'impago_primera_cuota_clinica', 'exposicion_clinica',
    'referencia_repetida', 'cupo_al_limite_al_estrenar', 'consultas_de_cedula_excesivas',
    'consumo_sobre_cupo', 'cedula_no_coincide', 'inicial_atascada',
    'kyc_en_revision', 'kyc_cedula_no_coincide'];
  v_out jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'Solo personal de Helios' using errcode = '42501';
  end if;

  v_desde  := v_today - (v_window - 1);
  v_semana := date_trunc('week', v_today::timestamp)::date;

  with
  persona as (
    select p.id,
           coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '')) as nombre,
           p.status::text as status, p.created_at, p.is_test, p.level,
           p.phone_e164, lower(btrim(p.email)) as email, p.email_invalid_at
    from public.profiles p
  ),
  clinica as (
    select m.id, m.name, m.is_test from public.merchants m
  ),

  -- ── Paciente: teléfono y correo repetidos ───────────────────────────────
  tel as (
    select p.phone_e164 as valor, count(*) as n,
           (array_agg(p.id order by p.created_at desc, p.id desc))[1] as nuevo,
           max(p.created_at) as desde,
           jsonb_agg(jsonb_build_object('user_id', p.id, 'full_name', p.nombre, 'status', p.status,
                                        'created_at', p.created_at) order by p.created_at, p.id) as pacientes
    from persona p
    where not p.is_test and p.phone_e164 is not null
    group by p.phone_e164
    having count(*) > 1
  ),
  mail as (
    select p.email as valor, count(*) as n,
           (array_agg(p.id order by p.created_at desc, p.id desc))[1] as nuevo,
           max(p.created_at) as desde,
           jsonb_agg(jsonb_build_object('user_id', p.id, 'full_name', p.nombre, 'status', p.status,
                                        'created_at', p.created_at) order by p.created_at, p.id) as pacientes
    from persona p
    where not p.is_test and p.email is not null and p.email <> ''
    group by p.email
    having count(*) > 1
  ),

  -- ── Paciente: el correo rebotó ──────────────────────────────────────────
  rebote as (
    select p.id, p.email, p.email_invalid_at,
           (select jsonb_build_object('event', o.last_event, 'at', o.last_event_at,
                                      'message_id', o.id, 'template_key', o.template_key)
              from public.outbound_messages o
             where o.profile_id = p.id and o.channel = 'email'
               and o.last_event in ('bounced', 'complained')
             order by o.last_event_at desc nulls last, o.created_at desc
             limit 1) as ultimo
    from persona p
    where p.email_invalid_at is not null and not p.is_test
  ),

  -- ── Clínica: ráfagas de un día ──────────────────────────────────────────
  altas as (
    select c.merchant_id, c.business_date as dia, count(*) as n,
           (array_agg(c.confirmed_at order by c.confirmed_at))[v_altas::integer + 1] as desde
    from public.charges c
    where c.confirmed_at is not null and not c.is_test
      and c.business_date >= v_desde
    group by c.merchant_id, c.business_date
    having count(*) > v_altas
  ),
  nuevos as (
    select p.registered_merchant_id as merchant_id,
           public.helios_business_date(p.created_at) as dia, count(*) as n,
           (array_agg(p.created_at order by p.created_at))[v_nuevos::integer + 1] as desde
    from public.profiles p
    where p.registered_merchant_id is not null and not p.is_test
      and public.helios_business_date(p.created_at) >= v_desde
    group by 1, 2
    having count(*) > v_nuevos
  ),

  -- ── Personal: una sola persona hace casi todas las altas de la semana ──
  semana_staff as (
    select c.merchant_id,
           date_trunc('week', c.business_date::timestamp)::date as lunes,
           c.requested_by as staff_id,
           count(*) as n,
           sum(count(*)) over (partition by c.merchant_id, date_trunc('week', c.business_date::timestamp)) as total,
           max(c.confirmed_at) as ultimo
    from public.charges c
    where c.confirmed_at is not null and not c.is_test
      and c.business_date >= v_desde
    group by c.merchant_id, date_trunc('week', c.business_date::timestamp), c.requested_by
  ),
  concentrada as (
    select s.*, round(s.n * 100.0 / s.total, 1) as pct,
           (select count(distinct mu.user_id) from public.merchant_users mu
             where mu.merchant_id = s.merchant_id and mu.is_active) as personal
    from semana_staff s
    where s.total >= v_staff_min
      and s.n * 100.0 / s.total > v_staff_pct
  ),

  -- ── Clínica: sus pacientes no pagan la 1ª cuota ─────────────────────────
  fpd as (
    select c.merchant_id,
           count(*) as casos,
           count(*) filter (where i.status = 'pending') as impagas,
           max(i.due_date) filter (where i.status = 'pending') as ultima_impaga
    from public.installments i
    join public.charges c on c.id = i.charge_id
    where i.sequence = 1
      and i.due_date < v_today
      and i.due_date >= v_desde
      and c.status = 'confirmed'
      and not c.is_test and not i.is_test
    group by c.merchant_id
    having count(*) >= v_fpd_min
       and count(*) filter (where i.status = 'pending') * 100.0 / count(*) > v_fpd_pct
  ),

  -- ── Clínica: deuda viva originada ───────────────────────────────────────
  expo as (
    select c.merchant_id,
           sum(i.amount_usd) as deuda,
           sum(i.financed_usd) as principal,
           sum(i.amount_usd) filter (where i.due_date < v_today) as vencida,
           count(distinct i.user_id) as pacientes,
           max(c.confirmed_at) as ultimo
    from public.installments i
    join public.charges c on c.id = i.charge_id
    where i.status = 'pending'
      and i.written_off_at is null
      and c.status = 'confirmed'
      and not c.is_test and not i.is_test
    group by c.merchant_id
    having sum(i.amount_usd) > v_expo
  ),

  -- ── Paciente: la misma referencia de pago en pacientes distintos ────────
  ref_base as (
    select r.id, r.user_id, r.bank, r.reference, r.status::text as status, r.created_at,
           lower(regexp_replace(r.reference, '[^0-9A-Za-z]', '', 'g')) as ref
    from public.payment_reports r
    join persona p on p.id = r.user_id and not p.is_test
    where r.reference is not null
      and r.status <> 'rejected'
  ),
  refs as (
    select b.ref,
           count(distinct b.user_id) as personas,
           count(distinct lower(btrim(coalesce(b.bank, '')))) = 1 as mismo_banco,
           (array_agg(b.user_id order by b.created_at desc, b.id desc))[1] as nuevo,
           max(b.created_at) as desde,
           jsonb_agg(jsonb_build_object('report_id', b.id, 'user_id', b.user_id, 'bank', b.bank,
                                        'reference', b.reference, 'status', b.status,
                                        'created_at', b.created_at) order by b.created_at) as pagos
    from ref_base b
    where length(b.ref) >= 6
    group by b.ref
    having count(distinct b.user_id) > 1
       and max(b.created_at) >= (v_desde::timestamp at time zone 'America/Caracas')
  ),

  -- ── Paciente: estrenó usando casi todo su cupo ──────────────────────────
  primero as (
    select distinct on (c.user_id)
           c.user_id, c.id as charge_id, c.order_number, c.business_date, c.confirmed_at,
           c.merchant_id, coalesce(c.base_usd, c.amount_usd) as base
    from public.charges c
    where c.confirmed_at is not null and c.user_id is not null and not c.is_test
    order by c.user_id, c.confirmed_at, c.id
  ),
  estreno as (
    select x.*, l.monthly_limit_usd as limite,
           round(x.base * 100.0 / nullif(l.monthly_limit_usd, 0), 1) as pct
    from (
      select pr.*, coalesce(public.helios_level_at(pr.user_id, pr.confirmed_at), p.level) as nivel
      from primero pr
      join persona p on p.id = pr.user_id and not p.is_test
      where pr.business_date >= v_desde
    ) x
    join public.levels l on l.level = x.nivel
    where l.monthly_limit_usd > 0
      and x.base * 100.0 / l.monthly_limit_usd > v_estreno
  ),

  -- ── Personal: consultas de cédula por encima del límite ─────────────────
  consultas as (
    select e.staff_user_id,
           public.helios_business_date(e.created_at) as dia,
           count(*) as n,
           count(*) filter (where e.result = 'limite') as bloqueadas,
           min(e.merchant_id::text)::uuid as merchant_id,
           coalesce((array_agg(e.created_at order by e.created_at))[v_consultas],
                    min(e.created_at) filter (where e.result = 'limite')) as desde
    from public.eligibility_lookups e
    where e.created_at >= (v_desde::timestamp at time zone 'America/Caracas')
    group by e.staff_user_id, public.helios_business_date(e.created_at)
    having count(*) >= v_consultas
        or count(*) filter (where e.result = 'limite') > 0
  ),

  -- ── Paciente: la foto de su cédula no cuadra (legacy) ───────────────────
  cedula as (
    select f.id, f.profile_id, f.charge_id, f.status, f.reason, f.read_number, f.read_name,
           coalesce(f.reviewed_at, f.created_at) as desde
    from public.patient_id_photos f
    where f.status in ('no_coincide', 'no_es_cedula', 'no_se_pudo_leer', 'no_se_pudo_bajar')
      and f.created_at >= (v_desde::timestamp at time zone 'America/Caracas')
  ),

  -- ── Paciente: verificación Didit en revisión o con cédula distinta ──────
  kyc_alerta as (
    select k.id, k.profile_id, k.charge_id, k.status, k.reason, k.didit_status,
           k.extracted_document, k.extracted_name, k.warnings,
           coalesce(k.resolved_at, k.created_at) as desde
    from public.patient_kyc_verifications k
    where (k.status = 'en_revision' or (k.status = 'rechazado' and k.reason = 'cedula_distinta'))
      and k.created_at >= (v_desde::timestamp at time zone 'America/Caracas')
  ),

  -- ── Paciente: financiamiento sobre el cupo (Ronda) ──────────────────────
  deuda as (
    select
      i.user_id, i.charge_id,
      min(i.created_at)                                             as abierta,
      sum(i.financed_usd)                                           as financiado,
      case when bool_and(i.status = 'paid') then max(i.paid_at) end as saldada
    from public.installments i
    join public.charges c on c.id = i.charge_id
    where c.status = 'confirmed' and not c.is_test and not i.is_test
    group by i.user_id, i.charge_id
  ),
  sobre as (
    select
      d.*,
      coalesce((
        select sum(o.financiado) from deuda o
         where o.user_id = d.user_id and o.charge_id <> d.charge_id
           and o.abierta < d.abierta
           and (o.saldada is null or o.saldada > d.abierta)
      ), 0) as ocupado,
      exists (
        select 1 from public.installments j
         where j.user_id = d.user_id and j.charge_id <> d.charge_id and not j.is_test
           and j.created_at < d.abierta
           and j.due_date < public.helios_business_date(d.abierta)
           and (j.paid_at is null or j.paid_at > d.abierta)
      ) as en_mora,
      coalesce(public.helios_level_at(d.user_id, d.abierta), p.level) as nivel
    from deuda d
    join public.profiles p on p.id = d.user_id
    where public.helios_business_date(d.abierta) >= greatest(v_desde, c_escalera)
  ),
  sobre_con_limite as (
    select s.*,
      coalesce((
        select (a.detail -> 'before' ->> 'monthly_limit_usd')::numeric
          from audit.admin_actions a
         where a.action = 'level.configure'
           and (a.detail ->> 'level')::smallint = s.nivel
           and a.created_at > s.abierta
         order by a.created_at
         limit 1
      ), l.monthly_limit_usd) as limite
    from sobre s
    join public.levels l on l.level = s.nivel
  ),
  sobre_cupo as (
    select x.*,
      array_remove(array[
        case when x.ocupado + x.financiado > x.limite + 0.01 then 'sobre_cupo' end,
        case when x.en_mora then 'en_mora' end
      ], null) as motivos
    from sobre_con_limite x
    where x.ocupado + x.financiado > x.limite + 0.01 or x.en_mora
  ),

  -- ── Todas, con la misma forma ───────────────────────────────────────────
  alerta (alert_key, kind, severity, subject_type, subject_id, user_id, merchant_id, detected_at, detail) as (
    select 'telefono_repetido:' || t.nuevo || ':' || t.valor, 'telefono_repetido',
           case when t.n >= 3 then 'alta' else 'media' end,
           'paciente', t.nuevo, t.nuevo, null::uuid, t.desde,
           jsonb_build_object('phone_e164', t.valor, 'patient_count', t.n, 'patients', t.pacientes)
    from tel t

    union all
    select 'correo_repetido:' || m.nuevo || ':' || m.valor, 'correo_repetido',
           case when m.n >= 3 then 'alta' else 'media' end,
           'paciente', m.nuevo, m.nuevo, null::uuid, m.desde,
           jsonb_build_object('email', m.valor, 'patient_count', m.n, 'patients', m.pacientes)
    from mail m

    union all
    select 'correo_rebotado:' || r.id || ':' || coalesce(r.email, ''), 'correo_rebotado', 'alta',
           'paciente', r.id, r.id, null::uuid, r.email_invalid_at,
           jsonb_build_object('email', r.email, 'email_invalid_at', r.email_invalid_at,
                              'event', r.ultimo ->> 'event', 'event_at', r.ultimo ->> 'at',
                              'message_id', r.ultimo ->> 'message_id',
                              'template_key', r.ultimo ->> 'template_key')
    from rebote r

    union all
    select 'rafaga_de_altas:' || a.merchant_id || ':' || a.dia, 'rafaga_de_altas',
           case when a.n > 2 * v_altas then 'alta' else 'media' end,
           'clinica', a.merchant_id, null::uuid, a.merchant_id, a.desde,
           jsonb_build_object('business_date', a.dia, 'charge_count', a.n, 'threshold', v_altas,
                              'merchant_id', a.merchant_id, 'merchant_name', k.name)
    from altas a join clinica k on k.id = a.merchant_id and not k.is_test

    union all
    select 'rafaga_de_pacientes_nuevos:' || n.merchant_id || ':' || n.dia, 'rafaga_de_pacientes_nuevos',
           case when n.n > 2 * v_nuevos then 'alta' else 'media' end,
           'clinica', n.merchant_id, null::uuid, n.merchant_id, n.desde,
           jsonb_build_object('business_date', n.dia, 'patient_count', n.n, 'threshold', v_nuevos,
                              'merchant_id', n.merchant_id, 'merchant_name', k.name)
    from nuevos n join clinica k on k.id = n.merchant_id and not k.is_test

    union all
    select 'secretaria_concentrada:' || s.staff_id || ':' || s.merchant_id || ':' || s.lunes,
           'secretaria_concentrada', 'media',
           'personal', s.staff_id, null::uuid, s.merchant_id, s.ultimo,
           jsonb_build_object('week_start', s.lunes, 'charge_count', s.n, 'merchant_charge_count', s.total,
                              'share_pct', s.pct, 'threshold', v_staff_pct,
                              'active_staff', s.personal,
                              'staff_name', public.helios_staff_name(s.staff_id),
                              'merchant_id', s.merchant_id, 'merchant_name', k.name)
    from concentrada s join clinica k on k.id = s.merchant_id and not k.is_test
    where s.personal >= 2

    union all
    select 'impago_primera_cuota_clinica:' || f.merchant_id || ':' || v_semana,
           'impago_primera_cuota_clinica', 'alta',
           'clinica', f.merchant_id, null::uuid, f.merchant_id,
           ((f.ultima_impaga + 1)::timestamp at time zone 'America/Caracas'),
           jsonb_build_object('cases', f.casos, 'unpaid', f.impagas,
                              'fpd_pct', round(f.impagas * 100.0 / f.casos, 1),
                              'threshold', v_fpd_pct, 'min_cases', v_fpd_min,
                              'window_days', v_window,
                              'merchant_id', f.merchant_id, 'merchant_name', k.name)
    from fpd f join clinica k on k.id = f.merchant_id and not k.is_test

    union all
    select 'exposicion_clinica:' || e.merchant_id || ':' || v_semana, 'exposicion_clinica',
           case when e.deuda > 2 * v_expo then 'alta' else 'media' end,
           'clinica', e.merchant_id, null::uuid, e.merchant_id, e.ultimo,
           jsonb_build_object('exposure_usd', e.deuda, 'principal_usd', e.principal,
                              'overdue_usd', coalesce(e.vencida, 0), 'patient_count', e.pacientes,
                              'threshold', v_expo,
                              'merchant_id', e.merchant_id, 'merchant_name', k.name)
    from expo e join clinica k on k.id = e.merchant_id and not k.is_test

    union all
    select 'referencia_repetida:' || r.nuevo || ':' || r.ref, 'referencia_repetida',
           case when r.mismo_banco then 'alta' else 'media' end,
           'paciente', r.nuevo, r.nuevo, null::uuid, r.desde,
           jsonb_build_object('reference', r.ref, 'patient_count', r.personas,
                              'same_bank', r.mismo_banco, 'reports', r.pagos)
    from refs r

    union all
    select 'cupo_al_limite_al_estrenar:' || x.user_id || ':' || x.charge_id, 'cupo_al_limite_al_estrenar',
           'media', 'paciente', x.user_id, x.user_id, x.merchant_id, x.confirmed_at,
           jsonb_build_object('charge_id', x.charge_id, 'order_number', x.order_number,
                              'business_date', x.business_date, 'financed_usd', x.base,
                              'limit_usd', x.limite, 'used_pct', x.pct, 'level', x.nivel,
                              'threshold', v_estreno,
                              'merchant_id', x.merchant_id, 'merchant_name', k.name)
    from estreno x left join clinica k on k.id = x.merchant_id

    union all
    select 'consultas_de_cedula_excesivas:' || q.staff_user_id || ':' || q.dia,
           'consultas_de_cedula_excesivas', 'alta',
           'personal', q.staff_user_id, null::uuid, q.merchant_id, q.desde,
           jsonb_build_object('business_date', q.dia, 'lookups', q.n, 'blocked', q.bloqueadas,
                              'threshold', v_consultas, 'merchant_id', q.merchant_id,
                              'staff_name', public.helios_staff_name(q.staff_user_id),
                              'merchant_name', k.name)
    from consultas q left join clinica k on k.id = q.merchant_id
    where not coalesce(k.is_test, false)

    union all
    select 'sobre_cupo:' || s.user_id || ':' || s.charge_id, 'consumo_sobre_cupo', 'alta',
           'paciente', s.user_id, s.user_id, c.merchant_id, s.abierta,
           jsonb_build_object('charge_id', s.charge_id, 'order_number', c.order_number,
                              'business_date', c.business_date, 'merchant_name', m.name,
                              'financed_usd', s.financiado, 'used_usd', s.ocupado,
                              'limit_usd', s.limite, 'level', s.nivel,
                              'reasons', to_jsonb(s.motivos))
    from sobre_cupo s
    join public.charges   c on c.id = s.charge_id
    join public.merchants m on m.id = c.merchant_id

    union all
    select 'cedula_no_coincide:' || f.profile_id || ':' || f.id, 'cedula_no_coincide',
           case when f.status in ('no_coincide', 'no_es_cedula') then 'alta' else 'media' end,
           'paciente', f.profile_id, f.profile_id, c.merchant_id, f.desde,
           jsonb_build_object('photo_id', f.id, 'status', f.status, 'reason', f.reason,
                              'read_number', f.read_number, 'read_name', f.read_name,
                              'document', p.document_number, 'charge_id', f.charge_id,
                              'order_number', c.order_number, 'merchant_name', m.name)
    from cedula f
    join public.profiles       p on p.id = f.profile_id
    left join public.charges   c on c.id = f.charge_id
    left join public.merchants m on m.id = c.merchant_id

    union all
    select 'inicial_atascada:' || c.user_id || ':' || c.id, 'inicial_atascada', 'alta',
           'paciente', c.user_id, c.user_id, c.merchant_id, c.down_payment_due_at,
           jsonb_build_object('charge_id', c.id, 'order_number', c.order_number,
                              'business_date', c.business_date,
                              'down_payment_due_at', c.down_payment_due_at,
                              'hours_late', floor(extract(epoch from now() - c.down_payment_due_at) / 3600),
                              'threshold', v_atascada,
                              'merchant_id', c.merchant_id, 'merchant_name', m.name)
    from public.charges c
    join public.merchants m on m.id = c.merchant_id
    where c.status = 'awaiting_down_payment'
      and not c.is_test
      and c.down_payment_due_at < now() - make_interval(hours => v_atascada::integer)

    union all
    select case when k.status = 'en_revision'
                then 'kyc_en_revision:' || k.profile_id || ':' || k.id
                else 'kyc_cedula_no_coincide:' || k.profile_id || ':' || k.id
           end,
           case when k.status = 'en_revision' then 'kyc_en_revision' else 'kyc_cedula_no_coincide' end,
           case when k.status = 'en_revision' then 'media' else 'alta' end,
           'paciente', k.profile_id, k.profile_id, c.merchant_id, k.desde,
           jsonb_build_object('verification_id', k.id,
                              'status', k.status,
                              'reason', k.reason,
                              'didit_status', k.didit_status,
                              'extracted_document', k.extracted_document,
                              'extracted_name', k.extracted_name,
                              'document', p.document_number,
                              'warnings', coalesce(k.warnings, '[]'::jsonb),
                              'charge_id', k.charge_id,
                              'order_number', c.order_number,
                              'merchant_name', m.name)
    from kyc_alerta k
    join public.profiles       p on p.id = k.profile_id
    left join public.charges   c on c.id = k.charge_id
    left join public.merchants m on m.id = c.merchant_id
  ),
  completa as (
    select
      a.alert_key,
      a.kind,
      a.severity,
      a.subject_type,
      a.subject_id,
      case a.subject_type
        when 'paciente' then pe.nombre
        when 'clinica'  then k.name
        when 'personal' then coalesce(public.helios_staff_name(a.subject_id), 'Personal de la clínica')
                             || coalesce(' (' || km.name || ')', '')
      end                              as subject_name,
      a.detected_at                    as first_seen_at,
      a.detail,
      a.user_id,
      pe.nombre                        as full_name,
      pe.status                        as user_status,
      a.merchant_id,
      a.detected_at,
      rv.alert_key is not null         as reviewed,
      rv.reviewed_at,
      rv.reviewed_by,
      pa.full_name                     as reviewed_by_name,
      rv.note                          as review_note
    from alerta a
    left join persona pe on pe.id = a.user_id
    left join clinica k  on k.id = a.subject_id and a.subject_type = 'clinica'
    left join clinica km on km.id = a.merchant_id and a.subject_type = 'personal'
    left join public.risk_alert_reviews rv on rv.alert_key = a.alert_key
    left join public.platform_admins pa    on pa.user_id = rv.reviewed_by
    where a.user_id is null or not pe.is_test
  ),
  pedida as (
    select * from completa c
    where (p_kinds is null or c.kind = any(p_kinds))
      and (p_subject_id is null
           or c.subject_id = p_subject_id
           or c.user_id = p_subject_id
           or c.merchant_id = p_subject_id)
  )
  select jsonb_build_object(
    'business_date', v_today,
    'window_days',   v_window,
    'thresholds', jsonb_build_object(
      'alert_charges_per_merchant_day', v_altas,
      'alert_new_patients_per_merchant_day', v_nuevos,
      'alert_staff_share_pct', v_staff_pct,
      'alert_staff_share_min_charges', v_staff_min,
      'alert_fpd_merchant_pct', v_fpd_pct,
      'alert_fpd_min_cases', v_fpd_min,
      'alert_merchant_exposure_usd', v_expo,
      'alert_first_charge_limit_pct', v_estreno,
      'eligibility_lookups_per_staff_day', v_consultas,
      'alert_down_payment_stuck_hours', v_atascada
    ),
    -- Los tipos siempre, con o sin alertas y sin el filtro de `p_kinds`: son
    -- los contadores de las pestañas (con `p_subject_id`, los de esa ficha).
    'counts', (
      select jsonb_object_agg(x.kind, jsonb_build_object(
        'total',           x.total,
        'unreviewed',      x.unreviewed,
        'unreviewed_high', x.unreviewed_high
      ))
      from (
        select
          k.kind,
          count(c.alert_key)                                                       as total,
          count(c.alert_key) filter (where not c.reviewed)                         as unreviewed,
          count(c.alert_key) filter (where not c.reviewed and c.severity = 'alta') as unreviewed_high
        from unnest(v_kinds) as k(kind)
        left join completa c
          on c.kind = k.kind
         and (p_subject_id is null or c.subject_id = p_subject_id
              or c.user_id = p_subject_id or c.merchant_id = p_subject_id)
        group by k.kind
      ) x
    ),
    'total',     (select count(*) from pedida),
    'truncated', (select count(*) from pedida) > v_limit,
    -- Sin revisar primero, las graves antes, y la más reciente arriba.
    'rows', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.reviewed, s.severity = 'media', s.first_seen_at desc nulls last, s.alert_key)
      from (
        select * from pedida
        order by reviewed, severity = 'media', first_seen_at desc nulls last, alert_key
        limit v_limit
      ) s
    ), '[]'::jsonb)
  )
  into v_out;

  return v_out;
end;
$$;

revoke all on function public.admin_risk_alerts(integer, text[], uuid) from public, anon;
grant execute on function public.admin_risk_alerts(integer, text[], uuid) to authenticated;

create or replace function public.helios_demo_purge(p_phone text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, ledger, pg_temp
as $$
declare
  v_perfiles uuid[];
  v_ordenes  uuid[];
  v_cuotas   uuid[];
  v_claves   text[];
  v_n_ord    integer;
begin
  select coalesce(array_agg(p.id), '{}')
    into v_perfiles
  from public.profiles p
  where p.is_demo
    and (p_phone is null or p.phone_e164 = p_phone)
    -- Nada en el libro.
    and not exists (select 1 from ledger.accounts a where a.owner_id = p.id)
    and not exists (select 1 from public.charges c
                    join ledger.transactions t on t.reference_id = c.id
                    where c.user_id = p.id)
    -- Nada de dinero de verdad.
    and not exists (select 1 from public.installments i where i.user_id = p.id and i.status = 'paid')
    and not exists (select 1 from public.payment_reports r where r.user_id = p.id)
    and not exists (select 1 from public.settlements s
                    join public.charges c on c.id = s.charge_id
                    where c.user_id = p.id);

  if cardinality(v_perfiles) = 0 then
    return jsonb_build_object('borrados', 0, 'ordenes_borradas', 0);
  end if;

  select coalesce(array_agg(c.id), '{}') into v_ordenes
  from public.charges c where c.user_id = any(v_perfiles);

  select coalesce(array_agg(i.id), '{}') into v_cuotas
  from public.installments i
  where i.charge_id = any(v_ordenes) or i.user_id = any(v_perfiles);

  select coalesce(array_agg(p.document_key), '{}') into v_claves
  from public.profiles p
  where p.id = any(v_perfiles) and p.document_key is not null
    -- Una cédula que también es de alguien que se queda conserva sus consultas.
    and not exists (select 1 from public.profiles q
                    where q.document_key = p.document_key and not (q.id = any(v_perfiles)));

  -- El bot del médico que recordaba una de esas órdenes vuelve al menú.
  update public.whatsapp_sessions s
     set state = 'menu', data = '{}'::jsonb, updated_at = now()
   where exists (select 1 from unnest(v_ordenes) o where s.data::text like '%' || o::text || '%')
      or exists (select 1 from unnest(v_perfiles) p where s.data::text like '%' || p::text || '%');

  -- Fotos legacy y verificaciones KYC de Didit: sus rutas quedan en cola para borrarlas de Storage.
  insert into public.patient_id_photo_removals (storage_path)
  select f.storage_path from public.patient_id_photos f where f.profile_id = any(v_perfiles)
  on conflict (storage_path) do nothing;
  delete from public.patient_id_photos where profile_id = any(v_perfiles);

  insert into public.patient_id_photo_removals (storage_path)
  select ruta
  from (
    select k.front_image_path as ruta
    from public.patient_kyc_verifications k
    where k.profile_id = any(v_perfiles) and k.front_image_path is not null
    union all
    select k.selfie_image_path as ruta
    from public.patient_kyc_verifications k
    where k.profile_id = any(v_perfiles) and k.selfie_image_path is not null
  ) imgs
  on conflict (storage_path) do nothing;
  delete from public.patient_kyc_verifications
   where profile_id = any(v_perfiles) or charge_id = any(v_ordenes);

  -- De las hojas a la raíz.
  delete from public.payment_quotes where user_id = any(v_perfiles);   -- sus líneas y cargos, en cascada
  delete from public.late_fees where user_id = any(v_perfiles) or installment_id = any(v_cuotas);
  delete from public.staff_commissions where charge_id = any(v_ordenes);
  delete from public.installments where id = any(v_cuotas);
  delete from public.outbound_messages where charge_id = any(v_ordenes) or profile_id = any(v_perfiles);
  delete from public.charges where id = any(v_ordenes);                -- sus líneas, en cascada
  get diagnostics v_n_ord = row_count;

  delete from public.notifications where user_id = any(v_perfiles);
  delete from public.user_credit_blocks where user_id = any(v_perfiles);
  delete from public.user_blocks where user_id = any(v_perfiles);
  delete from public.level_changes where user_id = any(v_perfiles);
  delete from public.profile_change_requests where profile_id = any(v_perfiles);
  update public.whatsapp_contacts set profile_id = null where profile_id = any(v_perfiles);
  update public.whatsapp_contacts set patient_profile_id = null where patient_profile_id = any(v_perfiles);
  update public.demo_resets set user_id = null where user_id = any(v_perfiles);
  delete from public.eligibility_lookups where document_key = any(v_claves);

  delete from public.profiles where id = any(v_perfiles);              -- collection_contacts, en cascada

  return jsonb_build_object('borrados', cardinality(v_perfiles), 'ordenes_borradas', v_n_ord);
end;
$$;

revoke all on function public.helios_demo_purge(text) from public, anon, authenticated;
grant execute on function public.helios_demo_purge(text) to service_role;
