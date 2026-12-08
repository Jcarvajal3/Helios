// ═══════════════════════════════════════════════════════════════════════════
// Helios — didit-webhook: recibe el veredicto de Didit y lo registra en la base
//
// Este endpoint es público —Didit lo llama al terminar o actualizar una
// verificación— así que la firma V2 (`x-signature-v2` + `x-timestamp`) es lo
// único que separa un resultado legítimo de una petición forjada. Nada del
// cuerpo se interpreta antes de verificar la firma.
//
// Flujo:
//   1. Valida firma V2 con `verificarFirmaDidit` (ventana de 300 s).
//   2. Traduce el veredicto con `diditDecisionArgs` (sin IP ni dispositivo).
//   3. Llama `helios_kyc_record_decision`; si devuelve «Sesión de Didit
//      desconocida» responde 200 para evitar reintentos inútiles, si hay otro
//      error responde 500 para que Didit reintente.
//   4. Si el veredicto quedó resuelto y trae URLs temporales, descarga y guarda
//      frente de cédula y selfie en el bucket privado `patient-ids` (con tope
//      de 10 s; nunca tumba la respuesta HTTP).
//   5. Despacha de inmediato los mensajes encolados al paciente vía
//      `helios_dispatch_whatsapp_batch`.
//
// Secretos (supabase secrets set … --project-ref ahyfbnfsbyzdoyjzjvfb):
//   DIDIT_WEBHOOK_SECRET       secreto compartido del webhook en Didit
//   SUPABASE_URL               URL del proyecto Supabase
//   SUPABASE_SERVICE_ROLE_KEY  clave service_role del proyecto
//
// Despliegue (sin Docker):
//   supabase functions deploy didit-webhook --no-verify-jwt --use-api \
//     --project-ref ahyfbnfsbyzdoyjzjvfb
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'npm:@supabase/supabase-js@2'

import { diditDecisionArgs, guardarImagenesDidit, verificarFirmaDidit } from '../_shared/didit.ts'

const IMAGENES_TIMEOUT_MS = 10_000

async function guardarConLimite(tarea: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      tarea().catch((err) => console.warn('didit-webhook: imágenes', err)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, IMAGENES_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Método no permitido', { status: 405 })

  const secret = (Deno.env.get('DIDIT_WEBHOOK_SECRET') ?? '').trim()
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') ?? '').trim()
  const serviceKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim()

  if (!secret || !supabaseUrl || !serviceKey) {
    console.error('didit-webhook: faltan variables de entorno')
    return new Response('No configurado', { status: 500 })
  }

  const raw = await req.text()
  const signature = req.headers.get('x-signature-v2') ?? ''
  const timestamp = req.headers.get('x-timestamp') ?? ''

  const verif = await verificarFirmaDidit({ raw, signature, timestamp, secret })
  if (!verif.ok) {
    console.warn('didit-webhook:', verif.motivo)
    return new Response(verif.motivo, { status: verif.status })
  }

  const payload = verif.payload
  const sessionId = String(payload.session_id ?? '').trim()
  if (!sessionId) return new Response('Falta session_id', { status: 400 })

  const { rpcArgs, frontImageUrl, portraitImageUrl } = diditDecisionArgs(payload, {
    sessionId,
    signals: { source: 'webhook' },
  })

  const db = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const rpc = async <T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await db.rpc(fn, args)
    if (error) throw new Error(`${fn}: ${error.message}`)
    return data as T
  }

  const { data, error } = await db.rpc('helios_kyc_record_decision', rpcArgs)
  if (error) {
    const sesionDesconocida = error.message?.includes('Sesión de Didit desconocida')
    console.error('didit-webhook: registro fallido', error.message)
    return new Response(error.message, { status: sesionDesconocida ? 200 : 500 })
  }

  const rec = (data ?? {}) as {
    verification_id?: unknown
    profile_id?: unknown
    pending?: unknown
    ignored?: unknown
  }

  if (
    typeof rec.verification_id === 'string' &&
    typeof rec.profile_id === 'string' &&
    (frontImageUrl || portraitImageUrl) &&
    rec.pending !== true &&
    !rec.ignored
  ) {
    await guardarConLimite(() =>
      guardarImagenesDidit({
        db,
        rpc,
        profileId: rec.profile_id as string,
        verificationId: rec.verification_id as string,
        frontImageUrl,
        portraitImageUrl,
      }),
    )
  }

  try {
    const { data: dispatch, error: dispatchErr } = await db.rpc('helios_dispatch_whatsapp_batch', {
      p_limit: 10,
    })
    if (dispatchErr) {
      console.error('didit-webhook: despacho whatsapp', dispatchErr.message)
    } else if ((dispatch as { errores?: unknown[] } | null)?.errores?.length) {
      console.warn(
        'didit-webhook: despacho con fallos pasajeros',
        JSON.stringify((dispatch as { errores: unknown[] }).errores),
      )
    }
  } catch (err) {
    console.error('didit-webhook: despacho whatsapp', err)
  }

  return new Response(JSON.stringify(data ?? { ok: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
})
