import { queryOptions } from '@tanstack/react-query'

import { llamarRpc } from '@/features/admin/metricas/consulta'
import { comoFila, comoLista, textoONulo } from '@/lib/json'
import { supabase } from '@/lib/supabase'
import { leerFotoDeCedula } from './cedula'
import { leerCambioPropuesto } from './datos'
import type { CampoEditable, EstadoDeCambio } from './datos'

// ═══════════════════════════════════════════════════════════════════════════
// Corregir los datos de un paciente y resolver los cambios que propone la
// clínica (contrato §2.4). Operador o super admin; todo pide motivo.
// ═══════════════════════════════════════════════════════════════════════════

export const CLAVE_CAMBIOS_PROPUESTOS = ['admin-profile-change-requests'] as const

export function consultaCambiosPropuestos(estado: EstadoDeCambio = 'pendiente') {
  return queryOptions({
    queryKey: [...CLAVE_CAMBIOS_PROPUESTOS, estado],
    queryFn: ({ signal }) =>
      llamarRpc('admin_profile_change_requests', { p_status: estado }, {
        signal,
        leer: (d) => comoLista(d).map(leerCambioPropuesto),
      }),
    refetchInterval: 5 * 60_000,
  })
}

/** Solo los campos que cambian; el motivo es obligatorio y queda en la bitácora. */
export async function actualizarContactoDelPaciente(params: {
  userId: string
  cambios: Partial<Record<CampoEditable, string | null>>
  motivo: string
}): Promise<void> {
  await llamarRpc<unknown>('admin_update_patient_contact', {
    p_user: params.userId,
    p: params.cambios,
    p_reason: params.motivo.trim(),
  })
}

export async function resolverCambioPropuesto(params: {
  id: string
  aprobar: boolean
  nota: string
}): Promise<void> {
  await llamarRpc<unknown>('admin_resolve_profile_change', {
    p_id: params.id,
    p_approve: params.aprobar,
    p_note: params.nota.trim() || null,
  })
}

// ── La foto de la cédula (docs/00 §15.11) ──────────────────────────────────

export const CLAVE_FOTO_DE_CEDULA = ['admin-patient-id-photo'] as const

export function consultaFotoDeCedula(userId: string) {
  return queryOptions({
    queryKey: [...CLAVE_FOTO_DE_CEDULA, userId],
    queryFn: ({ signal }) =>
      llamarRpc('admin_patient_id_photo', { p_user: userId }, { signal, leer: leerFotoDeCedula }),
  })
}

/**
 * Abre la imagen de verificación (cédula o selfie): la base deja
 * `patient.id_photo_viewed` en la bitácora y da sus rutas en el bucket
 * privado `patient-ids`, que aquí se firma por diez minutos (el bucket solo
 * deja leer al equipo de Helios).
 */
export async function enlaceDeLaFotoDeCedula(
  userId: string,
  tipo: 'cedula' | 'selfie' = 'cedula',
): Promise<string> {
  const r = comoFila(await llamarRpc<unknown>('admin_open_patient_id_photo', { p_user: userId }))
  const ruta = tipo === 'selfie' ? textoONulo(r.selfie_path) : textoONulo(r.path)
  if (!ruta) {
    throw new Error(
      tipo === 'selfie'
        ? 'Este paciente no tiene selfie guardada.'
        : 'Este paciente no tiene foto de cédula guardada.',
    )
  }
  const bucket = textoONulo(r.bucket) ?? 'patient-ids'
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(ruta, 600)
  if (error) throw error
  return data.signedUrl
}
