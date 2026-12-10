import {
  REDES_SOCIALES,
  celularAE164,
  comoTitulo,
  cuentaDeOtroBanco,
  digitosDeCuenta,
  limpiarUsuarioDeRed,
  motivoDelUsuarioDeRed,
  pareceCorreo,
  telefonoAE164,
  telefonoLocal,
} from '@/features/admin/clinicas/clinicas'
import type { RedSocial, TituloDelMedico } from '@/features/admin/clinicas/clinicas'
import { normalizarTexto } from '@/features/admin/directorio/locales'
import type { EstadoLocal } from '@/features/admin/estados'
import type { MerchantRole } from '@/features/auth/session'
import { unoDe } from '@/lib/busqueda'
import {
  LETRAS_RIF,
  LETRAS_TITULAR,
  documentoParaEnviar,
  documentoValido,
  rifValido,
  tieneNumero,
} from '@/lib/documento'
import { booleano, comoFila, comoLista, filaONula, numero, numeroONulo, texto, textoONulo } from '@/lib/json'

// ═══════════════════════════════════════════════════════════════════════════
// Los centros médicos en Helios: lectura de respuestas de la base, validación
// del alta y edición del perfil, búsqueda en la lista y roles de su personal.
//
// Módulo puro, probado en `centros.test.ts`; las llamadas RPC, en `api.ts`.
// ═══════════════════════════════════════════════════════════════════════════

export type EstadoCentro = EstadoLocal

const ESTADOS: ReadonlyArray<EstadoCentro> = ['active', 'paused', 'terminated']

function leerRedSocial(v: unknown): RedSocial | null {
  return REDES_SOCIALES.find((r) => r.value === v)?.value ?? null
}

function leerRolCentro(v: unknown): MerchantRole {
  return v === 'cajero' ? 'cajero' : 'gerente'
}

function soloAlfanumerico(v: string): string {
  return normalizarTexto(v).replace(/[^a-z0-9]/g, '')
}

// ── Filas y detalle ────────────────────────────────────────────────────────

export type CentroMedicoRow = {
  id: string
  name: string
  legalName: string | null
  taxId: string | null
  status: EstadoCentro
  isTest: boolean
  phone: string
  email: string | null
  address: string
  city: string | null
  logoUrl: string | null
  socialNetwork: RedSocial | null
  socialUser: string | null
  doctorsCount: number
  activeDoctorsCount: number
  staffCount: number
  sales30d: number
  /** `null` para el capacitador (no ve dinero). */
  financed30d: number | null
  /** `null` para el capacitador (no ve dinero). */
  pendingUsd: number | null
  createdAt: string
}

export type CentroMedicoInfo = {
  id: string
  name: string
  legalName: string | null
  taxId: string | null
  status: EstadoCentro
  isTest: boolean
  phone: string
  email: string | null
  address: string
  city: string | null
  logoUrl: string | null
  socialNetwork: RedSocial | null
  socialUser: string | null
  createdAt: string
  updatedAt: string | null
}

export type CuentaDePagoDeCentro = {
  medicalCenterId: string
  bank: string | null
  accountHolder: string | null
  holderDocument: string | null
  accountNumber: string | null
  pagoMovilPhone: string | null
  pagoMovilBank: string | null
  updatedAt: string | null
  updatedByName: string | null
}

export type EspecialistaDelCentro = {
  id: string
  name: string
  ownerName: string | null
  doctorTitle: TituloDelMedico | null
  specialty: string | null
  status: EstadoCentro
  phone: string | null
  email: string | null
  isTest: boolean
  sales30d: number
  financed30d: number | null
  pendingUsd: number | null
  hasAccess: boolean
  hasBot: boolean
}

export type ResumenPersonalCentro = {
  userId: string
  name: string
  email: string | null
  role: MerchantRole
  soloRegistra: boolean
  createdAt: string
}

export type EstadisticasDelCentro = {
  sales7d: number
  financed7d: number
  sales30d: number
  financed30d: number
  sales90d: number
  financed90d: number
}

export type DetalleDeCentroMedico = {
  center: CentroMedicoInfo
  /** `null` para el capacitador o si todavía no tiene cuenta cargada. */
  payoutAccount: CuentaDePagoDeCentro | null
  doctors: EspecialistaDelCentro[]
  staff: ResumenPersonalCentro[]
  /** `null` para el capacitador. */
  pendingUsd: number | null
  /** `null` para el capacitador. */
  stats: EstadisticasDelCentro | null
}

export type PersonalDelCentro = {
  userId: string
  fullName: string
  email: string | null
  role: MerchantRole
  soloRegistra: boolean
  isActive: boolean
  isSelf: boolean
  createdAt: string
}

export type ResultadoBienvenidaCentro = {
  ok: boolean
  sent: boolean
  reason: string | null
  status: 'enviado' | 'sin_configurar' | 'fallido'
}

export type ResultadoAsignarCentro = {
  ok: boolean
  medicalCenterId: string | null
  medicalCenterName: string | null
  hasOwnPayoutAccount: boolean
}

export function leerCentroRow(raw: unknown): CentroMedicoRow {
  const r = comoFila(raw)
  return {
    id: texto(r.id),
    name: texto(r.name),
    legalName: textoONulo(r.legal_name),
    taxId: textoONulo(r.tax_id),
    status: unoDe(ESTADOS, r.status) ?? 'active',
    isTest: booleano(r.is_test),
    phone: texto(r.phone),
    email: textoONulo(r.email),
    address: texto(r.address),
    city: textoONulo(r.city),
    logoUrl: textoONulo(r.logo_url),
    socialNetwork: leerRedSocial(r.social_network),
    socialUser: textoONulo(r.social_user),
    doctorsCount: numero(r.doctors_count),
    activeDoctorsCount: numero(r.active_doctors_count),
    staffCount: numero(r.staff_count),
    sales30d: numero(r.sales_30d),
    financed30d: numeroONulo(r.financed_30d),
    pendingUsd: numeroONulo(r.pending_usd),
    createdAt: texto(r.created_at),
  }
}

export function leerCentros(raw: unknown): CentroMedicoRow[] {
  return comoLista(raw).map(leerCentroRow)
}

export function leerCuentaDePagoCentro(raw: unknown): CuentaDePagoDeCentro | null {
  const r = filaONula(raw)
  if (!r) return null
  const cuenta: CuentaDePagoDeCentro = {
    medicalCenterId: texto(r.medical_center_id),
    bank: textoONulo(r.bank),
    accountHolder: textoONulo(r.account_holder),
    holderDocument: textoONulo(r.holder_document),
    accountNumber: textoONulo(r.account_number),
    pagoMovilPhone: textoONulo(r.pago_movil_phone),
    pagoMovilBank: textoONulo(r.pago_movil_bank),
    updatedAt: textoONulo(r.updated_at),
    updatedByName: textoONulo(r.updated_by_name),
  }
  const vacia = !cuenta.accountNumber && !cuenta.pagoMovilPhone && !cuenta.accountHolder
  return vacia ? null : cuenta
}

export function leerDetalleCentro(raw: unknown): DetalleDeCentroMedico {
  const r = comoFila(raw)
  const c = comoFila(r.center)
  const st = filaONula(r.stats)

  return {
    center: {
      id: texto(c.id),
      name: texto(c.name),
      legalName: textoONulo(c.legal_name),
      taxId: textoONulo(c.tax_id),
      status: unoDe(ESTADOS, c.status) ?? 'active',
      isTest: booleano(c.is_test),
      phone: texto(c.phone),
      email: textoONulo(c.email),
      address: texto(c.address),
      city: textoONulo(c.city),
      logoUrl: textoONulo(c.logo_url),
      socialNetwork: leerRedSocial(c.social_network),
      socialUser: textoONulo(c.social_user),
      createdAt: texto(c.created_at),
      updatedAt: textoONulo(c.updated_at),
    },
    payoutAccount: leerCuentaDePagoCentro(r.payout_account),
    doctors: comoLista(r.doctors).map((fila) => {
      const d = comoFila(fila)
      return {
        id: texto(d.id),
        name: texto(d.name),
        ownerName: textoONulo(d.owner_name),
        doctorTitle: comoTitulo(d.doctor_title),
        specialty: textoONulo(d.specialty),
        status: unoDe(ESTADOS, d.status) ?? 'active',
        phone: textoONulo(d.phone),
        email: textoONulo(d.email),
        isTest: booleano(d.is_test),
        sales30d: numero(d.sales_30d),
        financed30d: numeroONulo(d.financed_30d),
        pendingUsd: numeroONulo(d.pending_usd),
        hasAccess: booleano(d.has_access),
        hasBot: booleano(d.has_bot),
      }
    }),
    staff: comoLista(r.staff).map((fila) => {
      const s = comoFila(fila)
      return {
        userId: texto(s.user_id),
        name: texto(s.name, texto(s.email, 'Sin nombre')),
        email: textoONulo(s.email),
        role: leerRolCentro(s.role),
        soloRegistra: booleano(s.solo_registra),
        createdAt: texto(s.created_at),
      }
    }),
    pendingUsd: numeroONulo(r.pending_usd),
    stats: st
      ? {
          sales7d: numero(st.sales_7d),
          financed7d: numero(st.financed_7d),
          sales30d: numero(st.sales_30d),
          financed30d: numero(st.financed_30d),
          sales90d: numero(st.sales_90d),
          financed90d: numero(st.financed_90d),
        }
      : null,
  }
}

export function leerPersonalCentro(raw: unknown): PersonalDelCentro[] {
  return comoLista(raw).map((fila) => {
    const s = comoFila(fila)
    return {
      userId: texto(s.user_id),
      fullName: texto(s.full_name, texto(s.email, 'Sin nombre')),
      email: textoONulo(s.email),
      role: leerRolCentro(s.role),
      soloRegistra: booleano(s.solo_registra),
      isActive: s.is_active !== false,
      isSelf: booleano(s.is_self),
      createdAt: texto(s.created_at),
    }
  })
}

export function leerResultadoBienvenidaCentro(raw: unknown): ResultadoBienvenidaCentro {
  const r = comoFila(raw)
  const status =
    r.status === 'enviado' || r.status === 'sin_configurar'
      ? r.status
      : booleano(r.sent)
        ? 'enviado'
        : 'fallido'
  return {
    ok: r.ok !== false,
    sent: booleano(r.sent),
    reason: textoONulo(r.reason),
    status,
  }
}

export function leerResultadoAsignarCentro(raw: unknown): ResultadoAsignarCentro {
  const r = comoFila(raw)
  return {
    ok: r.ok !== false,
    medicalCenterId: textoONulo(r.medical_center_id),
    medicalCenterName: textoONulo(r.medical_center_name),
    hasOwnPayoutAccount: booleano(r.has_own_payout_account),
  }
}

// ── Búsqueda y filtro en la lista ──────────────────────────────────────────

export function casaCentroConLaBusqueda(
  c: Pick<CentroMedicoRow, 'name' | 'legalName' | 'taxId' | 'city' | 'phone' | 'email'>,
  q: string,
): boolean {
  const aguja = normalizarTexto(q)
  if (!aguja) return true
  if (normalizarTexto(c.name).includes(aguja)) return true
  if (c.legalName && normalizarTexto(c.legalName).includes(aguja)) return true
  if (c.city && normalizarTexto(c.city).includes(aguja)) return true
  if (c.email && normalizarTexto(c.email).includes(aguja)) return true

  const alfa = soloAlfanumerico(aguja)
  if (alfa) {
    if (c.taxId && soloAlfanumerico(c.taxId).includes(alfa)) return true
    if (soloAlfanumerico(c.phone).includes(alfa)) return true
    const local = telefonoLocal(c.phone)
    if (local && soloAlfanumerico(local).includes(alfa)) return true
  }
  return false
}

export function filtrarCentros<T extends Pick<CentroMedicoRow, 'name' | 'legalName' | 'taxId' | 'city' | 'phone' | 'email' | 'status'>>(
  centros: ReadonlyArray<T>,
  filtro: { texto?: string; estado?: EstadoCentro },
): T[] {
  return centros.filter(
    (c) =>
      (!filtro.estado || c.status === filtro.estado) &&
      (!filtro.texto || casaCentroConLaBusqueda(c, filtro.texto)),
  )
}

// ── Alta de centro médico ──────────────────────────────────────────────────

export type AltaDeCentro = {
  name: string
  legalName: string
  taxId: string
  phone: string
  email: string
  address: string
  city: string
  logoUrl: string | null
  socialNetwork: RedSocial | ''
  socialUser: string
  accountHolder: string
  holderDocument: string
  bank: string
  accountNumber: string
  pagoMovilBank: string
  pagoMovilPhone: string
}

export const ALTA_CENTRO_VACIA: AltaDeCentro = {
  name: '',
  legalName: '',
  taxId: '',
  phone: '',
  email: '',
  address: '',
  city: '',
  logoUrl: null,
  socialNetwork: '',
  socialUser: '',
  accountHolder: '',
  holderDocument: '',
  bank: '',
  accountNumber: '',
  pagoMovilBank: '',
  pagoMovilPhone: '',
}

export type AdminInicialDeCentro = {
  crearUsuario: boolean
  fullName: string
  email: string
  password: string
  enviarBienvenida: boolean
}

export const MINIMO_CONTRASENA_CENTRO = 8

/** Qué falta o está mal en los datos del centro médico (datos + cuenta de pago), o `null`. */
export function motivoDeAltaCentro(a: AltaDeCentro): string | null {
  const nombre = a.name.trim()
  if (nombre.length < 2 || nombre.length > 120) {
    return 'Escribe el nombre del centro médico (entre 2 y 120 caracteres).'
  }
  if (a.legalName.trim().length > 160) return 'La razón social es demasiado larga.'
  if (tieneNumero(a.taxId, LETRAS_RIF) && !rifValido(a.taxId)) {
    return 'El RIF lleva 8 o 9 números después de la letra.'
  }
  if (!telefonoAE164(a.phone)) {
    return 'El teléfono del centro no parece venezolano: 0212 5551234 o 0414 1234567.'
  }
  if (!pareceCorreo(a.email)) return 'El correo del centro médico no parece válido.'
  const direccion = a.address.trim()
  if (direccion.length < 5 || direccion.length > 300) {
    return 'Escribe la dirección del centro médico (entre 5 y 300 caracteres).'
  }
  if (a.city.trim().length > 80) return 'La ciudad es demasiado larga.'

  const usuario = limpiarUsuarioDeRed(a.socialUser)
  if (usuario && !a.socialNetwork) return 'Elige qué red social es.'
  if (a.socialNetwork && !usuario) return 'Escribe el usuario o el enlace de la red social.'
  if (usuario.length > 150) return 'El usuario o el enlace de la red social es demasiado largo.'
  const redMala = motivoDelUsuarioDeRed(a.socialNetwork, usuario)
  if (redMala) return redMala

  const titular = a.accountHolder.trim()
  if (titular.length < 3 || titular.length > 120) return 'Falta el titular de la cuenta.'
  if (!documentoValido(a.holderDocument, LETRAS_TITULAR)) return 'Falta la cédula o el RIF del titular.'

  const cuenta = digitosDeCuenta(a.accountNumber)
  const conCuenta = cuenta !== ''
  if (conCuenta) {
    if (!a.bank) return 'Elige el banco de la cuenta.'
    if (cuenta.length !== 20) return 'El número de cuenta tiene 20 dígitos.'
    const otro = cuentaDeOtroBanco(a.bank, cuenta)
    if (otro) return otro
  }

  const conPagoMovil = a.pagoMovilPhone.trim() !== ''
  if (conPagoMovil) {
    if (!a.pagoMovilBank) return 'Elige el banco del Pago Móvil.'
    if (!celularAE164(a.pagoMovilPhone)) {
      return 'El teléfono del Pago Móvil tiene que ser un celular: 0414 1234567.'
    }
  }
  if (!conCuenta && !conPagoMovil) return 'Pon la cuenta bancaria, el Pago Móvil o los dos.'
  return null
}

/** Qué falta en el administrador inicial del centro, o `null`. */
export function motivoDeAdminInicial(admin: AdminInicialDeCentro): string | null {
  if (!admin.crearUsuario) return null
  if (admin.fullName.trim().length < 2) return 'Falta el nombre del administrador inicial.'
  if (!pareceCorreo(admin.email)) return 'El correo del administrador inicial no parece válido.'
  if (admin.password.length < MINIMO_CONTRASENA_CENTRO) {
    return `La contraseña del administrador necesita al menos ${MINIMO_CONTRASENA_CENTRO} caracteres.`
  }
  return null
}

/** Payload `p` para `admin_create_medical_center`. */
export function datosDeAltaCentro(a: AltaDeCentro): Record<string, string | null> {
  const cuenta = digitosDeCuenta(a.accountNumber)
  const conPagoMovil = a.pagoMovilPhone.trim() !== ''
  const rif = documentoParaEnviar(a.taxId, LETRAS_RIF)
  const usuario = limpiarUsuarioDeRed(a.socialUser)
  return {
    name: a.name.trim(),
    legal_name: a.legalName.trim() || null,
    tax_id: rif || null,
    phone: a.phone.trim(),
    email: a.email.trim().toLowerCase(),
    address: a.address.trim(),
    city: a.city.trim() || null,
    logo_url: a.logoUrl,
    social_network: a.socialNetwork || null,
    social_user: usuario || null,
    account_holder: a.accountHolder.trim(),
    holder_document: documentoParaEnviar(a.holderDocument, LETRAS_TITULAR),
    bank: cuenta ? a.bank : null,
    account_number: cuenta || null,
    pago_movil_bank: conPagoMovil ? a.pagoMovilBank : null,
    pago_movil_phone: conPagoMovil ? a.pagoMovilPhone.trim() : null,
  }
}

// ── Edición del perfil del centro ──────────────────────────────────────────

export type BorradorDePerfilCentro = {
  name: string
  legalName: string
  taxId: string
  phone: string
  email: string
  address: string
  city: string
  logoUrl: string | null
  socialNetwork: RedSocial | ''
  socialUser: string
}

export function borradorDePerfilCentro(c: CentroMedicoInfo): BorradorDePerfilCentro {
  return {
    name: c.name,
    legalName: c.legalName ?? '',
    taxId: documentoParaEnviar(c.taxId ?? '', LETRAS_RIF),
    phone: telefonoLocal(c.phone),
    email: c.email ?? '',
    address: c.address,
    city: c.city ?? '',
    logoUrl: c.logoUrl,
    socialNetwork: c.socialNetwork ?? '',
    socialUser: c.socialUser ?? '',
  }
}

export function motivoDePerfilCentro(b: BorradorDePerfilCentro): string | null {
  const nombre = b.name.trim()
  if (nombre.length < 2 || nombre.length > 120) {
    return 'El nombre del centro debe tener entre 2 y 120 caracteres.'
  }
  if (b.legalName.trim().length > 160) return 'La razón social es demasiado larga.'
  if (tieneNumero(b.taxId, LETRAS_RIF) && !rifValido(b.taxId)) {
    return 'El RIF lleva 8 o 9 números después de la letra.'
  }
  if (!telefonoAE164(b.phone)) {
    return 'El teléfono del centro no parece venezolano: 0212 5551234 o 0414 1234567.'
  }
  if (b.email.trim() && !pareceCorreo(b.email)) return 'El correo del centro médico no parece válido.'
  const direccion = b.address.trim()
  if (direccion.length < 5 || direccion.length > 300) {
    return 'La dirección debe tener entre 5 y 300 caracteres.'
  }
  if (b.city.trim().length > 80) return 'La ciudad es demasiado larga.'

  const usuario = limpiarUsuarioDeRed(b.socialUser)
  if (usuario && !b.socialNetwork) return 'Elige qué red social es.'
  if (b.socialNetwork && !usuario) return 'Escribe el usuario o el enlace de la red social.'
  if (usuario.length > 150) return 'El usuario o el enlace de la red social es demasiado largo.'
  const redMala = motivoDelUsuarioDeRed(b.socialNetwork, usuario)
  if (redMala) return redMala
  return null
}

/** Solo los campos que cambiaron respecto al centro actual (`admin_update_medical_center`), o `null`. */
export function cambiosDePerfilCentro(
  antes: CentroMedicoInfo,
  despues: BorradorDePerfilCentro,
): Record<string, string | null> | null {
  const cambios: Record<string, string | null> = {}
  const limpio = (v: string) => v.trim().replace(/\s+/g, ' ')

  if (limpio(despues.name) !== antes.name) cambios.name = limpio(despues.name)
  if (limpio(despues.legalName) !== (antes.legalName ?? '')) cambios.legal_name = limpio(despues.legalName) || null

  const rifAntes = documentoParaEnviar(antes.taxId ?? '', LETRAS_RIF)
  const rifDespues = documentoParaEnviar(despues.taxId, LETRAS_RIF)
  if (rifDespues !== rifAntes) cambios.tax_id = rifDespues || null

  const telDespues = telefonoAE164(despues.phone) ?? despues.phone.trim()
  if (telDespues !== antes.phone) cambios.phone = despues.phone.trim()

  const correoDespues = despues.email.trim().toLowerCase()
  if (correoDespues !== (antes.email ?? '')) cambios.email = correoDespues || null

  if (despues.address.trim() !== antes.address) cambios.address = despues.address.trim()
  if (limpio(despues.city) !== (antes.city ?? '')) cambios.city = limpio(despues.city) || null
  if (despues.logoUrl !== antes.logoUrl) cambios.logo_url = despues.logoUrl

  const redDespues = despues.socialNetwork || null
  const usuarioDespues = limpiarUsuarioDeRed(despues.socialUser) || null
  if (redDespues !== antes.socialNetwork || usuarioDespues !== antes.socialUser) {
    cambios.social_network = redDespues
    cambios.social_user = usuarioDespues
  }

  return Object.keys(cambios).length > 0 ? cambios : null
}

// ── Roles del personal del centro médico ───────────────────────────────────

export const ROL_CENTRO: Record<MerchantRole, { label: string; hace: string }> = {
  gerente: {
    label: 'Administrador',
    hace: 've todos los especialistas, órdenes, métricas y pagos del centro, registra pagos en cuotas y gestiona el personal',
  },
  cajero: {
    label: 'Secretaria',
    hace: 'registra pagos en cuotas para los especialistas del centro y consulta los suyos',
  },
}

export const ROLES_CENTRO: Array<{ value: MerchantRole; label: string }> = (
  ['gerente', 'cajero'] as const
).map((value) => ({ value, label: ROL_CENTRO[value].label }))

export const HACE_SOLO_REGISTRA_CENTRO =
  'registra pagos en cuotas para los especialistas del centro, sin ver el historial ni los montos'

export function queHaceEnCentro(m: { role: MerchantRole; soloRegistra: boolean }): string {
  return m.role === 'cajero' && m.soloRegistra ? HACE_SOLO_REGISTRA_CENTRO : ROL_CENTRO[m.role].hace
}
