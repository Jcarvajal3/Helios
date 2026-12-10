import { queryOptions } from '@tanstack/react-query'

import { llamarRpc } from '@/features/admin/metricas/consulta'
import type { MerchantRole } from '@/features/auth/session'
import {
  datosDeAltaCentro,
  leerCentros,
  leerCuentaDePagoCentro,
  leerDetalleCentro,
  leerPersonalCentro,
  leerResultadoAsignarCentro,
  leerResultadoBienvenidaCentro,
} from './centros'
import type {
  AltaDeCentro,
  CentroMedicoRow,
  CuentaDePagoDeCentro,
  DetalleDeCentroMedico,
  EstadoCentro,
  PersonalDelCentro,
  ResultadoAsignarCentro,
  ResultadoBienvenidaCentro,
} from './centros'

// ═══════════════════════════════════════════════════════════════════════════
// Centros médicos y su personal: wrappers RPC del contrato
// `20261210120000_centros_medicos_cimientos.sql`.
// ═══════════════════════════════════════════════════════════════════════════

export const CLAVE_CENTROS = ['admin-medical-centers'] as const

export function claveDetalleCentro(centerId: string) {
  return ['admin-medical-center-detail', centerId] as const
}

export function clavePersonalCentro(centerId: string) {
  return ['center-staff', centerId] as const
}

export async function fetchMedicalCenters(signal?: AbortSignal): Promise<CentroMedicoRow[]> {
  return llamarRpc('admin_medical_centers', undefined, { signal, leer: leerCentros })
}

export function consultaCentrosMedicos() {
  return queryOptions({
    queryKey: CLAVE_CENTROS,
    queryFn: ({ signal }) => fetchMedicalCenters(signal),
  })
}

export function consultaDetalleCentro(centerId: string) {
  return queryOptions({
    queryKey: claveDetalleCentro(centerId),
    queryFn: ({ signal }): Promise<DetalleDeCentroMedico> =>
      llamarRpc('admin_medical_center_detail', { p_center_id: centerId }, { signal, leer: leerDetalleCentro }),
  })
}

/** Da de alta un centro médico con su cuenta de pago compartida. Super admin o capacitador. */
export async function crearCentroMedico(alta: AltaDeCentro): Promise<string> {
  const r = await llamarRpc<{ ok: boolean; medical_center_id: string }>('admin_create_medical_center', {
    p: datosDeAltaCentro(alta),
  })
  return String(r.medical_center_id)
}

/** Actualiza los datos del perfil de un centro médico. Super admin o capacitador. */
export async function actualizarCentroMedico(params: {
  centerId: string
  cambios: Record<string, string | null>
}): Promise<DetalleDeCentroMedico> {
  return llamarRpc(
    'admin_update_medical_center',
    { p_center_id: params.centerId, p: params.cambios },
    { leer: leerDetalleCentro },
  )
}

/** Pausa, reactiva o termina un centro médico. Solo super admin. */
export async function cambiarEstadoCentro(params: {
  centerId: string
  status: EstadoCentro
  note?: string
}): Promise<void> {
  await llamarRpc('admin_set_medical_center_status', {
    p_center_id: params.centerId,
    p_status: params.status,
    p_note: params.note?.trim() || null,
  })
}

/** Marca o desmarca un centro médico como de prueba. Solo super admin. */
export async function cambiarPruebaCentro(params: {
  centerId: string
  isTest: boolean
}): Promise<void> {
  await llamarRpc('admin_set_medical_center_test', {
    p_center_id: params.centerId,
    p_is_test: params.isTest,
  })
}

/** Cambia la cuenta bancaria o Pago Móvil compartida del centro médico. Solo super admin. */
export async function guardarCuentaDePagoCentro(params: {
  centerId: string
  payload: Record<string, string | null>
}): Promise<CuentaDePagoDeCentro | null> {
  return llamarRpc(
    'admin_set_medical_center_payout_account',
    { p_center_id: params.centerId, p: params.payload },
    { leer: leerCuentaDePagoCentro },
  )
}

/** Asigna, cambia o desvincula (`null`) el centro médico de un especialista. Super admin o capacitador. */
export async function asignarCentroAMedico(params: {
  merchantId: string
  medicalCenterId: string | null
}): Promise<ResultadoAsignarCentro> {
  return llamarRpc(
    'admin_set_merchant_medical_center',
    {
      p_merchant_id: params.merchantId,
      p_medical_center_id: params.medicalCenterId,
    },
    { leer: leerResultadoAsignarCentro },
  )
}

// ── Personal del centro médico ─────────────────────────────────────────────

export function consultaPersonalCentro(centerId: string) {
  return queryOptions({
    queryKey: clavePersonalCentro(centerId),
    queryFn: ({ signal }): Promise<PersonalDelCentro[]> =>
      llamarRpc('center_staff_list', { p_center_id: centerId }, { signal, leer: leerPersonalCentro }),
  })
}

export async function agregarPersonalCentro(params: {
  centerId: string
  email: string
  password: string
  fullName: string
  role: MerchantRole
  soloRegistra?: boolean
}): Promise<string> {
  const r = await llamarRpc<{ user_id: unknown }>('center_staff_add', {
    p_center_id: params.centerId,
    p_email: params.email.trim(),
    p_password: params.password,
    p_full_name: params.fullName.trim(),
    p_role: params.role,
    p_solo_registra: params.role === 'cajero' && params.soloRegistra === true,
  })
  return String(r.user_id)
}

export async function actualizarPersonalCentro(params: {
  centerId: string
  userId: string
  fullName: string
  role: MerchantRole
  soloRegistra: boolean
}): Promise<void> {
  await llamarRpc('center_staff_update', {
    p_center_id: params.centerId,
    p_user_id: params.userId,
    p_full_name: params.fullName.trim(),
    p_role: params.role,
    p_solo_registra: params.role === 'cajero' && params.soloRegistra,
  })
}

export async function cambiarContrasenaPersonalCentro(params: {
  centerId: string
  userId: string
  password: string
}): Promise<void> {
  await llamarRpc('center_staff_set_password', {
    p_center_id: params.centerId,
    p_user_id: params.userId,
    p_password: params.password,
  })
}

export async function quitarPersonalCentro(params: {
  centerId: string
  userId: string
}): Promise<void> {
  await llamarRpc('center_staff_remove', {
    p_center_id: params.centerId,
    p_user_id: params.userId,
  })
}

export async function enviarBienvenidaCentro(params: {
  centerId: string
  userId: string
  password: string
}): Promise<ResultadoBienvenidaCentro> {
  return llamarRpc(
    'center_staff_send_welcome',
    {
      p_center_id: params.centerId,
      p_user_id: params.userId,
      p_password: params.password,
    },
    { leer: leerResultadoBienvenidaCentro },
  )
}
