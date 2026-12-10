import { sumarDias } from '@/components/kit/rango'
import { formatPhone } from '@/components/ui'
import type { Moneda } from '@/components/ui'
import { instanteDeCaracas } from '@/features/admin/agenda/agenda'
import { BANKS } from '@/features/admin/banks'
import {
  LETRAS_CEDULA,
  LETRAS_RIF,
  LETRAS_TITULAR,
  documentoParaEnviar,
  documentoValido,
  rifValido,
  tieneNumero,
} from '@/lib/documento'
import { comoFila, filaONula, numeroONulo, textoONulo } from '@/lib/json'
import { leerPrecioDeConsulta } from '@/lib/montos'

// ═══════════════════════════════════════════════════════════════════════════
// Las clínicas en Helios (contrato §2.5): el alta con sus datos médicos, la
// cuenta a la que se les paga, la comisión propia del personal y el desglose
// de lo que se les transfiere en consultas y comisiones.
//
// Módulo puro, probado en `clinicas.test.ts`; las llamadas, en `api.ts`.
// ═══════════════════════════════════════════════════════════════════════════

// ── El alta ────────────────────────────────────────────────────────────────

/**
 * Los datos del alta de una clínica: los del médico titular, los del
 * consultorio y a dónde se le paga. Son los mismos en el alta del equipo y en
 * la solicitud de la portada (`/afiliacion`), y la base los valida igual en
 * los dos sitios (`helios_datos_de_alta`).
 *
 * Los documentos van como los deja `CampoDocumento`: la letra pegada al
 * número (`V12345678`, `J123456789`).
 *
 * El pago: el titular con su cédula o RIF, y la transferencia (banco y cuenta
 * de 20 dígitos) y/o el Pago Móvil (banco y celular). La portada solo pide la
 * transferencia; el equipo pone una, otra o las dos.
 *
 * La red social es opcional, pero va entera: qué red es y el usuario o el
 * enlace. El título (Dr., Dra.…) es obligatorio desde 20261028130000: va
 * delante de su nombre en los mensajes a sus pacientes.
 */
export type AltaDeClinica = {
  /** Centro médico al que se afilia el especialista (`null` si es independiente). */
  medicalCenterId: string | null
  ownerName: string
  doctorTitle: TituloDelMedico | ''
  ownerDocument: string
  taxId: string
  specialty: string
  collegeNumber: string
  mppsNumber: string
  clinicName: string
  address: string
  phone: string
  /** Opcional: el que sale en el directorio. En blanco, sale `phone`. */
  contactPhone: string
  /**
   * Opcional: el precio mínimo de su consulta, como se escribe («40»,
   * «42,50»). Con él nace su ficha del directorio, oculta, ya con el precio.
   */
  consultationPrice: string
  consultationCurrency: Moneda
  email: string
  socialNetwork: RedSocial | ''
  socialUser: string
  accountHolder: string
  holderDocument: string
  bank: string
  accountNumber: string
  pagoMovilBank: string
  pagoMovilPhone: string
}

/** Quién llena el alta: el equipo (transferencia y/o Pago Móvil) o el médico en la portada (solo transferencia). */
export type ModoDeAlta = 'equipo' | 'portada'

/**
 * El título delante del nombre del médico (`merchants.doctor_title`): los
 * de `helios_titulos_del_medico()`. «Od.» es para odontólogos.
 */
export type TituloDelMedico = 'Dr.' | 'Dra.' | 'Lcdo.' | 'Lcda.' | 'Od.'

export const TITULOS_DEL_MEDICO: TituloDelMedico[] = ['Dr.', 'Dra.', 'Lcdo.', 'Lcda.', 'Od.']

export function comoTitulo(v: unknown): TituloDelMedico | null {
  return TITULOS_DEL_MEDICO.find((t) => t === v) ?? null
}

const MINUSCULAS = new Set(['de', 'del', 'y', 'da', 'das', 'do', 'dos'])
/** Solo detrás de «de»: «María de la Luz», pero «Peña La Grave». */
const MINUSCULAS_TRAS_DE = new Set(['la', 'las', 'los'])

/** Mayúscula inicial, también tras un guion o un apóstrofo («Ziri-Castro»), como `initcap`. */
function conMayusculaInicial(palabra: string): string {
  return palabra.toLowerCase().replace(/(^|[^\p{L}\p{N}])(\p{L})/gu, (_, antes: string, letra: string) => antes + letra.toUpperCase())
}

/**
 * El nombre del titular como lo leen sus pacientes (lo mismo que
 * `helios_person_name_text` en la base, que además lo guarda así): cada
 * palabra con mayúscula inicial, las partículas («de», «del», «da», «dos»…)
 * en minúscula y sin un «Dr.» escrito delante.
 */
export function nombreComoLoLeen(nombre: string): string {
  const palabras = nombre
    .trim()
    .replace(/^((dra|dr|lcda|lcdo|licda|licdo)\.?|od\.)\s+/i, '')
    .split(/\s+/)
    .filter(Boolean)
  return palabras
    .map((w, i) => {
      const baja = w.toLowerCase()
      const particula = i > 0 && (MINUSCULAS.has(baja) || (MINUSCULAS_TRAS_DE.has(baja) && palabras[i - 1].toLowerCase() === 'de'))
      return particula ? baja : conMayusculaInicial(w)
    })
    .join(' ')
}

/**
 * Una especialidad escrita a mano, presentable (lo mismo que
 * `helios_directorio_texto`): «UROLOGO» → «Urologo», «medicina interna.» →
 * «Medicina interna».
 */
function especialidadLegible(texto: string): string {
  const t = texto.trim().replace(/[\s,;.\-/]+$/, '')
  if (!t) return ''
  const cuerpo = t === t.toUpperCase() ? t.slice(1).toLowerCase() : t.slice(1)
  return t.charAt(0).toUpperCase() + cuerpo
}

/**
 * Los datos del médico para pasárselos a un interesado (WhatsApp, correo):
 * su nombre con el título, y debajo la especialidad, el teléfono y la
 * dirección, cada uno en su línea. Lo que no tiene, no sale. El nombre va
 * entre asteriscos: WhatsApp lo pone en negrita.
 */
export function fichaParaCompartir(m: {
  /** «Dra. Nadia Andi Khabbaze Alfaro» (`helios_doctor_name`). */
  nombre: string
  especialidad: string | null
  /** E.164, como se guarda. */
  telefono: string | null
  direccion: string | null
  ciudad: string | null
}): string {
  const direccion = (m.direccion ?? '').trim()
  const ciudad = (m.ciudad ?? '').trim()
  // La ciudad, si la dirección no la dice ya.
  const lugar =
    direccion && ciudad && !direccion.toLowerCase().includes(ciudad.toLowerCase())
      ? `${direccion.replace(/[\s,.]+$/, '')}, ${ciudad}`
      : direccion || ciudad
  const especialidad = especialidadLegible(m.especialidad ?? '')
  const telefono = m.telefono ? formatPhone(m.telefono) : ''
  return [
    `*${m.nombre.trim()}*`,
    especialidad && `Especialidad: ${especialidad}`,
    telefono && `Teléfono: ${telefono}`,
    lugar && `Dirección: ${lugar}`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Cómo lo nombran sus pacientes: «Dra. Ana María Pérez», o el nombre solo. */
export function comoLoNombran(titulo: TituloDelMedico | '' | null, nombre: string): string {
  return [titulo, nombreComoLoLeen(nombre)].filter(Boolean).join(' ')
}

/** Las redes que se pueden elegir en el alta: las mismas que `helios_redes_sociales()` en la base. */
export const REDES_SOCIALES = [
  { value: 'instagram', label: 'Instagram' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'x', label: 'X (Twitter)' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'otra', label: 'Otra' },
] as const

export type RedSocial = (typeof REDES_SOCIALES)[number]['value']

/**
 * El usuario o enlace sin ningún espacio, también los invisibles que deja el
 * copiar y pegar: «@ draperez» → «@draperez». Ninguno de los dos lleva. Es lo
 * mismo que `helios_usuario_de_red` en la base (20261106230000), que lo aplica
 * a todo lo que se guarda.
 */
export function limpiarUsuarioDeRed(escrito: string): string {
  return escrito.replace(/[\s\u200B-\u200D\u2060\uFEFF]+/g, '')
}

export type FormaDelUsuarioDeRed = { tipo: 'enlace'; url: URL } | { tipo: 'usuario'; usuario: string }

/**
 * Qué escribió el médico: un enlace («instagram.com/draperez», siempre se
 * tratará como https) o un usuario («@draperez»), o `null` si con eso no se
 * puede llegar a su perfil. Un usuario suelto en «Otra» no se sabe adónde
 * lleva. Es la regla de `helios_red_social_tiene_enlace` en la base.
 */
export function formaDelUsuarioDeRed(red: RedSocial | '' | null, escrito: string): FormaDelUsuarioDeRed | null {
  const usuario = limpiarUsuarioDeRed(escrito).replace(/^@/, '')
  if (!usuario) return null
  const comoEnlace = usuario.replace(/^https?:\/\//i, '')
  if (/^[\w-]+(\.[\w-]+)+\/\S*$/.test(comoEnlace)) {
    try {
      return { tipo: 'enlace', url: new URL(`https://${comoEnlace}`) }
    } catch {
      return null
    }
  }
  if (red === 'otra') return null
  return /^[\w.-]{1,100}$/.test(usuario) ? { tipo: 'usuario', usuario } : null
}

/**
 * Por qué ese usuario no se puede guardar, o `null`. Lo que se anota tiene
 * que salir en la tarjeta: sin enlace no saldría nunca.
 */
export function motivoDelUsuarioDeRed(red: RedSocial | '' | null, escrito: string): string | null {
  if (!limpiarUsuarioDeRed(escrito) || formaDelUsuarioDeRed(red, escrito)) return null
  return red === 'otra'
    ? 'Pega el enlace a tu perfil en esa red.'
    : 'Revisa la red social: escribe tu usuario, como @draperez, o el enlace a tu perfil.'
}

function comoRedSocial(v: string): RedSocial | '' {
  return REDES_SOCIALES.find((r) => r.value === v)?.value ?? ''
}

export const ALTA_VACIA: AltaDeClinica = {
  medicalCenterId: null,
  ownerName: '',
  doctorTitle: '',
  ownerDocument: '',
  taxId: '',
  specialty: '',
  collegeNumber: '',
  mppsNumber: '',
  clinicName: '',
  address: '',
  phone: '',
  contactPhone: '',
  consultationPrice: '',
  consultationCurrency: 'USD',
  email: '',
  socialNetwork: '',
  socialUser: '',
  accountHolder: '',
  holderDocument: '',
  bank: '',
  accountNumber: '',
  pagoMovilBank: '',
  pagoMovilPhone: '',
}

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/** Si un texto parece un correo. */
export function pareceCorreo(valor: string): boolean {
  return CORREO.test(valor.trim())
}

/** Un teléfono venezolano (fijo o móvil) a E.164, o `null` si no lo parece. */
export function telefonoAE164(valor: string): string | null {
  const digitos = valor.replace(/\D/g, '')
  const nacional = digitos.startsWith('58') ? digitos.slice(2) : digitos.replace(/^0/, '')
  return /^\d{10}$/.test(nacional) ? `+58${nacional}` : null
}

/** Un celular venezolano (el Pago Móvil solo va a celulares) a E.164, o `null`. */
export function celularAE164(valor: string): string | null {
  const e164 = telefonoAE164(valor)
  return e164 && /^\+58(412|414|416|422|424|426)\d{7}$/.test(e164) ? e164 : null
}

/** Un teléfono guardado en E.164, como se escribe en Venezuela: `0414 1234567`. */
export function telefonoLocal(e164: string | null): string {
  if (!e164) return ''
  const d = e164.replace(/^\+58/, '')
  return /^\d{10}$/.test(d) ? `0${d.slice(0, 3)} ${d.slice(3)}` : e164
}

/** El número de cuenta, solo dígitos y como mucho 20. */
export function digitosDeCuenta(valor: string): string {
  return valor.replace(/\D/g, '').slice(0, 20)
}

/**
 * Si la cuenta no es del banco elegido, por qué: los 4 primeros dígitos de
 * una cuenta venezolana son el código de su banco.
 */
export function cuentaDeOtroBanco(banco: string, cuenta: string): string | null {
  const b = BANKS.find((x) => x.name === banco)
  const d = digitosDeCuenta(cuenta)
  if (!b || d.length < 4 || d.startsWith(b.code)) return null
  return `Esa cuenta no es de ${b.name}: las de ese banco empiezan por ${b.code}.`
}

/** Qué falta o está mal en el alta, o `null` si se puede mandar. */
export function motivoDeAlta(a: AltaDeClinica, modo: ModoDeAlta = 'equipo'): string | null {
  const enCentro = modo === 'equipo' && !!a.medicalCenterId?.trim()

  if (a.ownerName.trim().length < 3) return 'Falta el nombre completo.'
  if (!a.doctorTitle) return 'Falta el título que verán sus pacientes: Dr., Dra., Lcdo., Lcda. u Od.'
  if (!documentoValido(a.ownerDocument, LETRAS_CEDULA)) {
    return 'Falta la cédula o el pasaporte: elige V, E o P y escribe solo los números.'
  }
  if (tieneNumero(a.taxId, LETRAS_RIF) && !rifValido(a.taxId)) return 'El RIF lleva 8 o 9 números después de la letra.'
  if (!a.specialty.trim()) return 'Falta la especialidad.'
  if (enCentro) {
    if (a.clinicName.trim() !== '' && a.clinicName.trim().length < 2) {
      return 'El nombre del consultorio debe tener al menos 2 caracteres.'
    }
    if (a.address.trim() !== '' && a.address.trim().length < 5) {
      return 'La dirección del consultorio debe tener al menos 5 caracteres.'
    }
  } else {
    if (a.clinicName.trim().length < 2) return 'Falta el nombre del consultorio o centro médico.'
    if (a.address.trim().length < 5) return 'Falta la dirección del consultorio.'
  }
  if (!telefonoAE164(a.phone)) return 'El teléfono no parece venezolano: 0212 5551234 o 0414 1234567.'
  if (!enCentro && a.contactPhone.trim() && !telefonoAE164(a.contactPhone)) {
    return 'El teléfono de contacto no parece venezolano: 0212 5551234 o 0414 1234567.'
  }
  if (a.consultationPrice.trim() && leerPrecioDeConsulta(a.consultationPrice) === null) {
    return 'El precio de la consulta debe ser un monto entre 1 y 10.000.'
  }
  if (!pareceCorreo(a.email)) return 'El correo no parece un correo.'

  const usuario = limpiarUsuarioDeRed(a.socialUser)
  if (usuario && !a.socialNetwork) return 'Elige qué red social es.'
  if (a.socialNetwork && !usuario) return 'Escribe el usuario o el enlace de la red social.'
  if (usuario.length > 150) return 'El usuario o el enlace de la red social es demasiado largo.'
  const redMala = motivoDelUsuarioDeRed(a.socialNetwork, usuario)
  if (redMala) return redMala

  if (enCentro) return null

  if (a.accountHolder.trim().length < 3) return 'Falta el titular de la cuenta.'
  if (!documentoValido(a.holderDocument, LETRAS_TITULAR)) return 'Falta la cédula o el RIF del titular.'

  const cuenta = digitosDeCuenta(a.accountNumber)
  const conCuenta = cuenta !== ''
  if (modo === 'portada' && !conCuenta) return 'Falta el número de cuenta.'
  if (conCuenta) {
    if (!a.bank) return 'Elige el banco de la cuenta.'
    if (cuenta.length !== 20) return 'El número de cuenta tiene 20 dígitos.'
    const otro = cuentaDeOtroBanco(a.bank, cuenta)
    if (otro) return otro
  }

  const conPagoMovil = modo === 'equipo' && a.pagoMovilPhone.trim() !== ''
  if (conPagoMovil) {
    if (!a.pagoMovilBank) return 'Elige el banco del Pago Móvil.'
    if (!celularAE164(a.pagoMovilPhone)) return 'El teléfono del Pago Móvil tiene que ser un celular: 0414 1234567.'
  }
  if (!conCuenta && !conPagoMovil) return 'Pon la transferencia, el Pago Móvil o los dos.'
  return null
}

/** Lo que se manda a la base: el `p` de `admin_create_clinic` y de la solicitud. */
export function datosDeAlta(a: AltaDeClinica, modo: ModoDeAlta = 'equipo'): Record<string, string> {
  const enCentro = modo === 'equipo' && !!a.medicalCenterId?.trim()
  const cuenta = digitosDeCuenta(a.accountNumber)
  const pagoMovil = modo === 'equipo' && a.pagoMovilPhone.trim() !== ''
  const precio = modo === 'equipo' ? leerPrecioDeConsulta(a.consultationPrice) : null
  return {
    owner_name: a.ownerName.trim(),
    doctor_title: a.doctorTitle,
    owner_document: documentoParaEnviar(a.ownerDocument, LETRAS_CEDULA),
    tax_id: documentoParaEnviar(a.taxId, LETRAS_RIF),
    specialty: a.specialty.trim(),
    college_number: a.collegeNumber.trim(),
    mpps_number: a.mppsNumber.trim(),
    clinic_name: a.clinicName.trim(),
    address: a.address.trim(),
    phone: a.phone.trim(),
    email: a.email.trim().toLowerCase(),
    social_network: a.socialNetwork,
    social_user: limpiarUsuarioDeRed(a.socialUser),
    // Si pertenece a un centro médico, hereda su cuenta y su teléfono de
    // contacto: no se mandan campos de pago ni `contact_phone`.
    ...(enCentro
      ? { medical_center_id: a.medicalCenterId!.trim() }
      : {
          account_holder: a.accountHolder.trim(),
          holder_document: documentoParaEnviar(a.holderDocument, LETRAS_TITULAR),
          bank: cuenta ? a.bank : '',
          account_number: cuenta,
          // La portada no manda Pago Móvil, teléfono de contacto ni precio: los pone el equipo.
          ...(modo === 'equipo'
            ? {
                contact_phone: a.contactPhone.trim(),
                pago_movil_bank: pagoMovil ? a.pagoMovilBank : '',
                pago_movil_phone: a.pagoMovilPhone.trim(),
              }
            : {}),
        }),
    // Sin precio no va nada: la clínica nace sin ficha del directorio.
    ...(precio !== null ? { consultation_price_cur: String(precio), consultation_currency: a.consultationCurrency } : {}),
  }
}

// ── La capacitación presencial ─────────────────────────────────────────────

/**
 * El día y la hora que pide el médico en la portada para su capacitación
 * presencial, en Caracas. Opcional: los dos vacíos es «sin capacitación».
 */
export type Capacitacion = { dia: string; hora: string }

export const SIN_CAPACITACION: Capacitacion = { dia: '', hora: '' }

/** Hasta cuántos días adelante se puede pedir (lo mismo que la base). */
export const CAPACITACION_HASTA_DIAS = 90

/** Qué falta o está mal en la capacitación, o `null`. `hoy` es el día de Caracas. */
export function motivoDeCapacitacion(c: Capacitacion, hoy: string): string | null {
  if (!c.dia && !c.hora) return null
  if (!c.dia || !c.hora) return 'Pon el día y la hora de la capacitación.'
  if (c.dia <= hoy) return 'La capacitación tiene que ser de mañana en adelante.'
  if (c.dia > sumarDias(hoy, CAPACITACION_HASTA_DIAS)) return 'La capacitación tiene que ser en los próximos 90 días.'
  return null
}

/** El `training_at` de la solicitud, o `null` sin capacitación. */
export function capacitacionParaEnviar(c: Capacitacion): string | null {
  return c.dia && c.hora ? instanteDeCaracas(c.dia, c.hora) : null
}

// ── Las solicitudes de afiliación ──────────────────────────────────────────

export type EstadoSolicitud = 'pending' | 'approved' | 'rejected'

export type SolicitudDeAfiliacion = {
  id: string
  status: EstadoSolicitud
  /** Los datos tal cual los mandó el médico (ya normalizados por la base). */
  alta: AltaDeClinica
  /** La capacitación presencial que pidió (instante ISO), o `null`. */
  capacitacion: string | null
  createdAt: string
  merchantId: string | null
  reviewedAt: string | null
  reviewedByName: string | null
  rejectReason: string | null
}

/** Una fila de `admin_merchant_applications`. */
export function leerSolicitud(raw: unknown): SolicitudDeAfiliacion {
  const r = comoFila(raw)
  const t = (v: unknown) => textoONulo(v) ?? ''
  const estado = textoONulo(r.status)
  return {
    id: t(r.id),
    status: estado === 'approved' || estado === 'rejected' ? estado : 'pending',
    alta: {
      medicalCenterId: null,
      ownerName: t(r.owner_name),
      doctorTitle: comoTitulo(r.doctor_title) ?? '',
      ownerDocument: t(r.owner_document),
      taxId: documentoParaEnviar(t(r.tax_id), LETRAS_RIF),
      specialty: t(r.specialty),
      collegeNumber: t(r.college_number),
      mppsNumber: t(r.mpps_number),
      clinicName: t(r.clinic_name),
      address: t(r.address),
      // La base los guarda en E.164; el formulario los enseña como se escriben.
      phone: telefonoLocal(textoONulo(r.phone)),
      // La solicitud no los trae: los añade el equipo al revisarla.
      contactPhone: '',
      consultationPrice: '',
      consultationCurrency: 'USD',
      email: t(r.email),
      socialNetwork: comoRedSocial(t(r.social_network)),
      socialUser: t(r.social_user),
      accountHolder: t(r.account_holder),
      // La base guarda el RIF con guion (`J-123456789`); el campo, pegado.
      holderDocument: documentoParaEnviar(t(r.holder_document), LETRAS_TITULAR),
      bank: t(r.bank),
      accountNumber: t(r.account_number),
      pagoMovilBank: t(r.pago_movil_bank),
      pagoMovilPhone: telefonoLocal(textoONulo(r.pago_movil_phone)),
    },
    capacitacion: textoONulo(r.training_at),
    createdAt: t(r.created_at),
    merchantId: textoONulo(r.merchant_id),
    reviewedAt: textoONulo(r.reviewed_at),
    reviewedByName: textoONulo(r.reviewed_by_name),
    rejectReason: textoONulo(r.reject_reason),
  }
}

/**
 * Lo que el equipo cambió de una solicitud antes de aprobarla: solo esas
 * claves van a `admin_approve_merchant_application`. Sin cambios, `null`.
 */
export function correccionesDeSolicitud(antes: AltaDeClinica, despues: AltaDeClinica): Record<string, string> | null {
  const a = datosDeAlta(antes)
  const d = datosDeAlta(despues)
  const cambios = Object.fromEntries(Object.entries(d).filter(([k, v]) => a[k] !== v))
  return Object.keys(cambios).length > 0 ? cambios : null
}

// ── La cuenta de pago de la clínica ────────────────────────────────────────

export type CuentaDePagoDeClinica = {
  bank: string | null
  accountHolder: string | null
  holderDocument: string | null
  accountNumber: string | null
  pagoMovilPhone: string | null
  pagoMovilBank: string | null
  updatedAt: string | null
  updatedByName: string | null
  /** Si la cuenta se hereda del centro médico al que pertenece el especialista. */
  fromCenter: boolean
  medicalCenterId: string | null
  medicalCenterName: string | null
}

/** Los campos bancarios que se copian o editan (de una clínica o de un centro). */
export type DatosDeCuentaBancaria = Pick<
  CuentaDePagoDeClinica,
  'bank' | 'accountHolder' | 'holderDocument' | 'accountNumber' | 'pagoMovilPhone' | 'pagoMovilBank'
>

/** `admin_merchant_payout_account`. `null` si la clínica todavía no tiene. */
export function leerCuentaDePago(raw: unknown): CuentaDePagoDeClinica | null {
  const r = filaONula(raw)
  if (!r) return null
  const cuenta: CuentaDePagoDeClinica = {
    bank: textoONulo(r.bank),
    accountHolder: textoONulo(r.account_holder),
    holderDocument: textoONulo(r.holder_document),
    accountNumber: textoONulo(r.account_number),
    pagoMovilPhone: textoONulo(r.pago_movil_phone),
    pagoMovilBank: textoONulo(r.pago_movil_bank),
    updatedAt: textoONulo(r.updated_at),
    updatedByName: textoONulo(r.updated_by_name),
    fromCenter: r.from_center === true,
    medicalCenterId: textoONulo(r.medical_center_id),
    medicalCenterName: textoONulo(r.medical_center_name),
  }
  const vacia = !cuenta.accountNumber && !cuenta.pagoMovilPhone && !cuenta.accountHolder
  return vacia ? null : cuenta
}

export type BorradorDeCuenta = {
  bank: string
  accountHolder: string
  holderDocument: string
  accountNumber: string
  pagoMovilPhone: string
  pagoMovilBank: string
}

export function borradorDeCuenta(c: DatosDeCuentaBancaria | null): BorradorDeCuenta {
  return {
    bank: c?.bank ?? '',
    accountHolder: c?.accountHolder ?? '',
    holderDocument: c?.holderDocument ?? '',
    accountNumber: c?.accountNumber ?? '',
    pagoMovilPhone: c?.pagoMovilPhone ?? '',
    pagoMovilBank: c?.pagoMovilBank ?? '',
  }
}

/** Una cédula o un RIF: `V12345678`, `J-12345678-9`… a mayúsculas y sin guiones. */
export function normalizarDocumento(valor: string): string | null {
  const v = valor.trim().toUpperCase().replace(/[\s.-]/g, '')
  return /^[VEJGP]\d{6,10}$/.test(v) ? v : null
}

export type CambioDeCuenta = { ok: true; payload: Record<string, string | null> } | { ok: false; motivo: string }

/**
 * Lo que se manda a `admin_set_merchant_payout_account`, o por qué no. Hace
 * falta el titular con su documento y al menos una forma de pagarle: la
 * cuenta de 20 dígitos (con su banco) o el Pago Móvil (con su banco).
 */
export function cambioDeCuenta(b: BorradorDeCuenta): CambioDeCuenta {
  if (b.accountHolder.trim().length < 3) return { ok: false, motivo: 'Falta el titular.' }
  const documento = normalizarDocumento(b.holderDocument)
  if (!documento) return { ok: false, motivo: 'El documento del titular es una cédula o un RIF: V12345678 o J123456789.' }

  const numeroDeCuenta = b.accountNumber.replace(/\D/g, '')
  const conCuenta = numeroDeCuenta !== ''
  const conPagoMovil = b.pagoMovilPhone.trim() !== ''
  if (!conCuenta && !conPagoMovil) return { ok: false, motivo: 'Pon la cuenta bancaria, el Pago Móvil o los dos.' }

  if (conCuenta) {
    if (numeroDeCuenta.length !== 20) return { ok: false, motivo: 'La cuenta bancaria tiene 20 dígitos.' }
    if (!b.bank.trim()) return { ok: false, motivo: 'Falta el banco de la cuenta.' }
  }
  let telefono: string | null = null
  if (conPagoMovil) {
    telefono = telefonoAE164(b.pagoMovilPhone)
    if (!telefono) return { ok: false, motivo: 'El teléfono del Pago Móvil no parece venezolano.' }
    if (!b.pagoMovilBank.trim()) return { ok: false, motivo: 'Falta el banco del Pago Móvil.' }
  }

  return {
    ok: true,
    payload: {
      bank: conCuenta ? b.bank.trim() : null,
      account_holder: b.accountHolder.trim(),
      holder_document: documento,
      account_number: conCuenta ? numeroDeCuenta : null,
      pago_movil_phone: telefono,
      pago_movil_bank: conPagoMovil ? b.pagoMovilBank.trim() : null,
    },
  }
}

/** La cuenta de 20 dígitos en bloques de 4, para leerla sin perderse. */
export function formatoCuenta(numeroDeCuenta: string): string {
  const d = numeroDeCuenta.replace(/\D/g, '')
  return d.replace(/(\d{4})(?=\d)/g, '$1 ')
}

/**
 * Las líneas que se copian para hacer la transferencia, cada una con su
 * rótulo y su valor tal cual lo pide el banco (sin espacios en la cuenta).
 */
export function lineasParaCopiar(c: DatosDeCuentaBancaria): Array<{ rotulo: string; valor: string }> {
  const lineas: Array<{ rotulo: string; valor: string | null }> = [
    { rotulo: 'Titular', valor: c.accountHolder },
    { rotulo: 'Cédula o RIF', valor: c.holderDocument },
    { rotulo: 'Banco', valor: c.bank },
    { rotulo: 'Cuenta', valor: c.accountNumber },
    { rotulo: 'Pago Móvil', valor: c.pagoMovilPhone ? c.pagoMovilPhone.replace(/^\+58/, '0') : null },
    { rotulo: 'Banco del Pago Móvil', valor: c.pagoMovilBank },
  ]
  return lineas.filter((l): l is { rotulo: string; valor: string } => l.valor !== null)
}

/** Todo en un solo texto, para pegarlo en el banco o en un chat. */
export function textoParaCopiar(c: DatosDeCuentaBancaria): string {
  return lineasParaCopiar(c)
    .map((l) => `${l.rotulo}: ${l.valor}`)
    .join('\n')
}

// ── Consultas y comisiones ─────────────────────────────────────────────────

export type ConsultasYComisiones = { consultasUsd: number; comisionesUsd: number }

/**
 * Lo que se le paga a una clínica, partido en lo de las consultas y lo de
 * las comisiones de su personal (`reason = 'staff_commission'`).
 */
export function partirPorMotivo(
  lineas: ReadonlyArray<{ reason: string; amountUsd: number }>,
): ConsultasYComisiones {
  let consultas = 0
  let comisiones = 0
  for (const l of lineas) {
    if (l.reason === 'staff_commission') comisiones += l.amountUsd
    else consultas += l.amountUsd
  }
  return { consultasUsd: Math.round(consultas * 100) / 100, comisionesUsd: Math.round(comisiones * 100) / 100 }
}

/**
 * Los totales partidos que manda la base (`consultas_usd`, `comisiones_usd`).
 * Si no los manda, se parten las líneas; si tampoco hay líneas, `null`.
 */
export function leerConsultasYComisiones(
  raw: unknown,
  lineas?: ReadonlyArray<{ reason: string; amountUsd: number }>,
): ConsultasYComisiones | null {
  const r = comoFila(raw)
  const consultas = numeroONulo(r.consultas_usd)
  const comisiones = numeroONulo(r.comisiones_usd)
  if (consultas !== null || comisiones !== null) {
    return { consultasUsd: consultas ?? 0, comisionesUsd: comisiones ?? 0 }
  }
  return lineas && lineas.length > 0 ? partirPorMotivo(lineas) : null
}

// ── La comisión del personal de una clínica ────────────────────────────────

/** `null` en la clínica = usa el parámetro global. */
export function comisionEfectiva(propia: number | null, global: number | null): number | null {
  return propia ?? global
}

export function leerComisionPropia(terms: unknown): number | null {
  return numeroONulo(comoFila(terms).staff_commission_usd)
}

