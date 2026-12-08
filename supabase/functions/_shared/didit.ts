// ═══════════════════════════════════════════════════════════════════════════
// Helios — Utilidades compartidas de Didit (verificación de identidad)
//
// Módulo sin dependencias de Deno ni de Supabase en tiempo de carga: lo usan
// las Edge Functions (`didit-webhook`, `didit-sync`, `whatsapp-webhook`) y lo
// prueba `didit.test.ts` con `npx tsx`.
//
// Por política de Helios, aquí NO se leen ni se reenvían `ip_analyses`,
// `aml_screenings`, direcciones IP ni huellas de dispositivo.
// ═══════════════════════════════════════════════════════════════════════════

export type Json = Record<string, unknown>

export type StorageBucket = {
  upload(
    path: string,
    fileBody: Uint8Array,
    options?: { contentType?: string; upsert?: boolean },
  ): Promise<{ error: { message: string } | null }>
  remove(paths: string[]): Promise<{ error: { message: string } | null }>
}

export type StorageClient = {
  storage: {
    from(bucket: string): StorageBucket
  }
}

export type RpcFn = <T = unknown>(fn: string, args: Record<string, unknown>) => Promise<T>

/** Ventana de reenvío admitida en la firma V2, en segundos. */
export const MAX_SKEW_SECONDS = 300

const DIDIT_SESSION_URL = 'https://verification.didit.me/v3/session/'
const DIDIT_DECISION_URL = (sessionId: string) =>
  `https://verification.didit.me/v3/session/${encodeURIComponent(sessionId)}/decision/`

const BUCKET_IMAGENES = 'patient-ids'
const MAX_BYTES_IMAGEN = 10 * 1024 * 1024

/**
 * Serialización determinista para validar la firma V2 de Didit:
 * arreglos en orden, objetos con claves ordenadas recursivamente y números
 * enteros exactos como enteros (`100.0 -> 100`).
 */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)

  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = canonicalize(obj[key])
    }
    return sorted
  }

  if (typeof value === 'number' && Number.isInteger(value)) return value

  return value
}

/** Comparación en tiempo constante, para firmas y secretos. */
export function igualSeguro(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let diff = ea.length ^ eb.length
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) {
    diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0)
  }
  return diff === 0
}

/** Firma HMAC-SHA256 en hexadecimal minúsculas. */
export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** Verifica la firma V2 (`x-signature-v2` + `x-timestamp`) de un webhook de Didit. */
export async function verificarFirmaDidit({
  raw,
  signature,
  timestamp,
  secret,
  ahoraSeg,
}: {
  raw: string
  signature: string | null | undefined
  timestamp: string | null | undefined
  secret: string
  ahoraSeg?: number
}): Promise<{ ok: true; payload: Json } | { ok: false; status: 400 | 401; motivo: string }> {
  const sig = (signature ?? '').trim()
  const ts = (timestamp ?? '').trim()

  if (!sig || !ts || !secret) {
    return { ok: false, status: 401, motivo: 'falta_firma' }
  }

  const sent = Number(ts)
  const ahora = ahoraSeg ?? Date.now() / 1000
  if (!Number.isFinite(sent) || Math.abs(ahora - sent) > MAX_SKEW_SECONDS) {
    return { ok: false, status: 401, motivo: 'fuera_de_ventana' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, status: 400, motivo: 'json_invalido' }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, status: 400, motivo: 'json_invalido' }
  }

  const expected = await hmacHex(secret, JSON.stringify(canonicalize(parsed)))
  if (!igualSeguro(expected, sig)) {
    return { ok: false, status: 401, motivo: 'firma_invalida' }
  }

  return { ok: true, payload: parsed as Json }
}

/** Primer elemento de una lista del veredicto, si la hay. */
function first(decision: Json | undefined, key: string): Record<string, unknown> | undefined {
  const list = decision?.[key]
  if (!Array.isArray(list) || list.length === 0) return undefined
  const item = list[0]
  return item && typeof item === 'object' ? (item as Record<string, unknown>) : undefined
}

function valorTexto(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim()
    return t === '' ? null : t
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

function numeroFinito(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** Solo fechas calendario válidas en formato ISO `YYYY-MM-DD`; cualquier otra cosa devuelve null. */
function fechaIsoONula(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (!m) return null
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  if (
    d.getUTCFullYear() !== Number(m[1]) ||
    d.getUTCMonth() !== Number(m[2]) - 1 ||
    d.getUTCDate() !== Number(m[3])
  ) {
    return null
  }
  return `${m[1]}-${m[2]}-${m[3]}`
}

function urlHttp(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return /^https?:\/\//i.test(t) ? t : null
}

/**
 * Recoge avisos únicamente de documento, rostro y prueba de vida.
 * Nunca lee `ip_analyses` ni `aml_screenings`.
 */
function collectWarnings(decision: Json): string[] {
  const warnings: string[] = []

  for (const key of ['id_verifications', 'face_matches', 'liveness_checks']) {
    const list = decision[key]
    if (!Array.isArray(list)) continue

    for (const rawItem of list) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const itemWarnings = Array.isArray(item.warnings) ? item.warnings : []
      for (const rawWarning of itemWarnings) {
        if (!rawWarning || typeof rawWarning !== 'object') continue
        const w = rawWarning as Record<string, unknown>
        const text = w.short_description ?? w.description ?? w.risk ?? w.log_type
        if (text) warnings.push(String(text))
      }
    }
  }

  return warnings
}

export type DiditDecisionRpcArgs = {
  p_session_id: string
  p_status: string
  p_document: string | null
  p_first_name: string | null
  p_last_name: string | null
  p_full_name: string | null
  p_birth_date: string | null
  p_face_match_score: number | null
  p_liveness_score: number | null
  p_liveness_method: string | null
  p_document_type: string | null
  p_issuing_state: string | null
  p_warnings: string[]
  p_signals: Json
}

/**
 * Traduce la respuesta de Didit (tanto el formato webhook con `.decision`
 * como la consulta directa a `/v3/session/{id}/decision/`) a los argumentos
 * exactos de `public.helios_kyc_record_decision` y las URLs de imágenes.
 */
export function diditDecisionArgs(
  payload: Json,
  opts: { sessionId?: string; signals?: Json } = {},
): {
  rpcArgs: DiditDecisionRpcArgs
  frontImageUrl: string | null
  portraitImageUrl: string | null
} {
  const decision = ((payload.decision ?? payload) ?? {}) as Json

  const status = String(payload.status ?? decision.status ?? '')
  const sessionId = String(opts.sessionId ?? payload.session_id ?? decision.session_id ?? '')

  const id = first(decision, 'id_verifications')
  const face = first(decision, 'face_matches')
  const liveness = first(decision, 'liveness_checks')

  const warnings = collectWarnings(decision)

  const extraSignals: Json = { ...(opts.signals ?? {}) }
  delete extraSignals.ip
  delete extraSignals.ip_address
  delete extraSignals.device

  const rpcArgs: DiditDecisionRpcArgs = {
    p_session_id: sessionId,
    p_status: status,
    p_document: valorTexto(id?.document_number) ?? valorTexto(id?.identification_number) ?? null,
    p_first_name: valorTexto(id?.first_name),
    p_last_name: valorTexto(id?.last_name),
    p_full_name: valorTexto(id?.full_name),
    p_birth_date: fechaIsoONula(id?.date_of_birth),
    p_face_match_score: numeroFinito(face?.score),
    p_liveness_score: numeroFinito(liveness?.score),
    p_liveness_method: valorTexto(liveness?.method),
    p_document_type: valorTexto(id?.document_type),
    p_issuing_state: valorTexto(id?.issuing_state),
    p_warnings: warnings,
    p_signals: {
      provider: 'didit',
      event_id: payload.event_id ?? null,
      webhook_type: payload.webhook_type ?? null,
      ...extraSignals,
    },
  }

  const frontImageUrl = urlHttp(id?.front_image)
  const portraitImageUrl =
    urlHttp(liveness?.reference_image) ?? urlHttp(id?.portrait_image) ?? urlHttp(face?.source_image) ?? null

  return { rpcArgs, frontImageUrl, portraitImageUrl }
}

/**
 * Crea una sesión de verificación en Didit sin `expected_details` (para
 * evitar falsos rechazos por segundos nombres o formatos de fecha) y con
 * timeout de 15 segundos.
 */
export async function crearSesionDidit({
  apiKey,
  workflowId,
  verificationId,
  callbackUrl,
  fetchImpl = fetch,
}: {
  apiKey: string
  workflowId: string
  verificationId: string
  callbackUrl: string
  fetchImpl?: typeof fetch
}): Promise<{ sessionId: string; sessionUrl: string }> {
  const res = await fetchImpl(DIDIT_SESSION_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      workflow_id: workflowId,
      vendor_data: verificationId,
      callback: callbackUrl,
    }),
    signal: AbortSignal.timeout(15_000),
  })

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300)
    throw new Error(`Didit respondió ${res.status} al crear sesión${detail ? `: ${detail}` : ''}`)
  }

  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
  const sessionId = valorTexto(body?.session_id)
  const sessionUrl = urlHttp(body?.url) ?? urlHttp(body?.session_url)
  if (!sessionId || !sessionUrl) {
    throw new Error('Didit devolvió una sesión incompleta (falta session_id o url)')
  }

  return { sessionId, sessionUrl }
}

/** Consulta el veredicto de una sesión directamente en Didit (`GET /v3/session/{id}/decision/`). */
export async function consultarDecisionDidit({
  apiKey,
  sessionId,
  fetchImpl = fetch,
}: {
  apiKey: string
  sessionId: string
  fetchImpl?: typeof fetch
}): Promise<Json> {
  const res = await fetchImpl(DIDIT_DECISION_URL(sessionId), {
    method: 'GET',
    headers: { 'x-api-key': apiKey },
    signal: AbortSignal.timeout(15_000),
  })

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300)
    throw new Error(`Didit respondió ${res.status} al consultar la decisión${detail ? `: ${detail}` : ''}`)
  }

  const data = await res.json().catch(() => null)
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Didit devolvió una respuesta inválida al consultar la decisión')
  }
  return data as Json
}

function deducirFormatoImagen(
  contentTypeHeader: string | null,
  url: string,
): { contentType: 'image/jpeg' | 'image/png' | 'image/webp'; ext: 'jpg' | 'png' | 'webp' } {
  const rawMime = (contentTypeHeader ?? '').split(';')[0].trim().toLowerCase()
  const normalMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime
  if (normalMime === 'image/png') return { contentType: 'image/png', ext: 'png' }
  if (normalMime === 'image/webp') return { contentType: 'image/webp', ext: 'webp' }
  if (normalMime === 'image/jpeg') return { contentType: 'image/jpeg', ext: 'jpg' }

  try {
    const pathname = new URL(url).pathname.toLowerCase()
    if (pathname.endsWith('.png')) return { contentType: 'image/png', ext: 'png' }
    if (pathname.endsWith('.webp')) return { contentType: 'image/webp', ext: 'webp' }
  } catch {
    // Se usa el valor por defecto abajo.
  }
  return { contentType: 'image/jpeg', ext: 'jpg' }
}

async function descargarYSubirImagen({
  db,
  url,
  rutaBase,
  fetchImpl,
}: {
  db: StorageClient
  url: string
  rutaBase: string
  fetchImpl: typeof fetch
}): Promise<string | null> {
  try {
    const resp = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) })
    if (!resp.ok) {
      console.warn('didit: no se pudo descargar imagen', resp.status, rutaBase)
      return null
    }

    const contentLength = Number(resp.headers.get('content-length') ?? '')
    if (Number.isFinite(contentLength) && contentLength > MAX_BYTES_IMAGEN) {
      console.warn('didit: imagen excede 10 MB', contentLength, rutaBase)
      return null
    }

    const bytes = new Uint8Array(await resp.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES_IMAGEN) {
      console.warn('didit: tamaño inválido de imagen', bytes.byteLength, rutaBase)
      return null
    }

    const { contentType, ext } = deducirFormatoImagen(resp.headers.get('content-type'), url)
    const path = `${rutaBase}.${ext}`

    const { error } = await db.storage.from(BUCKET_IMAGENES).upload(path, bytes, {
      contentType,
      upsert: true,
    })
    if (error) {
      console.warn('didit: no se pudo subir imagen a Storage', path, error.message)
      return null
    }
    return path
  } catch (err) {
    console.warn('didit: fallo al guardar imagen', rutaBase, err)
    return null
  }
}

/**
 * Descarga las imágenes temporales de Didit (frente de cédula y selfie) y las
 * guarda en el bucket privado `patient-ids`. Nunca lanza excepción para no
 * tumbar el registro del veredicto; si el perfil fue purgado (`rpc` devuelve
 * `false`), borra las rutas recién subidas.
 */
export async function guardarImagenesDidit({
  db,
  rpc,
  profileId,
  verificationId,
  frontImageUrl,
  portraitImageUrl,
  fetchImpl = fetch,
}: {
  db: StorageClient
  rpc: RpcFn
  profileId: string
  verificationId: string
  frontImageUrl: string | null
  portraitImageUrl: string | null
  fetchImpl?: typeof fetch
}): Promise<void> {
  if (!frontImageUrl && !portraitImageUrl) return

  try {
    const [frontPath, selfiePath] = await Promise.all([
      frontImageUrl
        ? descargarYSubirImagen({
            db,
            url: frontImageUrl,
            rutaBase: `${profileId}/didit_${verificationId}_cedula`,
            fetchImpl,
          })
        : Promise.resolve(null),
      portraitImageUrl
        ? descargarYSubirImagen({
            db,
            url: portraitImageUrl,
            rutaBase: `${profileId}/didit_${verificationId}_selfie`,
            fetchImpl,
          })
        : Promise.resolve(null),
    ])

    const subidas = [frontPath, selfiePath].filter((p): p is string => p !== null)
    if (subidas.length === 0) return

    const guardada = await rpc<boolean>('helios_kyc_store_images', {
      p_verification_id: verificationId,
      p_front_path: frontPath,
      p_selfie_path: selfiePath,
    })

    if (guardada === false) {
      const { error } = await db.storage.from(BUCKET_IMAGENES).remove(subidas)
      if (error) console.warn('didit: no se pudieron limpiar imágenes de verificación purgada', error.message)
    }
  } catch (err) {
    console.warn('didit: error inesperado guardando imágenes', err)
  }
}

/** Construye un enlace `https://wa.me/<digitos>` a partir del teléfono, o `null` si tiene menos de 8 dígitos. */
export function enlaceWhatsApp(numero: string | null | undefined): string | null {
  const digitos = (numero ?? '').replace(/\D/g, '')
  return digitos.length >= 8 ? `https://wa.me/${digitos}` : null
}
