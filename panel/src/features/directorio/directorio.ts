import { SIMBOLO_DE_MONEDA, leerMoneda, whatsappNumber } from '@/components/ui'
import type { Moneda } from '@/components/ui'
import { REDES_SOCIALES, formaDelUsuarioDeRed } from '@/features/admin/clinicas/clinicas'
import type { RedSocial } from '@/features/admin/clinicas/clinicas'
import { comoFila, comoLista, numeroONulo, texto, textoONulo } from '@/lib/json'
import { ESPECIALIDADES, leerEspecialidad, nombreDeEspecialidad } from './especialidades'
import type { ClaveDeEspecialidad } from './especialidades'

// ═══════════════════════════════════════════════════════════════════════════
// El directorio de médicos — `/directorio`.
//
// Módulo puro: lo usan la página, la vista previa de la tarjeta en el
// superadmin y las pruebas. Los datos salen de `helios_directorio()`
// (docs/01 §2.11): solo las clínicas que el equipo publicó y que se pueden
// publicar.
// ═══════════════════════════════════════════════════════════════════════════

export type MedicoDelDirectorio = {
  /** El id de la clínica: con él se apunta el clic de contacto. */
  id: string
  /** «Dra. Nadia Khabbaze Alfaro». */
  nombre: string
  /** El texto de la tarjeta («Traumatología, cirugía de cadera y rodilla»). */
  especialidad: string | null
  /** La principal: la del icono, la de su ficha y la de «Otros de la especialidad». */
  clave: ClaveDeEspecialidad
  /**
   * Las otras en las que sale (el Dr. psiquiatra e internista): cuenta en su
   * filtro y en su página igual que la principal. Nunca la principal ni «otra».
   */
  otrasClaves: ClaveDeEspecialidad[]
  /**
   * Las otras especialidades escritas a mano, las que no están en la lista
   * cerrada: se leen en la tarjeta, pero no tienen filtro ni página propia.
   */
  otrosNombres: string[]
  direccion: string | null
  ciudad: string | null
  /** E.164: '+584141234567'. */
  whatsapp: string
  /** Su red social, si la tiene: la red y el usuario o enlace, tal cual. */
  red: RedSocial | null
  usuarioDeRed: string | null
  /** El precio de su consulta, en `moneda`. `null`: la tarjeta no enseña precio. */
  precio: number | null
  moneda: Moneda
  /**
   * El código de su tarjeta («DIR-7K2P»): va en el mensaje al WhatsApp de
   * Helios para que el bot sepa de qué médico se trata. `null` en datos viejos.
   */
  codigo: string | null
  /**
   * El enlace de su ficha (`/medico/<slug>`): nace al publicarse y no cambia.
   * `null` solo en datos de antes del 2026-10-30.
   */
  slug: string | null
  /** El último cambio de su tarjeta (ISO): el `lastmod` del sitemap. */
  actualizado: string | null
  /** Centro médico al que pertenece, si atiende dentro de uno. */
  centroMedicoId: string | null
  centroMedico: string | null
}

/** `helios_directorio()` y `helios_directorio_medico()`. Una fila sin WhatsApp no tiene botón: no entra. */
export function leerDirectorio(raw: unknown): MedicoDelDirectorio[] {
  return comoLista(raw)
    .map((fila) => {
      const r = comoFila(fila)
      const clave = leerEspecialidad(r.specialty_key)
      return {
        id: texto(r.merchant_id),
        nombre: texto(r.name),
        especialidad: textoONulo(r.specialty),
        clave,
        otrasClaves: leerOtrasEspecialidades(r.other_specialty_keys, clave),
        otrosNombres: leerOtrosNombres(r.other_specialty_names),
        direccion: textoONulo(r.address),
        ciudad: textoONulo(r.city),
        whatsapp: texto(r.whatsapp),
        red: leerRed(r.social_network),
        usuarioDeRed: textoONulo(r.social_user),
        precio: numeroONulo(r.consultation_price_cur),
        moneda: leerMoneda(r.consultation_currency),
        codigo: textoONulo(r.lead_code),
        slug: textoONulo(r.slug),
        actualizado: textoONulo(r.updated_at),
        centroMedicoId: textoONulo(r.medical_center_id),
        centroMedico: textoONulo(r.medical_center_name),
      }
    })
    .filter((m) => m.id !== '' && m.nombre !== '' && m.whatsapp !== '')
}

/**
 * `other_specialty_keys` tal cual llega (de una base de antes, nada): solo
 * las que el panel conoce, sin «otra», sin la principal y sin repetir.
 */
export function leerOtrasEspecialidades(v: unknown, principal: ClaveDeEspecialidad): ClaveDeEspecialidad[] {
  const otras: ClaveDeEspecialidad[] = []
  for (const x of Array.isArray(v) ? v : []) {
    const clave = leerEspecialidad(x)
    if (clave !== 'otra' && clave !== principal && !otras.includes(clave)) otras.push(clave)
  }
  return otras
}

/** Como mucho, cuántas especialidades además de la principal (la base dice lo mismo). */
export const MAXIMO_DE_OTRAS_ESPECIALIDADES = 3

/**
 * `other_specialty_names` tal cual llega (de una base de antes, nada): textos
 * sin espacios de más, de 2 a 60 caracteres, sin repetir (sin mayúsculas ni
 * tildes) y como mucho tres.
 */
export function leerOtrosNombres(v: unknown): string[] {
  const nombres: string[] = []
  for (const x of Array.isArray(v) ? v : []) {
    const nombre = typeof x === 'string' ? x.trim().replace(/\s+/g, ' ') : ''
    if (nombre.length < 2 || nombre.length > 60) continue
    if (nombres.some((n) => normalizar(n) === normalizar(nombre))) continue
    nombres.push(nombre)
  }
  return nombres.slice(0, MAXIMO_DE_OTRAS_ESPECIALIDADES)
}

/** Todas las especialidades en las que sale: la principal primero. */
export function clavesDelMedico(m: Pick<MedicoDelDirectorio, 'clave' | 'otrasClaves'>): ClaveDeEspecialidad[] {
  return [m.clave, ...m.otrasClaves.filter((c) => c !== m.clave)]
}

/** Si sale en esa especialidad, sea la principal o una de las otras. */
export function saleEn(m: Pick<MedicoDelDirectorio, 'clave' | 'otrasClaves'>, clave: ClaveDeEspecialidad): boolean {
  return m.clave === clave || m.otrasClaves.includes(clave)
}

// ── Lo que se lee en la tarjeta ────────────────────────────────────────────

/**
 * La línea de la especialidad. Sin texto propio, el nombre de su
 * especialidad; con «Otras especialidades» y sin texto, nada (no dice nada).
 * Las otras especialidades van detrás («Psiquiatría · Medicina interna»),
 * salvo las que el texto ya nombra («Médico internista y gastroenterólogo»
 * ya dice las dos).
 */
export function especialidadDeTarjeta(
  m: Pick<MedicoDelDirectorio, 'especialidad' | 'clave' | 'otrasClaves' | 'otrosNombres'>,
): string | null {
  const principal = m.especialidad || (m.clave === 'otra' ? null : nombreDeEspecialidad(m.clave))
  const dicho = normalizar(principal ?? '')
  const otras = m.otrasClaves
    .filter((c) => !yaLaNombra(dicho, c))
    .map((c) => nombreDeEspecialidad(c))
  // Las escritas a mano, detrás de las de la lista y sin repetir lo ya dicho.
  const escritas = m.otrosNombres.filter((n) => !dicho.includes(normalizar(n)))
  return [principal, ...otras, ...escritas].filter(Boolean).join(' · ') || null
}

/** Si un texto (ya normalizado) nombra la especialidad o a quien la ejerce. */
function yaLaNombra(dicho: string, clave: ClaveDeEspecialidad): boolean {
  const e = ESPECIALIDADES.find((x) => x.clave === clave)
  return !!e && [e.nombre, ...e.busca].some((forma) => dicho.includes(normalizar(forma)))
}

/** «Av. Lara, Torre Médica, piso 3 · Barquisimeto», sin repetir la ciudad. */
export function lugarDeTarjeta(m: Pick<MedicoDelDirectorio, 'direccion' | 'ciudad'>): string | null {
  const { direccion, ciudad } = m
  if (direccion && ciudad && normalizar(direccion).includes(normalizar(ciudad))) return direccion
  return [direccion, ciudad].filter(Boolean).join(' · ') || null
}

/**
 * Lo que va delante del precio, en la tarjeta y en la página del médico. El
 * precio no es fijo, es el mínimo (Javier, 2026-11-06): nunca sale sin esto.
 */
export const ROTULO_DE_PRECIO = 'Consulta a partir de:'

/**
 * La cifra del precio de la consulta, al estilo de aquí y sin céntimos si no
 * los tiene: «$40», «€42,50», «$1.250». Sin precio, `null`.
 */
export function precioDeTarjeta(m: Pick<MedicoDelDirectorio, 'precio' | 'moneda'>): string | null {
  if (m.precio === null) return null
  const cifra = m.precio.toLocaleString('es-VE', {
    minimumFractionDigits: Number.isInteger(m.precio) ? 0 : 2,
    maximumFractionDigits: 2,
  })
  return `${SIMBOLO_DE_MONEDA[m.moneda]}${cifra}`
}

// ── La red social ──────────────────────────────────────────────────────────

/** La red tal cual llega de la base; una que el panel no conoce, ninguna. */
export function leerRed(v: unknown): RedSocial | null {
  return REDES_SOCIALES.find((r) => r.value === v)?.value ?? null
}

/** Cómo se llega al perfil a partir del usuario, en cada red. */
const PERFIL: Record<Exclude<RedSocial, 'otra'>, (usuario: string) => string> = {
  instagram: (u) => `https://www.instagram.com/${u}`,
  tiktok: (u) => `https://www.tiktok.com/@${u}`,
  facebook: (u) => `https://www.facebook.com/${u}`,
  x: (u) => `https://x.com/${u}`,
  linkedin: (u) => `https://www.linkedin.com/in/${u}`,
  youtube: (u) => `https://www.youtube.com/@${u}`,
}

export type EnlaceDeRed = {
  /** Siempre https: un `javascript:` escrito en el alta nunca llega a un href. */
  url: string
  /** Lo que se lee: «@draperez». */
  texto: string
  /** «Instagram». */
  red: string
}

/**
 * El enlace a la red social del médico, o `null` si no tiene o no se puede
 * armar. El médico escribe lo que quiere: «@draperez», «draperez» o el enlace
 * entero («instagram.com/draperez»). Con «Otra», solo vale un enlace.
 */
export function enlaceDeRed(m: Pick<MedicoDelDirectorio, 'red' | 'usuarioDeRed'>): EnlaceDeRed | null {
  const { red } = m
  const forma = red ? formaDelUsuarioDeRed(red, m.usuarioDeRed ?? '') : null
  if (!red || !forma) return null
  const nombreDeRed = red === 'otra' ? 'Red social' : (REDES_SOCIALES.find((r) => r.value === red)?.label ?? red)
  const corto = nombreDeRed.replace(/\s*\(.*\)$/, '')

  // Un enlace: se usa tal cual, con https delante si no lo trae.
  if (forma.tipo === 'enlace') {
    const { url } = forma
    const ruta = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean).at(-1)
    const leido = ruta ? `@${ruta.replace(/^@/, '')}` : url.hostname.replace(/^www\./, '')
    return { url: url.toString(), texto: leido, red: corto }
  }

  // Un usuario: «Otra» nunca llega aquí (`formaDelUsuarioDeRed`).
  if (red === 'otra') return null
  return { url: PERFIL[red](forma.usuario), texto: `@${forma.usuario}`, red: corto }
}

// ── El botón de WhatsApp ───────────────────────────────────────────────────

/**
 * Lo que el paciente encuentra escrito al abrir el chat. Le dice al médico
 * de dónde viene el paciente, que es lo que el médico quiere saber.
 */
export function mensajeInicial(nombre: string): string {
  return `Hola, ${nombre.trim()}. Vi su perfil en el directorio de Helios y quisiera agendar una consulta.`
}

/**
 * Si el botón de la tarjeta pasa por el WhatsApp de Helios (para apuntar a
 * cada interesado, docs/04) o va directo al del médico.
 *
 * Apagado desde el 2026-10-28 por decisión de los founders: el botón vuelve a
 * ir directo al médico y no se apuntan interesados. Todo lo demás se queda
 * como está (los códigos de las tarjetas, la ruta del bot, el embudo del
 * superadmin) para poder volver a encenderlo con solo poner esto en `true`.
 */
export const INTERESADOS_POR_HELIOS = false as boolean

/**
 * La variante de la prueba A/B del directorio (docs/06): `'a'` es
 * `/directorio` (con sus especialidades y las fichas) y `'b'`, `/consultas`.
 */
export type VarianteDelDirectorio = 'a' | 'b'

/**
 * Lo que el paciente encuentra escrito al abrir el chat con Helios: el
 * código es lo que el bot busca para saber de qué médico se trata. Desde
 * `/consultas` (`'b'`) lleva «-B» detrás («DIR-7K2P-B»): así el bot sabe de
 * qué página viene el interesado.
 */
export function mensajeAHelios(nombre: string, codigo: string, variante: VarianteDelDirectorio = 'a'): string {
  const marca = variante === 'b' ? '-B' : ''
  return `Hola, quiero agendar una consulta con ${nombre.trim()}. (Código ${codigo.trim()}${marca})`
}

/**
 * El botón de la tarjeta. Con el número de Helios y el código de la tarjeta,
 * el chat de Helios (`https://wa.me/58422…?text=…(Código DIR-7K2P)`): el bot
 * apunta al interesado y le pasa el WhatsApp del médico. Si falta cualquiera
 * de los dos, el chat directo con el médico, con `mensajeInicial`: el botón
 * nunca se queda sin funcionar. Con `variante` `'b'`, el código va con «-B».
 */
export function enlaceDeWhatsApp(
  m: Pick<MedicoDelDirectorio, 'whatsapp' | 'nombre' | 'codigo'>,
  whatsappHelios?: string | null,
  variante: VarianteDelDirectorio = 'a',
): string {
  const helios = whatsappNumber(whatsappHelios ?? null)
  const codigo = m.codigo?.trim()
  if (helios && codigo) {
    return `https://wa.me/${helios}?text=${encodeURIComponent(mensajeAHelios(m.nombre, codigo, variante))}`
  }
  return `https://wa.me/${whatsappNumber(m.whatsapp)}?text=${encodeURIComponent(mensajeInicial(m.nombre))}`
}

// ── Buscar y filtrar ───────────────────────────────────────────────────────

/** Sin tildes, sin mayúsculas y con los espacios colapsados. */
export function normalizar(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function textoDeBusqueda(m: MedicoDelDirectorio): string {
  return normalizar(
    [
      m.nombre,
      m.centroMedico,
      m.especialidad,
      ...clavesDelMedico(m).map(nombreDeEspecialidad),
      ...m.otrosNombres,
      m.direccion,
      m.ciudad,
      m.usuarioDeRed,
    ]
      .filter(Boolean)
      .join(' '),
  )
}

/**
 * Los tramos del filtro de precio. El límite va con el tramo de abajo: $50
 * está en «Hasta $50» y $100, en «$50 a $100».
 *
 * Se compara la cifra de la tarjeta, sin convertir: un precio en euros cuenta
 * por su número (€45 está en «Hasta $50»), porque la página no tiene la tasa.
 */
export const TRAMOS_DE_PRECIO = [
  { clave: 'hasta-50', rotulo: 'Hasta $50', desde: 0, hasta: 50 },
  { clave: '50-a-100', rotulo: '$50 a $100', desde: 50, hasta: 100 },
  { clave: 'mas-de-100', rotulo: 'Más de $100', desde: 100, hasta: Infinity },
] as const

export type ClaveDeTramo = (typeof TRAMOS_DE_PRECIO)[number]['clave']

export const CLAVES_DE_TRAMO: readonly ClaveDeTramo[] = TRAMOS_DE_PRECIO.map((t) => t.clave)

function estaEnElTramo(m: Pick<MedicoDelDirectorio, 'precio'>, clave: ClaveDeTramo): boolean {
  const tramo = TRAMOS_DE_PRECIO.find((t) => t.clave === clave)
  return m.precio !== null && tramo !== undefined && m.precio > tramo.desde && m.precio <= tramo.hasta
}

/** Los tramos que tienen algún médico: un filtro que no devuelve a nadie no se ofrece. */
export function tramosConMedicos(medicos: readonly MedicoDelDirectorio[]): ClaveDeTramo[] {
  return CLAVES_DE_TRAMO.filter((c) => medicos.some((m) => estaEnElTramo(m, c)))
}

/**
 * Cada palabra de la búsqueda tiene que estar en algún sitio de la tarjeta
 * (nombre, especialidad, dirección o ciudad), en cualquier orden: «odonto
 * barquisimeto» encuentra a la odontóloga de Barquisimeto.
 */
export function filtrarDirectorio(
  medicos: readonly MedicoDelDirectorio[],
  { q, especialidad, precio }: { q?: string; especialidad?: ClaveDeEspecialidad; precio?: ClaveDeTramo },
): MedicoDelDirectorio[] {
  const palabras = normalizar(q ?? '')
    .split(' ')
    .filter(Boolean)
  return medicos.filter((m) => {
    if (especialidad && !saleEn(m, especialidad)) return false
    if (precio && !estaEnElTramo(m, precio)) return false
    if (palabras.length === 0) return true
    const t = textoDeBusqueda(m)
    return palabras.every((p) => t.includes(p))
  })
}

export type Especialidad = (typeof ESPECIALIDADES)[number]

/**
 * Las especialidades del desplegable de `/afiliacion` que casan con lo
 * escrito: cada palabra tiene que estar en su nombre o en una de sus otras
 * formas (`busca`: «dentista», «ojos»), sin tildes ni mayúsculas. Primero
 * las que empiezan por lo escrito, luego las que tienen una palabra que
 * empieza así y luego el resto. «Otras especialidades» sale siempre, al
 * final: es la salida cuando la suya no está.
 */
export function buscarEspecialidades(q: string): Especialidad[] {
  const escrito = normalizar(q)
  const palabras = escrito.split(' ').filter(Boolean)
  const otra = ESPECIALIDADES.filter((e) => e.clave === 'otra')
  const resto = ESPECIALIDADES.filter((e) => e.clave !== 'otra')
  if (palabras.length === 0) return [...resto, ...otra]
  const puesto = (e: Especialidad): number => {
    const nombre = normalizar(e.nombre)
    if (nombre.startsWith(escrito)) return 0
    if (nombre.split(' ').some((p) => p.startsWith(palabras[0]))) return 1
    return 2
  }
  const casan = resto
    .filter((e) => {
      const t = normalizar([e.nombre, ...e.busca].join(' '))
      return palabras.every((p) => t.includes(p))
    })
    .map((e, i) => ({ e, i, p: puesto(e) }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((x) => x.e)
  return [...casan, ...otra]
}

export type EspecialidadPresente ={ clave: ClaveDeEspecialidad; nombre: string; cuantos: number }

/**
 * Las especialidades que tienen algún médico, la de más médicos primero y
 * «Otras» siempre al final: un filtro que no devuelve a nadie no se ofrece.
 * Quien sale en dos especialidades cuenta en las dos.
 */
export function especialidadesPresentes(medicos: readonly MedicoDelDirectorio[]): EspecialidadPresente[] {
  const cuenta = new Map<ClaveDeEspecialidad, number>()
  for (const m of medicos) for (const c of clavesDelMedico(m)) cuenta.set(c, (cuenta.get(c) ?? 0) + 1)
  return [...cuenta.entries()]
    .map(([clave, cuantos]) => ({ clave, nombre: nombreDeEspecialidad(clave), cuantos }))
    .sort((a, b) => {
      if (a.clave === 'otra') return 1
      if (b.clave === 'otra') return -1
      return b.cuantos - a.cuantos || a.nombre.localeCompare(b.nombre, 'es')
    })
}

/** Cuántas filas ocupan unas fichas de estos anchos, envueltas como `flex-wrap`. */
function filasQueOcupan(anchos: readonly number[], ancho: number, hueco: number): number {
  let filas = 1
  let x = 0
  for (const w of anchos) {
    if (x > 0 && x + hueco + w > ancho + 0.5) {
      filas++
      x = w
    } else {
      x += (x > 0 ? hueco : 0) + w
    }
  }
  return filas
}

/**
 * Cuántas fichas de especialidad se enseñan con la lista cerrada: todas si
 * caben en `filas`; si no, las que quepan dejando sitio en la última fila al
 * botón «Ver más» (de ancho `verMas`). Siempre al menos la primera («Todas»).
 */
export function fichasQueCaben(
  anchos: readonly number[],
  { ancho, hueco, filas, verMas }: { ancho: number; hueco: number; filas: number; verMas: number },
): number {
  if (filasQueOcupan(anchos, ancho, hueco) <= filas) return anchos.length
  for (let n = anchos.length - 1; n > 1; n--) {
    if (filasQueOcupan([...anchos.slice(0, n), verMas], ancho, hueco) <= filas) return n
  }
  return 1
}

// ── Lo que leen los buscadores ─────────────────────────────────────────────

/**
 * Las especialidades del directorio en el vocabulario de schema.org
 * (`MedicalSpecialty`). Las que no tienen equivalente claro no llevan
 * ninguna: basta su nombre en la descripción.
 */
const ESPECIALIDAD_EN_SCHEMA: Partial<Record<ClaveDeEspecialidad, string>> = {
  anatomia_patologica: 'Pathology',
  angiologia: 'Cardiovascular',
  cardiologia: 'Cardiovascular',
  cirugia_cardiaca: 'Surgical',
  cirugia_craneofacial: 'Surgical',
  cirugia_general: 'Surgical',
  cirugia_oncologica: 'Surgical',
  cirugia_maxilofacial: 'Surgical',
  cirugia_pediatrica: 'Surgical',
  cirugia_plastica: 'PlasticSurgery',
  cirugia_toracica: 'Surgical',
  dermatologia: 'Dermatology',
  endocrinologia: 'Endocrine',
  enfermeria: 'Nursing',
  fisioterapia: 'Physiotherapy',
  gastroenterologia: 'Gastroenterologic',
  ginecologia: 'Gynecologic',
  hematologia: 'Hematologic',
  hepatologia: 'Gastroenterologic',
  medicina_general: 'PrimaryCare',
  nefrologia: 'Renal',
  neumologia: 'Pulmonary',
  neurocirugia: 'Surgical',
  neurologia: 'Neurologic',
  nutricion: 'DietNutrition',
  odontologia: 'Dentistry',
  oncologia: 'Oncologic',
  ortodoncia: 'Dentistry',
  otorrinolaringologia: 'Otolaryngologic',
  pediatria: 'Pediatric',
  // La psicología no tiene equivalente: `Psychiatric` es la psiquiatría.
  psiquiatria: 'Psychiatric',
  radiologia: 'Radiography',
  reumatologia: 'Rheumatologic',
  traumatologia: 'Musculoskeletal',
  urologia: 'Urologic',
}

/**
 * Los médicos del directorio como `ItemList` de `Physician`, para el
 * JSON-LD de `/directorio`: lo mismo que se lee en las tarjetas (nombre,
 * especialidad, dirección y red social), nunca su WhatsApp, que pasa por el
 * botón de la tarjeta. `url` es la de la página; `urlDeFicha`, la de la
 * ficha de cada médico (`/medico/<slug>`), si la tiene.
 */
export function directorioEnSchema(
  medicos: readonly MedicoDelDirectorio[],
  url: string,
  urlDeFicha?: (slug: string) => string,
) {
  return {
    '@type': 'ItemList',
    '@id': `${url}#medicos`,
    name: 'Médicos que aceptan pago en cuotas con Helios',
    numberOfItems: medicos.length,
    itemListElement: medicos.map((m, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      item: medicoEnSchema(m, m.slug && urlDeFicha ? urlDeFicha(m.slug) : undefined),
    })),
  }
}

/**
 * Un médico como `Physician`: el del directorio y el de su ficha. Con
 * `urlDeFicha`, lleva su `@id` y su `url`, así que el de la lista y el de
 * la ficha son el mismo para Google.
 */
export function medicoEnSchema(m: MedicoDelDirectorio, urlDeFicha?: string) {
  const especialidad = especialidadDeTarjeta(m)
  // Una por especialidad en la que sale, sin repetir (cardiología y angiología
  // son las dos `Cardiovascular`); con una sola, sin lista.
  const schemas = [
    ...new Set(
      clavesDelMedico(m)
        .map((c) => ESPECIALIDAD_EN_SCHEMA[c])
        .filter((s): s is string => !!s)
        .map((s) => `https://schema.org/${s}`),
    ),
  ]
  const red = enlaceDeRed(m)
  return {
    '@type': 'Physician',
    ...(urlDeFicha ? { '@id': `${urlDeFicha}#medico`, url: urlDeFicha } : {}),
    name: m.nombre,
    ...(especialidad ? { description: especialidad } : {}),
    ...(schemas.length ? { medicalSpecialty: schemas.length === 1 ? schemas[0] : schemas } : {}),
    ...(m.direccion || m.ciudad
      ? {
          address: {
            '@type': 'PostalAddress',
            ...(m.direccion ? { streetAddress: m.direccion } : {}),
            ...(m.ciudad ? { addressLocality: m.ciudad } : {}),
            addressCountry: 'VE',
          },
        }
      : {}),
    ...(m.centroMedico ? { worksFor: { '@type': 'MedicalClinic', name: m.centroMedico } } : {}),
    paymentAccepted: 'Pago en cuotas con Helios, en bolívares por Pago Móvil o transferencia',
    ...(red ? { sameAs: [red.url] } : {}),
  }
}

// ── El visitante ───────────────────────────────────────────────────────────

const CLAVE_VISITANTE = 'helios.directorio.visitante'

/**
 * Un identificador aleatorio de este navegador, para contar visitantes
 * distintos. No dice quién es nadie. Sin almacenamiento (modo privado, datos
 * bloqueados), `undefined`: el clic cuenta igual.
 */
export function visitante(): string | undefined {
  try {
    const guardado = window.localStorage.getItem(CLAVE_VISITANTE)
    if (guardado && /^[A-Za-z0-9-]{8,64}$/.test(guardado)) return guardado
    const nuevo = crypto.randomUUID()
    window.localStorage.setItem(CLAVE_VISITANTE, nuevo)
    return nuevo
  } catch {
    return undefined
  }
}
