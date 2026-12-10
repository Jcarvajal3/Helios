import type { MerchantRole } from '@/features/auth/session'

/**
 * Qué puede ver cada rol del panel del centro médico (`/centro/*`).
 *
 * En la base los roles son `gerente` y `cajero`; en la interfaz son
 * **Administrador** y **Secretaria**.
 *
 * - **Administrador** (`gerente`): especialistas, órdenes de todo el centro,
 *   registro de pagos en cuotas, comisiones de todo el personal, métricas,
 *   descarga contable, lo que recibe el centro y gestión del personal.
 * - **Secretaria** (`cajero`): registra pagos en cuotas para cualquier
 *   especialista activo, consulta los especialistas, las órdenes que registró
 *   ella y sus propias comisiones.
 * - **Secretaria que solo registra** (`cajero` + `soloRegistra`): registra
 *   pagos en cuotas y consulta sus propias comisiones; no ve el historial ni
 *   el resumen de órdenes.
 *
 * ⚠️ Esto es solo la UI. La barrera real está en la base (`center_*`,
 * `helios_assert_center_access`, `helios_assert_center_ve_el_historial`).
 */
export type CenterSection =
  | 'registrar'
  | 'medicos'
  | 'financiamientos'
  | 'comisiones'
  | 'comisiones-de-todos'
  | 'metricas'
  | 'contabilidad'
  | 'pagos'
  | 'personal'
  | 'cuenta'

export type CenterAcceso = {
  role: MerchantRole
  soloRegistra: boolean
}

const SECTIONS_BY_ROLE: Record<MerchantRole, readonly CenterSection[]> = {
  gerente: [
    'registrar',
    'medicos',
    'financiamientos',
    'comisiones',
    'comisiones-de-todos',
    'metricas',
    'contabilidad',
    'pagos',
    'personal',
    'cuenta',
  ],
  cajero: ['registrar', 'medicos', 'financiamientos', 'comisiones', 'cuenta'],
}

/** La secretaria que solo registra: sin historial ni resumen por especialista. */
const SECTIONS_SOLO_REGISTRA: readonly CenterSection[] = ['registrar', 'comisiones', 'cuenta']

export function canSeeCenter(acceso: CenterAcceso, section: CenterSection): boolean {
  const secciones =
    acceso.role === 'cajero' && acceso.soloRegistra
      ? SECTIONS_SOLO_REGISTRA
      : SECTIONS_BY_ROLE[acceso.role]
  return secciones.includes(section)
}

/** Etiqueta legible del rol en el panel del centro médico. */
export const CENTER_ROLE_LABEL: Record<MerchantRole, string> = {
  gerente: 'Administrador',
  cajero: 'Secretaria',
}

/** Descripción corta de cada rol para Cuenta y Personal del centro médico. */
export const CENTER_ROL: Record<MerchantRole, { label: string; hace: string }> = {
  gerente: {
    label: 'Administrador',
    hace: 've todo el centro médico: especialistas, pagos en cuotas, comisiones, métricas, pagos y personal',
  },
  cajero: {
    label: 'Secretaria',
    hace: 'registra pagos en cuotas para los especialistas del centro y consulta los suyos',
  },
}

export const CENTER_ROLES: Array<{ value: MerchantRole; label: string }> = (
  ['gerente', 'cajero'] as const
).map((value) => ({ value, label: CENTER_ROL[value].label }))

export const CENTER_HACE_SOLO_REGISTRA =
  'registra pagos en cuotas y consulta sus comisiones, sin ver el historial ni los montos de otros registros'

export function queHaceEnCentro(acceso: CenterAcceso): string {
  return acceso.role === 'cajero' && acceso.soloRegistra
    ? CENTER_HACE_SOLO_REGISTRA
    : CENTER_ROL[acceso.role].hace
}
