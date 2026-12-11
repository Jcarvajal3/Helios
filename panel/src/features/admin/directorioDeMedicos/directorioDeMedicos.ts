import { formatPhone, leerMoneda } from '@/components/ui'
import type { Moneda } from '@/components/ui'
import { limpiarUsuarioDeRed, motivoDelUsuarioDeRed } from '@/features/admin/clinicas/clinicas'
import type { RedSocial } from '@/features/admin/clinicas/clinicas'
import type { MedicoDelDirectorio } from '@/features/directorio/directorio'
import {
  MAXIMO_DE_OTRAS_ESPECIALIDADES,
  leerOtrasEspecialidades,
  leerOtrosNombres,
  leerRed,
  normalizar,
} from '@/features/directorio/directorio'
import { ESPECIALIDADES, leerEspecialidad, nombreDeEspecialidad } from '@/features/directorio/especialidades'
import type { ClaveDeEspecialidad } from '@/features/directorio/especialidades'
import { unoDe } from '@/lib/busqueda'
import { booleano, comoFila, comoLista, filaONula, numero, numeroONulo, numeros, texto, textoONulo } from '@/lib/json'
import { formatoMontoEditable, leerPrecioDeConsulta } from '@/lib/montos'

// ═══════════════════════════════════════════════════════════════════════════
// Superadmin › Directorio de médicos: quién sale en `/directorio`, con qué
// datos y cuántos contactos recibe cada uno.
//
// Módulo puro: lo usan la pantalla, la ficha y las pruebas. Los datos salen
// de `admin_directorio()` y se guardan con `admin_directorio_guardar()`
// (docs/01 §2.11, migración 20261026190000). Los interesados —quien escribió
// al WhatsApp de Helios desde la tarjeta de un médico— salen de
// `admin_directorio_interesados()` (docs/04, migración 20261027100000).
// ═══════════════════════════════════════════════════════════════════════════

/** Los datos de una tarjeta: los que se enseñan o los de la ficha de la clínica. */
export type DatosDeTarjeta = {
  nombre: string
  especialidad: string | null
  clave: ClaveDeEspecialidad
  /** Las otras en las que sale; la ficha de la clínica nunca tiene. */
  otrasClaves: ClaveDeEspecialidad[]
  /** Las otras escritas a mano (no están en la lista); la ficha de la clínica nunca tiene. */
  otrosNombres: string[]
  direccion: string | null
  ciudad: string | null
  /** E.164, o `null` si no hay. */
  whatsapp: string | null
  red: RedSocial | null
  usuarioDeRed: string | null
  /** En `moneda`. Solo existe en el directorio: en la ficha siempre es `null`. */
  precio: number | null
  moneda: Moneda
}

/** Por qué una clínica no se puede publicar. */
export type Bloqueo = 'terminada' | 'pausada' | 'prueba' | 'sin_whatsapp'

export const ROTULO_BLOQUEO: Record<Bloqueo, string> = {
  terminada: 'Clínica terminada',
  pausada: 'Clínica pausada',
  prueba: 'Clínica de prueba',
  sin_whatsapp: 'Sin WhatsApp',
}

export type ClicsDelMedico = {
  total: number
  d7: number
  d30: number
  visitantes30d: number
  ultimo: string | null
  /** Treinta valores, el más viejo primero; el último es hoy. */
  porDia: number[]
}

/**
 * El embudo de un médico después del clic: quién escribió al WhatsApp de
 * Helios desde su tarjeta (un interesado por teléfono) y cuántos de ellos
 * tuvieron después una orden confirmada con él (convertidos).
 */
export type InteresadosDelMedico = {
  total: number
  d30: number
  /** Desde el inicio. */
  convertidos: number
  /** El último mensaje, o `null` si nadie ha escrito. */
  ultimo: string | null
}

export type MedicoEnElDirectorio = {
  id: string
  clinica: string
  centroMedicoId: string | null
  centroMedico: string | null
  estado: 'active' | 'paused' | 'terminated'
  esPrueba: boolean
  visible: boolean
  bloqueo: Bloqueo | null
  publicadoEl: string | null
  /** Lo que enseña la tarjeta (lo propio del directorio o, si no, lo de la ficha). */
  tarjeta: DatosDeTarjeta
  /** Lo de la ficha de la clínica: lo que vuelve si se borra un dato. */
  ficha: DatosDeTarjeta
  clics: ClicsDelMedico
  interesados: InteresadosDelMedico
}

export type DiaDelDirectorio = { dia: string; clics: number; visitantes: number }

export type TotalesDelDirectorio = {
  clicsTotal: number
  clics7d: number
  clics30d: number
  clics30dAnteriores: number
  visitantes30d: number
  medicosContactados30d: number
  /** Los del equipo y del personal de las clínicas en 30 días: no cuentan arriba. */
  clicsInternos30d: number
  ultimoInterno: string | null
  /** Personas (teléfonos) que escribieron al WhatsApp de Helios desde una tarjeta. */
  interesados30d: number
  interesadosTotal: number
  /** De los interesados de 30 días, los que ya tuvieron una orden con ese médico. */
  convertidos30d: number
  convertidosTotal: number
}

export type TableroDelDirectorio = {
  hoy: string
  desde: string
  totales: TotalesDelDirectorio
  porDia: DiaDelDirectorio[]
  medicos: MedicoEnElDirectorio[]
}

const ESTADOS = ['active', 'paused', 'terminated'] as const
const BLOQUEOS = ['terminada', 'pausada', 'prueba', 'sin_whatsapp'] as const

function leerDatos(raw: unknown): DatosDeTarjeta {
  const r = comoFila(raw)
  const clave = leerEspecialidad(r.specialty_key)
  return {
    nombre: texto(r.name),
    especialidad: textoONulo(r.specialty),
    clave,
    otrasClaves: leerOtrasEspecialidades(r.other_specialty_keys, clave),
    otrosNombres: leerOtrosNombres(r.other_specialty_names),
    direccion: textoONulo(r.address),
    ciudad: textoONulo(r.city),
    whatsapp: textoONulo(r.whatsapp),
    red: leerRed(r.social_network),
    usuarioDeRed: textoONulo(r.social_user),
    precio: numeroONulo(r.consultation_price_cur),
    moneda: leerMoneda(r.consultation_currency),
  }
}

/** Las especialidades de un médico en su perfil: la principal y las otras. */
export type EspecialidadesDelMedico = {
  clave: ClaveDeEspecialidad
  otrasClaves: ClaveDeEspecialidad[]
  /** Las escritas a mano, las que no están en la lista. */
  otrosNombres: string[]
}

/** `admin_medico_especialidades()` (migración 20261125100000). */
export function leerEspecialidadesDelMedico(raw: unknown): EspecialidadesDelMedico {
  const r = comoFila(raw)
  const clave = leerEspecialidad(r.specialty_key)
  return {
    clave,
    otrasClaves: leerOtrasEspecialidades(r.other_specialty_keys, clave),
    otrosNombres: leerOtrosNombres(r.other_specialty_names),
  }
}

/** `admin_directorio()`. */
export function leerTablero(raw: unknown): TableroDelDirectorio {
  const r = comoFila(raw)
  const t = comoFila(r.totales)
  return {
    hoy: texto(r.hoy),
    desde: texto(r.desde),
    totales: {
      clicsTotal: numero(t.clics_total),
      clics7d: numero(t.clics_7d),
      clics30d: numero(t.clics_30d),
      clics30dAnteriores: numero(t.clics_30d_anteriores),
      visitantes30d: numero(t.visitantes_30d),
      medicosContactados30d: numero(t.medicos_contactados_30d),
      clicsInternos30d: numero(t.clics_internos_30d),
      ultimoInterno: textoONulo(t.ultimo_interno),
      // La base de antes del 2026-10-27 no los trae: cero.
      interesados30d: numero(t.interesados_30d),
      interesadosTotal: numero(t.interesados_total),
      convertidos30d: numero(t.convertidos_30d),
      convertidosTotal: numero(t.convertidos_total),
    },
    porDia: comoLista(r.por_dia).map((d) => {
      const f = comoFila(d)
      return { dia: texto(f.dia), clics: numero(f.clics), visitantes: numero(f.visitantes) }
    }),
    medicos: comoLista(r.medicos).map((fila) => {
      const m = comoFila(fila)
      const c = comoFila(m.clics)
      const i = comoFila(m.interesados)
      return {
        id: texto(m.merchant_id),
        clinica: texto(m.clinic_name),
        centroMedicoId: textoONulo(m.medical_center_id),
        centroMedico: textoONulo(m.medical_center_name),
        estado: unoDe(ESTADOS, m.status) ?? 'active',
        esPrueba: booleano(m.is_test),
        visible: booleano(m.is_visible),
        bloqueo: unoDe(BLOQUEOS, m.blocked_reason) ?? null,
        publicadoEl: textoONulo(m.published_at),
        tarjeta: leerDatos(m.listing),
        ficha: leerDatos(m.base),
        clics: {
          total: numero(c.total),
          d7: numero(c.d7),
          d30: numero(c.d30),
          visitantes30d: numero(c.visitantes_30d),
          ultimo: textoONulo(c.ultimo),
          porDia: numeros(c.por_dia),
        },
        interesados: {
          total: numero(i.total),
          d30: numero(i.d30),
          convertidos: numero(i.convertidos),
          ultimo: textoONulo(i.ultimo),
        },
      }
    }),
  }
}

/**
 * La tarjeta tal cual la verá el paciente (sin WhatsApp no tiene botón). Sin
 * código: la vista previa enlaza directo al médico, no pasa por Helios.
 */
export function comoTarjetaPublica(
  id: string,
  d: DatosDeTarjeta,
  centro?: { id: string | null; nombre: string | null },
): MedicoDelDirectorio {
  return {
    id,
    nombre: d.nombre.trim() || 'Sin nombre',
    especialidad: d.especialidad?.trim() || null,
    clave: d.clave,
    otrasClaves: d.otrasClaves.filter((c) => c !== d.clave),
    otrosNombres: d.otrosNombres,
    direccion: d.direccion?.trim() || null,
    ciudad: d.ciudad?.trim() || null,
    whatsapp: d.whatsapp ?? '',
    red: d.red,
    usuarioDeRed: d.usuarioDeRed?.trim() || null,
    precio: d.precio,
    moneda: d.moneda,
    codigo: null,
    // La vista previa no lleva enlace a la ficha: no se sale del superadmin.
    slug: null,
    actualizado: null,
    centroMedicoId: centro?.id ?? null,
    centroMedico: centro?.nombre ?? null,
  }
}

// ── Filtrar la lista ───────────────────────────────────────────────────────

/**
 * Una fila por médico, una por interesado, de dónde llegan los clics, o la
 * prueba A/B de `/directorio` contra `/consultas` (`pruebaAB.ts`).
 */
export const VISTAS_DEL_DIRECTORIO = ['medicos', 'interesados', 'origen', 'ab'] as const
export type VistaDelDirectorio = (typeof VISTAS_DEL_DIRECTORIO)[number]

export const VALORES_QUE_SE_VE = ['todos', 'visibles', 'ocultos'] as const
export type QueSeVe = (typeof VALORES_QUE_SE_VE)[number]

/**
 * Las clínicas de prueba solo salen buscándolas o en «Todos»: en el día a
 * día son ruido.
 */
export function filtrarMedicos(
  medicos: readonly MedicoEnElDirectorio[],
  { q, ver }: { q?: string; ver: QueSeVe },
): MedicoEnElDirectorio[] {
  const palabras = normalizar(q ?? '')
    .split(' ')
    .filter(Boolean)
  return medicos.filter((m) => {
    if (ver === 'visibles' && !m.visible) return false
    if (ver === 'ocultos' && m.visible) return false
    if (palabras.length === 0) return ver === 'todos' || !m.esPrueba
    const t = normalizar(
      [
        m.tarjeta.nombre,
        m.clinica,
        m.centroMedico,
        m.tarjeta.especialidad,
        ...[m.tarjeta.clave, ...m.tarjeta.otrasClaves].map(nombreDeEspecialidad),
        ...m.tarjeta.otrosNombres,
        m.tarjeta.direccion,
        m.tarjeta.ciudad,
        m.tarjeta.whatsapp,
        m.tarjeta.whatsapp ? formatPhone(m.tarjeta.whatsapp) : null,
        m.tarjeta.usuarioDeRed,
      ]
        .filter(Boolean)
        .join(' '),
    )
    return palabras.every((p) => t.includes(p))
  })
}

// ── Los interesados ────────────────────────────────────────────────────────

/** La orden que convirtió a un interesado en paciente: la primera confirmada. */
export type ConversionDelInteresado = {
  ordenId: string
  /** El número de la orden (1042), o `null` si la base no lo trae. */
  numero: number | null
  creadaEl: string
}

/** Alguien que escribió al WhatsApp de Helios desde la tarjeta de un médico. */
export type InteresadoDelDirectorio = {
  id: string
  medicoId: string
  /** El nombre del médico, como sale en su tarjeta. */
  medico: string
  /** E.164. */
  telefono: string
  primeraVez: string
  ultimaVez: string
  mensajes: number
  /** El paciente de Helios con ese teléfono, si ya lo es. */
  paciente: { id: string; nombre: string | null } | null
  conversion: ConversionDelInteresado | null
}

/** `admin_directorio_interesados()`: el más reciente primero, como lo manda la base. */
export function leerInteresados(raw: unknown): InteresadoDelDirectorio[] {
  return comoLista(raw).map((fila) => {
    const r = comoFila(fila)
    const p = filaONula(r.paciente)
    const c = filaONula(r.conversion)
    const primeraVez = texto(r.first_at)
    return {
      id: texto(r.lead_id),
      medicoId: texto(r.merchant_id),
      medico: texto(r.medico),
      telefono: texto(r.phone),
      primeraVez,
      ultimaVez: texto(r.last_at, primeraVez),
      // Quien está en la lista escribió al menos una vez.
      mensajes: Math.max(1, numero(r.messages)),
      paciente: p ? { id: texto(p.profile_id), nombre: textoONulo(p.nombre) } : null,
      conversion: c
        ? { ordenId: texto(c.charge_id), numero: numeroONulo(c.order_number), creadaEl: texto(c.created_at) }
        : null,
    }
  })
}

/** «Paciente · orden #1042», «Paciente» (sin número) o «Todavía no». */
export function rotuloDelInteresado(i: Pick<InteresadoDelDirectorio, 'conversion'>): string {
  if (!i.conversion) return 'Todavía no'
  return i.conversion.numero !== null ? `Paciente · orden #${i.conversion.numero}` : 'Paciente'
}

/** Busca por médico, teléfono (como se guarda o como se marca) o nombre del paciente. */
export function filtrarInteresados(
  interesados: readonly InteresadoDelDirectorio[],
  q?: string,
): InteresadoDelDirectorio[] {
  const palabras = normalizar(q ?? '')
    .split(' ')
    .filter(Boolean)
  if (palabras.length === 0) return [...interesados]
  return interesados.filter((i) => {
    const t = normalizar(
      [i.medico, i.telefono, i.telefono ? formatPhone(i.telefono) : null, i.paciente?.nombre]
        .filter(Boolean)
        .join(' '),
    )
    return palabras.every((p) => t.includes(p))
  })
}

// ── Editar una tarjeta ─────────────────────────────────────────────────────

/** Lo que se teclea en la ficha: todo texto, el WhatsApp como lo marca la gente. */
export type BorradorDeTarjeta = {
  nombre: string
  especialidad: string
  clave: ClaveDeEspecialidad
  /** En el orden en que se eligieron. */
  otrasClaves: ClaveDeEspecialidad[]
  /** Las escritas a mano: la ficha no las edita (se editan en el perfil del médico). */
  otrosNombres: string[]
  direccion: string
  ciudad: string
  whatsapp: string
  /** `''` con el usuario vacío: vuelve la red de la ficha. */
  red: RedSocial | ''
  usuarioDeRed: string
  /** Como lo escribe la gente («40», «42,50»). Vacío: la tarjeta no enseña precio. */
  precio: string
  moneda: Moneda
}

export function borradorDe(d: DatosDeTarjeta): BorradorDeTarjeta {
  return {
    nombre: d.nombre,
    especialidad: d.especialidad ?? '',
    clave: d.clave,
    otrasClaves: [...d.otrasClaves],
    otrosNombres: [...d.otrosNombres],
    direccion: d.direccion ?? '',
    ciudad: d.ciudad ?? '',
    whatsapp: d.whatsapp ? formatPhone(d.whatsapp) : '',
    red: d.red ?? '',
    usuarioDeRed: d.usuarioDeRed ?? '',
    precio: formatoMontoEditable(d.precio),
    moneda: d.moneda,
  }
}

/** El precio tecleado, o `null` si está vacío o no vale (`leerPrecioDeConsulta`). */
const precioTecleado = leerPrecioDeConsulta

/**
 * El WhatsApp tecleado en E.164, o `null` si no es un número venezolano de
 * diez cifras. Es la misma regla que `helios_normalize_ve_phone`.
 */
export function whatsappE164(tecleado: string): string | null {
  let d = tecleado.replace(/\D/g, '')
  if (/^58\d{10}$/.test(d)) d = d.slice(2)
  else if (/^0\d{10}$/.test(d)) d = d.slice(1)
  return /^\d{10}$/.test(d) ? `+58${d}` : null
}

/** Lo que verá el paciente con el borrador puesto. */
export function datosDelBorrador(b: BorradorDeTarjeta, ficha: DatosDeTarjeta): DatosDeTarjeta {
  const limpio = (t: string) => t.trim().replace(/\s+/g, ' ')
  const precio = precioTecleado(b.precio)
  return {
    nombre: limpio(b.nombre) || ficha.nombre,
    especialidad: limpio(b.especialidad) || ficha.especialidad,
    clave: b.clave,
    otrasClaves: otrasDelBorrador(b),
    otrosNombres: b.otrosNombres,
    direccion: limpio(b.direccion) || ficha.direccion,
    ciudad: limpio(b.ciudad) || ficha.ciudad,
    whatsapp: b.whatsapp.trim() ? whatsappE164(b.whatsapp) : ficha.whatsapp,
    red: b.red || ficha.red,
    usuarioDeRed: limpiarUsuarioDeRed(b.usuarioDeRed) || ficha.usuarioDeRed,
    precio,
    // Como la base: sin precio no hay moneda que recordar.
    moneda: precio === null ? 'USD' : b.moneda,
  }
}

export { MAXIMO_DE_OTRAS_ESPECIALIDADES }

/** Lo que se teclea como especialidad a mano, sin espacios de más. */
export function limpiarNombreDeEspecialidad(tecleado: string): string {
  return tecleado.trim().replace(/\s+/g, ' ')
}

/**
 * Por qué una especialidad escrita a mano no vale, o `null`. Las que ya están
 * en la lista cerrada se eligen allí (tienen filtro y página); las repetidas
 * (sin mayúsculas ni tildes) y la principal, tampoco. Es la regla de
 * `admin_medico_especialidades_guardar`.
 */
export function motivoDelNombreDeEspecialidad(
  tecleado: string,
  { principal, nombres }: { principal: ClaveDeEspecialidad; nombres: readonly string[] },
): string | null {
  const nombre = limpiarNombreDeEspecialidad(tecleado)
  if (nombre.length < 2) return 'Escribe al menos 2 letras.'
  if (nombre.length > 60) return 'No puede pasar de 60 caracteres.'
  if ([...nombre].some((c) => c === '<' || c === '>' || c.charCodeAt(0) < 32)) return 'Tiene caracteres que no se admiten.'
  const n = normalizar(nombre)
  const deLaLista = ESPECIALIDADES.find((e) => e.clave !== 'otra' && normalizar(e.nombre) === n)
  if (deLaLista) {
    return deLaLista.clave === principal ? 'Esa es la especialidad principal.' : 'Ya está en la lista: elígela allí.'
  }
  if (nombres.some((x) => normalizar(x) === n)) return 'Ya la tienes.'
  return null
}

/**
 * Las otras especialidades del borrador como las guarda la base: sin la
 * principal (si se elige como principal una de las otras, deja de contar
 * aparte), sin «otra» y sin repetir.
 */
export function otrasDelBorrador(b: Pick<BorradorDeTarjeta, 'clave' | 'otrasClaves'>): ClaveDeEspecialidad[] {
  return b.otrasClaves.filter((c, i) => c !== b.clave && c !== 'otra' && b.otrasClaves.indexOf(c) === i)
}

/** Por qué no se puede guardar el borrador, o `null`. */
export function motivoParaNoGuardar(b: BorradorDeTarjeta): string | null {
  const nombre = b.nombre.trim()
  if (nombre && (nombre.length < 3 || nombre.length > 120)) return 'El nombre debe tener entre 3 y 120 caracteres.'
  if (b.especialidad.trim().length > 120) return 'La especialidad no puede pasar de 120 caracteres.'
  if (otrasDelBorrador(b).length > MAXIMO_DE_OTRAS_ESPECIALIDADES) {
    return `Como mucho ${MAXIMO_DE_OTRAS_ESPECIALIDADES} especialidades además de la principal.`
  }
  if (b.direccion.trim().length > 300) return 'La dirección no puede pasar de 300 caracteres.'
  if (b.ciudad.trim().length > 80) return 'La ciudad no puede pasar de 80 caracteres.'
  if (b.whatsapp.trim() && !whatsappE164(b.whatsapp)) return 'El WhatsApp debe ser un número venezolano, como 0414-1234567.'
  const usuarioDeRed = limpiarUsuarioDeRed(b.usuarioDeRed)
  if (usuarioDeRed.length > 150) return 'El usuario de la red social no puede pasar de 150 caracteres.'
  if (usuarioDeRed && !b.red) return 'Elige qué red social es.'
  const redMala = motivoDelUsuarioDeRed(b.red, usuarioDeRed)
  if (redMala) return redMala
  if (b.precio.trim() && precioTecleado(b.precio) === null) return 'El precio de la consulta debe ser un monto entre 1 y 10.000.'
  return null
}

/**
 * Lo que cambió respecto a lo que se enseña hoy, en la forma que espera
 * `admin_directorio_guardar`. Un campo vacío va vacío: la base lo entiende
 * como «el de la ficha». Sin cambios, `null`.
 */
export function cambiosDelBorrador(
  b: BorradorDeTarjeta,
  actual: DatosDeTarjeta,
): Record<string, string | string[]> | null {
  const cambios: Record<string, string | string[]> = {}
  const limpio = (t: string) => t.trim().replace(/\s+/g, ' ')
  if (limpio(b.nombre) !== actual.nombre) cambios.name = limpio(b.nombre)
  if (limpio(b.especialidad) !== (actual.especialidad ?? '')) cambios.specialty = limpio(b.especialidad)
  if (b.clave !== actual.clave) cambios.specialty_key = b.clave
  const otras = otrasDelBorrador(b)
  // Contra las de hoy tal cual: si una pasa a principal, se manda la lista sin
  // ella, y no reaparece si luego la principal vuelve a ser la de antes.
  if (otras.join(',') !== actual.otrasClaves.join(',')) {
    cambios.other_specialty_keys = otras
  }
  if (limpio(b.direccion) !== (actual.direccion ?? '')) cambios.address = limpio(b.direccion)
  if (limpio(b.ciudad) !== (actual.ciudad ?? '')) cambios.city = limpio(b.ciudad)
  const wa = b.whatsapp.trim() ? (whatsappE164(b.whatsapp) ?? b.whatsapp.trim()) : ''
  if (wa !== (actual.whatsapp ?? '')) cambios.whatsapp = wa
  if (b.red !== (actual.red ?? '')) cambios.social_network = b.red
  const usuarioDeRed = limpiarUsuarioDeRed(b.usuarioDeRed)
  if (usuarioDeRed !== (actual.usuarioDeRed ?? '')) cambios.social_user = usuarioDeRed
  const precio = b.precio.trim() ? String(precioTecleado(b.precio) ?? b.precio.trim()) : ''
  if (precio !== (actual.precio === null ? '' : String(actual.precio))) cambios.consultation_price_cur = precio
  if (precio && b.moneda !== actual.moneda) cambios.consultation_currency = b.moneda
  return Object.keys(cambios).length > 0 ? cambios : null
}

/** Qué datos de la tarjeta no son los de la ficha: se marcan en la ficha. */
export function datosPropios(m: Pick<MedicoEnElDirectorio, 'tarjeta' | 'ficha'>): Array<keyof DatosDeTarjeta> {
  const igual = (a: unknown, b: unknown) =>
    Array.isArray(a) && Array.isArray(b) ? a.join(',') === b.join(',') : a === b
  return (Object.keys(m.tarjeta) as Array<keyof DatosDeTarjeta>).filter((k) => !igual(m.tarjeta[k], m.ficha[k]))
}

// ── Las cifras ─────────────────────────────────────────────────────────────

/**
 * Qué parte de un paso del embudo llega al siguiente: «25 %», o `null` sin
 * base. Puede pasar del 100 %: quien teclea el código a mano, o escribe
 * después de un clic que no cuenta (del equipo), entra sin clic.
 */
export function parteDe(parte: number, todo: number): string | null {
  if (todo <= 0) return null
  return `${Math.round((parte / todo) * 100)} %`
}

/** «12 % más», «3 menos»… frente a los 30 días anteriores, o `null` sin base. */
export function cambioFrenteAlAnterior(actual: number, anterior: number): { label: string; direction: 'up' | 'down' | 'flat' } | null {
  if (anterior === 0) return null
  const pct = Math.round(((actual - anterior) / anterior) * 100)
  if (pct === 0) return { label: 'igual', direction: 'flat' }
  return { label: `${Math.abs(pct)} % ${pct > 0 ? 'más' : 'menos'}`, direction: pct > 0 ? 'up' : 'down' }
}

// ── De dónde llegan los clics ──────────────────────────────────────────────

export type FilaDeOrigen = { clave: string; clics: number; visitantes: number | null }

export type OrigenesDelDirectorio = {
  dias: number
  /** Google, ChatGPT, Instagram, directo… del que más trae al que menos. */
  porFuente: FilaDeOrigen[]
  /** La página por la que entró la visita. */
  porEntrada: FilaDeOrigen[]
  /** La página donde se tocó el botón de WhatsApp. */
  porPagina: FilaDeOrigen[]
}

/** `admin_directorio_origenes()` (migración 20261030120000). */
export function leerOrigenes(raw: unknown): OrigenesDelDirectorio {
  const r = comoFila(raw)
  const lista = (v: unknown, campo: 'fuente' | 'pagina'): FilaDeOrigen[] =>
    comoLista(v).map((x) => {
      const f = comoFila(x)
      return { clave: texto(f[campo]), clics: numero(f.clics), visitantes: numeroONulo(f.visitantes) }
    })
  return {
    dias: numero(r.dias),
    porFuente: lista(r.por_fuente, 'fuente'),
    porEntrada: lista(r.por_entrada, 'pagina'),
    porPagina: lista(r.por_pagina, 'pagina'),
  }
}

/** Cómo se lee cada fuente en la pantalla. La que no está aquí, tal cual. */
const NOMBRE_DE_FUENTE: Record<string, string> = {
  google: 'Google',
  bing: 'Bing',
  chatgpt: 'ChatGPT',
  perplexity: 'Perplexity',
  gemini: 'Gemini',
  copilot: 'Copilot',
  duckduckgo: 'DuckDuckGo',
  yahoo: 'Yahoo',
  instagram: 'Instagram',
  facebook: 'Facebook',
  whatsapp: 'WhatsApp',
  tiktok: 'TikTok',
  x: 'X (Twitter)',
  linkedin: 'LinkedIn',
  directo: 'Directo (sin página de origen)',
  publicidad: 'Redes de anuncios',
  otro: 'Otra web',
  interno: 'Desde Helios',
  sin_dato: 'Sin dato (antes del 30/10/2026)',
}

export function nombreDeFuente(clave: string): string {
  return NOMBRE_DE_FUENTE[clave] ?? clave
}

/** Las fuentes que son buscadores (con IA o sin ella): las que mide el SEO. */
export const FUENTES_DE_BUSQUEDA = ['google', 'bing', 'chatgpt', 'perplexity', 'gemini', 'copilot', 'duckduckgo', 'yahoo'] as const
