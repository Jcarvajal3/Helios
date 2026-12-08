// ═══════════════════════════════════════════════════════════════════════════
// Helios — didit-sync: consulta el veredicto de Didit al volver del flujo web
//
// La página pública `/verificacion` llama aquí al regresar de Didit para no
// depender solo del webhook: toma turno en la base con `helios_kyc_claim_sync`
// (throttle de 10 s por sesión), consulta `GET /v3/session/{id}/decision/` si
// corresponde, registra el veredicto con `helios_kyc_record_decision`, guarda
// las imágenes y despacha al instante los mensajes encolados al paciente.
//
// Es pública (sin JWT: los pacientes de Helios no tienen cuenta); la base
// limita las consultas a Didit por `session_id` y devuelve siempre el enlace
// de WhatsApp de Helios.
//
// Secretos (supabase secrets set … --project-ref ahyfbnfsbyzdoyjzjvfb):
//   DIDIT_API_KEY              clave de la API de Didit
//   SUPABASE_URL               URL del proyecto Supabase
//   SUPABASE_SERVICE_ROLE_KEY  clave service_role del proyecto
//
// Despliegue (sin Docker):
//   supabase functions deploy didit-sync --no-verify-jwt --use-api \
//     --project-ref ahyfbnfsbyzdoyjzjvfb
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'npm:@supabase/supabase-js@2'

import {
  consultarDecisionDidit,
  diditDecisionArgs,
  enlaceWhatsApp,
  guardarImagenesDidit,
} from '../_shared/didit.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const IMAGENES_TIMEOUT_MS = 10_000

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

async function guardarConLimite(tarea: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      tarea().catch((err) => console.warn('didit-sync: imágenes', err)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, IMAGENES_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

type ClaimSync = {
  whatsapp_number?: string | null
  should_sync?: boolean
  status?: string | null
  verification_id?: string | null
  profile_id?: string | null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)

  const apiKey = (Deno.env.get('DIDIT_API_KEY') ?? '').trim()
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') ?? '').trim()
  const serviceKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim()

  if (!supabaseUrl || !serviceKey) {
    console.error('didit-sync: faltan variables de entorno de Supabase')
    return json({ ok: false, error: 'not_configured' }, 500)
  }

  let body: Record<string, unknown> = {}
  try {
    const parsed = await req.json()
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>
    }
  } catch {
    // Cuerpo vacío o inválido: se consulta sin session_id solo para devolver whatsapp_url.
  }

  const rawSid =
    typeof body.session_id === 'string'
      ? body.session_id
      : typeof body.verificationSessionId === 'string'
        ? body.verificationSessionId
        : ''
  const trimmedSid = rawSid.trim()
  const sidValido = trimmedSid.length > 0 && trimmedSid.length <= 120 && !/\s/.test(trimmedSid)

  const db = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const rpc = async <T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await db.rpc(fn, args)
    if (error) throw new Error(`${fn}: ${error.message}`)
    return data as T
  }

  if (!sidValido) {
    const { data: claimData, error: claimErr } = await db.rpc('helios_kyc_claim_sync', {
      p_session_id: '',
    })
    if (claimErr) {
      console.error('didit-sync: claim sin sesión', claimErr.message)
      return json({ ok: false, error: 'lookup_failed' }, 500)
    }
    const claim = (claimData ?? {}) as ClaimSync
    return json({
      ok: true,
      synced: false,
      status: null,
      whatsapp_url: enlaceWhatsApp(claim.whatsapp_number),
    })
  }

  const { data: claimData, error: claimErr } = await db.rpc('helios_kyc_claim_sync', {
    p_session_id: trimmedSid,
  })
  if (claimErr) {
    console.error('didit-sync: claim', claimErr.message)
    return json({ ok: false, error: 'lookup_failed' }, 500)
  }

  const claim = (claimData ?? {}) as ClaimSync
  let synced = false
  let status: string | null = typeof claim.status === 'string' ? claim.status : null

  if (claim.should_sync === true && apiKey) {
    try {
      const decision = await consultarDecisionDidit({ apiKey, sessionId: trimmedSid })
      const { rpcArgs, frontImageUrl, portraitImageUrl } = diditDecisionArgs(decision, {
        sessionId: trimmedSid,
        signals: { source: 'api_sync' },
      })

      if (rpcArgs.p_status) {
        const { data: recData, error: recErr } = await db.rpc('helios_kyc_record_decision', rpcArgs)
        if (recErr) {
          console.error('didit-sync: helios_kyc_record_decision', recErr.message)
        } else {
          synced = true
          const rec = (recData ?? {}) as {
            status?: unknown
            verification_id?: unknown
            profile_id?: unknown
            pending?: unknown
            ignored?: unknown
          }
          if (typeof rec.status === 'string') {
            status = rec.status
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
              console.error('didit-sync: despacho whatsapp', dispatchErr.message)
            } else if ((dispatch as { errores?: unknown[] } | null)?.errores?.length) {
              console.warn(
                'didit-sync: despacho con fallos pasajeros',
                JSON.stringify((dispatch as { errores: unknown[] }).errores),
              )
            }
          } catch (err) {
            console.error('didit-sync: despacho whatsapp', err)
          }
        }
      }
    } catch (err) {
      console.warn('didit-sync: error consultando Didit', err instanceof Error ? err.message : String(err))
    }
  }

  return json({
    ok: true,
    synced,
    status,
    whatsapp_url: enlaceWhatsApp(claim.whatsapp_number),
  })
})
