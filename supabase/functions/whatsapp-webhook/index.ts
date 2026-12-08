// ═══════════════════════════════════════════════════════════════════════════
// Helios — El webhook de WhatsApp (docs/00 §15.3, docs/01 §5.2)
//
// 360dialog manda aquí cada mensaje que llega al número de Helios y cada
// estado de entrega de lo que Helios mandó. Es la única pieza con runtime
// propio: todo lo demás vive en la base, y aquí solo se enruta.
//
//   1. Estados de entrega            → helios_whatsapp_status
//   2. El botón de la pregunta       → helios_patient_decision (sin foto de
//                                      su cédula, el «Sí» la pide). Un «Sí»
//                                      con la orden ya esperando la inicial:
//                                      se le recuerda (recordarLaInicial)
//   2b. Una foto o un PDF de quien tocó «Sí» sin foto de su cédula
//                                    → helios_patient_id_photo: la guarda y
//                                      acepta la orden (docs/00 §15.11); antes
//                                      que el personal, por los números de
//                                      prueba. Con inicial (docs/07) la orden
//                                      queda esperándola y la base le pide el
//                                      pago; desde ahí la orden ya no espera
//                                      cédula, así que la captura de ese pago
//                                      sigue al paso 6 (el lector)
//   3. Un código del directorio (DIR-XXXX, docs/04)
//                                    → el contacto del médico (directorio.ts);
//                                      con «-B» detrás, la variante B de la
//                                      prueba A/B (docs/06): se le pide día y
//                                      hora y el bot se calla en ese chat;
//                                      antes que el personal, para que un
//                                      médico pueda probar su propia tarjeta
//   4. Un número del personal        → el bot del médico (bot.ts)
//   5. «Sí» / «No» escrito por un paciente con UNA orden esperando
//                                    → helios_patient_decision
//   0. Un eco de la app WhatsApp Business (smb_message_echoes: alguien del
//      equipo escribió a mano) → helios_whatsapp_human_wrote: el bot se
//      calla 8 h en ese chat (2026-11-20). El Inbox del superadmin hace lo
//      mismo al enviar (admin_whatsapp_inbox_log)
//   6. Todo lo demás                → el bot del paciente (paciente.ts); si
//                                      se calla, lo atiende una persona desde la
//                                      app WhatsApp Business (coexistencia).
//                                      Una captura de pago la lee además
//                                      `lector-comprobantes` (docs/03)
//
// La URL lleva un secreto propio (?token=…, WHATSAPP_WEBHOOK_TOKEN). Sin él,
// 401. Cada mensaje se guarda primero (helios_whatsapp_inbound) y su wamid es
// único: un reintento de 360dialog no repite nada. Si la base falla, 500 para
// que 360dialog reintente.
//
// Despliegue (sin Docker):
//   supabase functions deploy whatsapp-webhook --no-verify-jwt --use-api \
//     --project-ref ahyfbnfsbyzdoyjzjvfb
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'npm:@supabase/supabase-js@2'

import { crearSesionDidit } from '../_shared/didit.ts'
import { atenderAlPersonal } from './bot.ts'
import type { Personal } from './bot.ts'
import type { AlmacenComprobantes } from './compras/adjuntos.ts'
import { BUCKET_COMPROBANTES } from './compras/adjuntos.ts'
import { atenderAlInteresado } from './directorio.ts'
import {
  codigoDelDirectorio,
  decisionDelBoton,
  decisionDelTexto,
  extraerEventos,
  horaDelEstado,
  igualSeguro,
  reintentoKycDelBoton,
  varianteDelDirectorio,
} from './logica.ts'
import type { EventoDeMensaje } from './logica.ts'
import { atenderAlPaciente, esUnSiRepetido, recordarLaInicial } from './paciente.ts'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined

const TOKEN = Deno.env.get('WHATSAPP_WEBHOOK_TOKEN') ?? ''

const db = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)

/** Una RPC; lanza si la base falla (el webhook responde 500 y 360dialog reintenta). */
async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args)
  if (error) {
    // El código viaja con el error: el bot solo le enseña al médico los
    // errores de negocio (`ERRORES_DE_NEGOCIO` en bot.ts), no los internos.
    throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code })
  }
  return data as T
}

/** Los comprobantes de las compras van al bucket privado `payment-receipts` (compras/<solicitud>/<media>.<ext>). */
const almacenDeComprobantes: AlmacenComprobantes = {
  async subir(ruta, bytes, mime) {
    const { error } = await db.storage.from(BUCKET_COMPROBANTES).upload(ruta, bytes, { contentType: mime, upsert: true })
    if (error) throw new Error(`No se pudo guardar el comprobante: ${error.message}`)
  },
}

/** Un error listo para el log: sin claves en la URL (`api_key=…`) ni tokens. */
function paraElLog(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err)
  return m.replace(/(api_key|token|apikey)=[^&\s"']+/gi, '$1=***')
}

/**
 * Si la base pide crear una sesión de Didit (`needs_provider_session: true`),
 * la crea y la adjunta con `helios_kyc_attach_session` (que encola el botón CTA
 * URL al paciente). Si falta configuración o Didit falla, anota el fallo en
 * la base para ofrecerle al paciente el botón de reintento.
 */
async function asegurarSesionDidit(res: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (res?.needs_provider_session !== true || typeof res?.verification_id !== 'string') {
    return res
  }

  const apiKey = (Deno.env.get('DIDIT_API_KEY') ?? '').trim()
  const workflowId = (Deno.env.get('DIDIT_WORKFLOW_ID') ?? '').trim()
  const callbackUrl = (Deno.env.get('DIDIT_CALLBACK_URL') ?? '').trim() || 'https://conhelios.com/verificacion'

  if (!apiKey || !workflowId) {
    await rpc('helios_kyc_session_failed', {
      p_verification_id: res.verification_id,
      p_error: 'Falta configurar Didit en el servidor',
    })
    return { ...res, kyc_error: 'not_configured' }
  }

  try {
    const sesion = await crearSesionDidit({
      apiKey,
      workflowId,
      verificationId: res.verification_id,
      callbackUrl,
    })
    await rpc('helios_kyc_attach_session', {
      p_verification_id: res.verification_id,
      p_session_id: sesion.sessionId,
      p_session_url: sesion.sessionUrl,
      p_kind: typeof res.kyc_kind === 'string' ? res.kyc_kind : 'pide_kyc',
    })
    return { ...res, session_id: sesion.sessionId }
  } catch (err) {
    const detalle = paraElLog(err)
    console.error('whatsapp-webhook didit', detalle)
    await rpc('helios_kyc_session_failed', {
      p_verification_id: res.verification_id,
      p_error: detalle,
    })
    return { ...res, kyc_error: detalle }
  }
}

type Recibido = {
  ok: boolean
  duplicate?: boolean
  staff?: Personal | null
  pending_charge_id?: string | null
}

async function mensaje(m: EventoDeMensaje): Promise<void> {
  const r = await rpc<Recibido>('helios_whatsapp_inbound', {
    p_message_id: m.id,
    p_from: m.from,
    p_type: m.type,
    p_payload: m.raw,
  })
  if (!r.ok || r.duplicate) return

  const listo = (route: 'paciente' | 'personal' | 'nadie', result: unknown = null) =>
    rpc('helios_whatsapp_inbound_done', { p_message_id: m.id, p_route: route, p_result: result })

  // 2. El botón de la pregunta lleva el id de la orden.
  const boton = decisionDelBoton(m.boton)
  if (boton) {
    const res = await asegurarSesionDidit(
      await rpc<Record<string, unknown>>('helios_patient_decision', {
        p_charge_id: boton.chargeId,
        p_decision: boton.decision,
        p_from_phone: m.from,
        p_wa_message_id: m.id,
      }),
    )
    // «Sí» otra vez con la orden ya esperando la inicial (docs/07): la base no
    // le contesta nada; se le recuerda la inicial y cómo pagarla.
    const recordatorio = esUnSiRepetido(boton.decision, res) ? await recordarLaInicial({ rpc, mensaje: m }) : null
    await listo('paciente', recordatorio ? { ...res, recordatorio } : res)
    return
  }

  const reintento = reintentoKycDelBoton(m.boton)
  if (reintento) {
    const res = await asegurarSesionDidit(
      await rpc<Record<string, unknown>>('helios_patient_kyc_retry', {
        p_charge_id: reintento.chargeId,
        p_from_phone: m.from,
        p_wa_message_id: m.id,
      }),
    )
    await listo('paciente', res)
    return
  }

  // 2b. Si esperaba verificación Didit, la base recuerda usar el botón seguro
  // (`skip_lector: true`) y genera el enlace si hace falta. Para órdenes
  // legacy con foto manual de cédula, el lector la baja al bucket y la revisa.
  if (m.adjunto) {
    const raw = await rpc<{
      handled?: boolean
      duplicate?: boolean
      skip_lector?: boolean
      needs_provider_session?: boolean
      verification_id?: string
      kyc_kind?: string
    }>('helios_patient_id_photo', {
      p_from_phone: m.from,
      p_wa_message_id: m.id,
      p_media_id: m.adjunto.id,
      p_mime: m.adjunto.mime,
    })
    if (raw.handled) {
      if (!raw.duplicate && !raw.skip_lector) despertarAlLector()
      const res = raw.needs_provider_session ? await asegurarSesionDidit(raw) : raw
      await listo('paciente', res)
      return
    }
  }

  // 3. Un código del directorio: el contacto del médico de esa tarjeta.
  // También al pie de una foto: quien llega del directorio a veces adjunta
  // algo con el mensaje de la tarjeta, y no es un comprobante (2026-11-30).
  const conCodigo = m.texto ?? m.pie ?? null
  const codigo = codigoDelDirectorio(conCodigo)
  if (codigo) {
    const res = await atenderAlInteresado({ rpc, mensaje: m, codigo, variante: varianteDelDirectorio(conCodigo) })
    await listo('paciente', res)
    return
  }

  // 4. El personal: el bot (que no interrumpe a una persona del equipo).
  if (r.staff) {
    const humano = await rpc<boolean>('bot_humano_atiende', { p_phone: m.from })
    const res = await atenderAlPersonal({ rpc, personal: r.staff, mensaje: m, humano: humano === true, almacen: almacenDeComprobantes })
    await listo('personal', res)
    return
  }

  // 5. Un «sí» o un «no» escrito, si hay UNA orden esperando a ese teléfono.
  const escrito = decisionDelTexto(m.texto)
  if (escrito && r.pending_charge_id) {
    const res = await asegurarSesionDidit(
      await rpc<Record<string, unknown>>('helios_patient_decision', {
        p_charge_id: r.pending_charge_id,
        p_decision: escrito,
        p_from_phone: m.from,
        p_wa_message_id: m.id,
      }),
    )
    await listo('paciente', res)
    return
  }

  // 6. El bot del paciente; si se calla, lo atiende una persona desde la app.
  const res = await atenderAlPaciente({ rpc, mensaje: m, despertarAlLector })
  await listo(res ? 'paciente' : 'nadie', res)
}

/**
 * Una captura o una foto de cédula quedó encolada (docs/03): la base despierta a
 * `lector-comprobantes`. Sin esperar: 360dialog quiere su 200 ya, y si falla,
 * el cron de cada minuto lo vuelve a intentar.
 */
function despertarAlLector(): void {
  const p = rpc('helios_lector_despertar', {}).catch((err) => console.warn('whatsapp-webhook lector', err))
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p)
}

Deno.serve(async (req) => {
  const url = new URL(req.url)
  if (TOKEN === '' || !igualSeguro(url.searchParams.get('token') ?? '', TOKEN)) {
    return new Response('No autorizado', { status: 401 })
  }
  if (req.method !== 'POST') {
    return new Response('ok')
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return new Response('JSON inválido', { status: 400 })
  }

  try {
    for (const e of extraerEventos(body)) {
      if (e.kind === 'status') {
        await rpc('helios_whatsapp_status', {
          p_wa_message_id: e.id,
          p_status: e.status,
          p_error: e.error,
          p_at: horaDelEstado(e.timestamp),
        })
      } else if (e.kind === 'echo') {
        // Alguien del equipo escribió a mano desde la app: el bot se calla.
        await rpc('helios_whatsapp_human_wrote', { p_phone: e.to, p_wa_message_id: e.id })
      } else {
        await mensaje(e)
      }
    }
  } catch (err) {
    console.error('whatsapp-webhook', paraElLog(err))
    return new Response('Error', { status: 500 })
  }

  // Lo que se encoló (las respuestas del bot, la bienvenida o la inicial tras un «Sí»)
  // sale ya, sin esperar al cron de 10 s. Si falla, el cron lo manda.
  try {
    const r = await rpc<{ errores?: unknown[] }>('helios_dispatch_whatsapp_batch', { p_limit: 10 })
    // Los fallos pasajeros (se reintentan solos): la causa queda en el log.
    if (r?.errores?.length) console.warn('whatsapp-webhook despacho, fallos pasajeros', JSON.stringify(r.errores))
  } catch (err) {
    console.error('whatsapp-webhook despacho', err)
  }

  return new Response('ok')
})
