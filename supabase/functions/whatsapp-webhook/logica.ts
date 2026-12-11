// ═══════════════════════════════════════════════════════════════════════════
// Helios — Lo que el webhook de WhatsApp entiende de cada mensaje (docs/00
// §15.3). Módulo puro, sin red ni base: lo prueba `logica.test.ts`
// (`npx tsx supabase/functions/whatsapp-webhook/logica.test.ts`).
// ═══════════════════════════════════════════════════════════════════════════

/** Un estado de entrega de un mensaje que mandó Helios. */
export type EventoDeEstado = {
  kind: 'status'
  id: string
  status: string
  error: Record<string, unknown> | null
  timestamp: string | null
}

/** Un mensaje que alguien le escribió a Helios. */
export type EventoDeMensaje = {
  kind: 'message'
  id: string
  from: string
  type: string
  /** Lo que se lee: el texto, o el título del botón que pulsó. */
  texto: string | null
  /** El id del botón que pulsó (de una plantilla o de un mensaje interactivo). */
  boton: string | null
  /** Una foto o un documento: su id en 360dialog y su tipo (para el lector de comprobantes). */
  adjunto: { id: string; mime: string } | null
  /**
   * El pie de una foto o un documento (`image.caption`). Aparte de `texto`
   * para que un «sí» escrito al pie de un comprobante no se lea como una
   * respuesta: solo se busca en él el código del directorio (2026-11-30).
   */
  pie?: string | null
  raw: Record<string, unknown>
}

/**
 * Un mensaje que una PERSONA del equipo mandó desde la app WhatsApp Business
 * (coexistencia): Meta lo avisa como eco (`smb_message_echoes`,
 * `value.message_echoes[]`). Lo que manda la API (el bot, los recordatorios)
 * no llega como eco; si llegara, la base lo reconoce por su wamid y lo ignora.
 */
export type EventoDeEco = {
  kind: 'echo'
  id: string
  /** El chat: el teléfono al que le escribió el equipo. */
  to: string
  raw: Record<string, unknown>
}

export type Evento = EventoDeEstado | EventoDeMensaje | EventoDeEco

function fila(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function lista(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function texto(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null
}

/**
 * Los eventos de un cuerpo del webhook. Acepta el formato de la Cloud API
 * (`entry[].changes[].value`, el de 360dialog) y, por si acaso, el de la API
 * on-premise (`messages` y `statuses` en la raíz).
 */
export function extraerEventos(body: unknown): Evento[] {
  const raiz = fila(body)
  if (!raiz) return []

  const valores: Record<string, unknown>[] = Array.isArray(raiz.entry)
    ? lista(raiz.entry).flatMap((e) =>
        lista(fila(e)?.changes)
          .map((c) => fila(fila(c)?.value))
          .filter((v): v is Record<string, unknown> => v !== null),
      )
    : [raiz]

  const eventos: Evento[] = []
  for (const valor of valores) {
    for (const s of lista(valor.statuses)) {
      const st = fila(s)
      const id = texto(st?.id)
      const status = texto(st?.status)
      if (!st || !id || !status) continue
      eventos.push({
        kind: 'status',
        id,
        status,
        error: fila(lista(st.errors)[0]),
        timestamp: texto(st.timestamp),
      })
    }

    for (const e of lista(valor.message_echoes)) {
      const eco = fila(e)
      const id = texto(eco?.id)
      const to = texto(eco?.to)
      if (!eco || !id || !to) continue
      eventos.push({ kind: 'echo', id, to, raw: eco })
    }

    for (const m of lista(valor.messages)) {
      const msg = fila(m)
      const id = texto(msg?.id)
      const from = texto(msg?.from)
      if (!msg || !id || !from) continue
      const type = texto(msg.type) ?? 'desconocido'
      const interactivo = fila(msg.interactive)
      const respuesta = fila(interactivo?.button_reply) ?? fila(interactivo?.list_reply)
      const boton = fila(msg.button)
      const media = fila(msg.image) ?? fila(msg.document)
      const mediaId = texto(media?.id)

      eventos.push({
        kind: 'message',
        id,
        from,
        type,
        texto:
          texto(fila(msg.text)?.body) ?? texto(respuesta?.title) ?? texto(boton?.text) ?? null,
        boton: texto(respuesta?.id) ?? texto(boton?.payload) ?? null,
        adjunto: mediaId ? { id: mediaId, mime: texto(media?.mime_type) ?? '' } : null,
        pie: texto(media?.caption),
        raw: msg,
      })
    }
  }
  return eventos
}

/** La hora de un estado de WhatsApp (segundos Unix como texto) en ISO, o null. */
export function horaDelEstado(timestamp: string | null): string | null {
  if (!timestamp || !/^\d+$/.test(timestamp)) return null
  return new Date(Number(timestamp) * 1000).toISOString()
}

export type Decision = { chargeId: string; decision: 'si' | 'no' }

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const BOTON = new RegExp(`^(confirmar|rechazar):(${UUID})$`, 'i')
const BOTON_REINTENTO_KYC = new RegExp(`^kyc_reintentar:(${UUID})$`, 'i')

/** El botón de la pregunta al paciente: `confirmar:<id>` o `rechazar:<id>`. */
export function decisionDelBoton(id: string | null | undefined): Decision | null {
  const m = BOTON.exec((id ?? '').trim())
  if (!m) return null
  return { chargeId: m[2].toLowerCase(), decision: m[1].toLowerCase() === 'confirmar' ? 'si' : 'no' }
}

/** El botón de reintento de verificación Didit: `kyc_reintentar:<charge_id>`. */
export function reintentoKycDelBoton(id: string | null | undefined): { chargeId: string } | null {
  const m = BOTON_REINTENTO_KYC.exec((id ?? '').trim())
  if (!m) return null
  return { chargeId: m[1].toLowerCase() }
}

/** Minúsculas, sin acentos, sin signos ni emojis, con un espacio entre palabras. */
export function normalizar(t: string): string {
  return t
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const SI = new Set(['si', 'si acepto', 'acepto'])
const NO = new Set(['no', 'no acepto'])

/**
 * Un «sí» o un «no» escrito, de una lista cerrada (docs/00 §15.3): nada más se
 * interpreta. «Sí, acepto», «SI», «sí!» valen; «si claro pero…» no.
 */
export function decisionDelTexto(t: string | null | undefined): 'si' | 'no' | null {
  if (!t) return null
  const n = normalizar(t)
  if (SI.has(n)) return 'si'
  if (NO.has(n)) return 'no'
  return null
}

/** Comparación en tiempo constante, para el secreto de la URL. */
export function igualSeguro(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let diff = ea.length ^ eb.length
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) {
    diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0)
  }
  return diff === 0
}

// El alfabeto de los códigos del directorio (`helios_directorio_codigo_nuevo`):
// sin 0/O/1/I/L, que se confunden al leerlos.
const CODIGO_DEL_DIRECTORIO = /(?<![A-Z0-9])DIR\s*-\s*([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4})(?![A-Z0-9])/i

/**
 * El código de una tarjeta del directorio (docs/04) dentro de un mensaje:
 * «Hola, quiero agendar una consulta con la Dra. Ana Pérez. (Código DIR-7K2P)»
 * → 'DIR-7K2P'. En mayúsculas aunque venga en minúsculas; null si no hay.
 */
export function codigoDelDirectorio(t: string | null | undefined): string | null {
  const m = CODIGO_DEL_DIRECTORIO.exec(t ?? '')
  return m ? `DIR-${m[1].toUpperCase()}` : null
}

// El mismo código, seguido o no de «-B» (docs/06, la prueba A/B del directorio).
const CODIGO_CON_VARIANTE = new RegExp(`${CODIGO_DEL_DIRECTORIO.source}(\\s*-\\s*B(?![A-Z0-9]))?`, 'i')

/**
 * La variante de la prueba A/B del directorio (docs/06) de la que viene el
 * mensaje: 'b' si el código lleva «-B» detrás («(Código DIR-7K2P-B)», también
 * «dir-7k2p - b»); 'a' en cualquier otro caso, también si no hay código.
 */
export function varianteDelDirectorio(t: string | null | undefined): 'a' | 'b' {
  const m = CODIGO_CON_VARIANTE.exec(t ?? '')
  return m?.[2] ? 'b' : 'a'
}

// Lo que se escribe para cerrar o agradecer, que no pide respuesta. Un mensaje
// es de cortesía si TODAS sus palabras están aquí (y son pocas): «sí»,
// «ok gracias», «listo, muchas gracias», «dale perfecto». Los saludos
// («hola», «buenas») no: suelen abrir una pregunta. «No» tampoco.
const PALABRAS_DE_CORTESIA = new Set([
  'si', 'sii', 'siii', 'sip', 'ok', 'oki', 'okey', 'okay', 'okk', 'oka', 'va', 'vale', 'dale', 'listo', 'lista',
  'perfecto', 'perfecta', 'excelente', 'genial', 'chevere', 'fino', 'bien', 'muy', 'bueno', 'buenisimo', 'super',
  'entendido', 'entiendo', 'claro', 'de', 'acuerdo', 'ya', 'ah', 'aja', 'gracias', 'gracia', 'muchas', 'mil',
  'muchisimas', 'te', 'le', 'lo', 'se', 'agradezco', 'agradecido', 'agradecida', 'amable', 'nada', 'igualmente',
  'a', 'ti', 'usted', 'ustedes', 'tambien', 'bendiciones', 'dios', 'bendiga', 'amen', 'recibido', 'anotado',
  'thanks', 'thank', 'you', 'ty', 'jaja', 'jajaja', 'jeje',
])
const MAXIMO_DE_PALABRAS_DE_CORTESIA = 6
/** Tipos que nunca piden respuesta: una reacción (👍 sobre un mensaje) o un sticker. */
const TIPOS_DE_CORTESIA = new Set(['reaction', 'sticker'])

/**
 * ¿El mensaje no pide respuesta? Una reacción, un sticker, solo emojis o
 * signos («👍», «🙏🏼», «!!»), o un agradecimiento o un «sí» corto
 * (`PALABRAS_DE_CORTESIA`). El bot se calla en vez de contestar con el menú.
 */
export function esCortesia(m: { type: string; texto: string | null; boton?: string | null; adjunto?: unknown }): boolean {
  if (m.boton || m.adjunto) return false
  if (TIPOS_DE_CORTESIA.has(m.type)) return true
  if (m.type !== 'text' || !m.texto) return false
  const n = normalizar(m.texto)
  // Solo emojis o signos.
  if (n === '') return true
  const palabras = n.split(' ')
  return palabras.length <= MAXIMO_DE_PALABRAS_DE_CORTESIA && palabras.every((p) => PALABRAS_DE_CORTESIA.has(p))
}

/** Tipos que un desconocido no manda cuando pregunta algo real: videos/GIFs y mensajes no soportados. */
const TIPOS_DE_RUIDO = new Set(['video', 'unsupported'])

/**
 * Mensajes de ayuda que pega el portapapeles de Gboard (teclado de Android)
 * cuando alguien toca la barra del teclado sin querer (2026-12-11).
 */
const PORTAPAPELES_GBOARD =
  /bienvenido al portapapeles de gboard|para pegar un clip en el cuadro de texto|para fijar un clip mantenlo presionado/i

/** Saludos alargados que sí son de alguien real («holaaaa», «buenaaas»). */
const SALUDO_ALARGADO = /^(hola+|buena+s*|porfa+)$/

/**
 * ¿Una palabra suelta es solo ruido de teclado?
 *  - 1 o 2 caracteres sueltos («a», «ll», «xl», «e»);
 *  - la misma letra repetida 3+ veces («mmm», «yyyyyyy», «aaaa»);
 *  - una racha de 4+ letras iguales dentro del mismo bloque («qaaaaaaa», «mmmmnvhm»),
 *    salvo saludos alargados reales.
 */
function esPalabraBasura(palabra: string): boolean {
  if (palabra.length <= 2) return true
  if (/^(.)\1{2,}$/.test(palabra)) return true
  if (/(.)\1{3,}/.test(palabra) && !SALUDO_ALARGADO.test(palabra)) return true
  return false
}

/**
 * ¿Un mensaje de alguien que NO es paciente es ruido accidental (2026-12-11)?
 * Un `video` (incluidos GIFs), un `unsupported`, un texto del portapapeles de
 * Gboard, 1–2 caracteres sueltos o palabras hechas solo de teclas repetidas
 * («mmmmmm», «yyyyyyy», «J xl»). Solo se aplica a desconocidos (`perfiles.length === 0`):
 * un paciente registrado nunca queda silenciado por esto.
 */
export function esRuidoDeDesconocido(m: {
  type: string
  texto: string | null
  boton?: string | null
  adjunto?: unknown
}): boolean {
  if (m.boton || m.adjunto) return false
  if (TIPOS_DE_RUIDO.has(m.type)) return true
  if (m.type !== 'text' || !m.texto) return false
  const n = normalizar(m.texto)
  if (n === '') return true
  if (PORTAPAPELES_GBOARD.test(n)) return true
  if (n.length <= 2) return true
  const palabras = n.split(' ')
  return palabras.every(esPalabraBasura)
}
