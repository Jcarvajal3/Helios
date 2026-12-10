import type { MerchantRole } from '@/features/auth/session'
import type { ResultadoBienvenida } from '@/features/merchant/staff'
import { construirCsv, descargarCsv } from '@/lib/csv'
import { comoFila, comoLista, texto, textoONulo } from '@/lib/json'
import { supabase } from '@/lib/supabase'

import {
  COLUMNAS_VENTAS_CENTRO,
  leerCenterChargeDetail,
  leerCenterCommissionItems,
  leerCenterCommissions,
  leerCenterDailySeries,
  leerCenterDoctors,
  leerCenterOverview,
  leerCenterPayoutHistory,
  leerCenterRecurrence,
  leerCenterSalesExport,
  leerCenterSettlementOutlook,
  leerCenterStaffList,
  leerCenterTransaction,
  leerCenterTransactionsSummary,
} from './readers'
import type {
  CenterChargeDetail,
  CenterCommissionItem,
  CenterCommissions,
  CenterDailyPoint,
  CenterDoctor,
  CenterOverview,
  CenterPayoutHistory,
  CenterRecurrence,
  CenterSalesExportRow,
  CenterSettlementOutlook,
  CenterStaffMember,
  CenterTransaction,
  CenterTransactionsSummary,
} from './readers'

export * from './readers'

/** Tope de filas para la tabla de órdenes del centro. */
export const LIMITE_ORDENES_CENTRO = 200

// ── 1. Especialistas ───────────────────────────────────────────────────────

export async function fetchCenterDoctors(centerId: string): Promise<CenterDoctor[]> {
  const { data, error } = await supabase.rpc('center_doctors', {
    p_center_id: centerId,
  })
  if (error) throw error
  return leerCenterDoctors(data)
}

// ── 2. Órdenes del centro ──────────────────────────────────────────────────

export type PaginaDeOrdenesCentro = {
  rows: CenterTransaction[]
  truncated: boolean
}

export async function fetchCenterTransactions(params: {
  centerId: string
  from: string
  to: string
  merchantId?: string | null
  limit?: number
}): Promise<PaginaDeOrdenesCentro> {
  const limit = params.limit ?? LIMITE_ORDENES_CENTRO
  const { data, error } = await supabase.rpc('center_transactions', {
    p_center_id: params.centerId,
    p_from: params.from,
    p_to: params.to,
    p_merchant_id: params.merchantId ?? null,
    p_limit: limit,
  })
  if (error) throw error
  const lista = comoLista(data)
  return {
    rows: lista.map(leerCenterTransaction),
    truncated: lista.length === limit,
  }
}

// ── 3. Resumen de órdenes ──────────────────────────────────────────────────

export async function fetchCenterTransactionsSummary(params: {
  centerId: string
  from: string
  to: string
  merchantId?: string | null
}): Promise<CenterTransactionsSummary> {
  const { data, error } = await supabase.rpc('center_transactions_summary', {
    p_center_id: params.centerId,
    p_from: params.from,
    p_to: params.to,
    p_merchant_id: params.merchantId ?? null,
  })
  if (error) throw error
  return leerCenterTransactionsSummary(data)
}

// ── 4. Detalle de orden ────────────────────────────────────────────────────

export async function fetchCenterChargeDetail(params: {
  centerId: string
  chargeId: string
}): Promise<CenterChargeDetail> {
  const { data, error } = await supabase.rpc('center_charge_detail', {
    p_center_id: params.centerId,
    p_charge_id: params.chargeId,
  })
  if (error) throw error
  return leerCenterChargeDetail(data)
}

// ── 5-7. Métricas ──────────────────────────────────────────────────────────

export async function fetchCenterOverview(params: {
  centerId: string
  days: number
  merchantId?: string | null
}): Promise<CenterOverview> {
  const { data, error } = await supabase.rpc('center_overview', {
    p_center_id: params.centerId,
    p_days: params.days,
    p_merchant_id: params.merchantId ?? null,
  })
  if (error) throw error
  return leerCenterOverview(data)
}

export async function fetchCenterDailySeries(params: {
  centerId: string
  days: number
  merchantId?: string | null
}): Promise<CenterDailyPoint[]> {
  const { data, error } = await supabase.rpc('center_daily_series', {
    p_center_id: params.centerId,
    p_days: params.days,
    p_merchant_id: params.merchantId ?? null,
  })
  if (error) throw error
  return leerCenterDailySeries(data)
}

export async function fetchCenterRecurrence(params: {
  centerId: string
  days: number
  merchantId?: string | null
}): Promise<CenterRecurrence> {
  const { data, error } = await supabase.rpc('center_recurrence', {
    p_center_id: params.centerId,
    p_days: params.days,
    p_merchant_id: params.merchantId ?? null,
  })
  if (error) throw error
  return leerCenterRecurrence(data)
}

// ── 8. Exportación contable CSV ────────────────────────────────────────────

export async function fetchCenterSalesExport(params: {
  centerId: string
  from: string
  to: string
  merchantId?: string | null
}): Promise<CenterSalesExportRow[]> {
  const { data, error } = await supabase.rpc('center_sales_export', {
    p_center_id: params.centerId,
    p_from: params.from,
    p_to: params.to,
    p_merchant_id: params.merchantId ?? null,
  })
  if (error) throw error
  return leerCenterSalesExport(data)
}

export async function descargarVentasCentro(params: {
  centerId: string
  centerName: string
  from: string
  to: string
  merchantId?: string | null
}): Promise<number> {
  const rango = params.from === params.to ? params.from : `${params.from}_a_${params.to}`
  const slug = params.centerName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()

  const rows = await fetchCenterSalesExport({
    centerId: params.centerId,
    from: params.from,
    to: params.to,
    merchantId: params.merchantId ?? null,
  })
  descargarCsv(
    `helios_${slug || 'centro'}_pagos-en-cuotas_${rango}`,
    construirCsv(COLUMNAS_VENTAS_CENTRO, rows),
  )
  return rows.length
}

// ── 9-10. Comisiones ───────────────────────────────────────────────────────

export async function fetchCenterCommissions(params: {
  centerId: string
  from: string
  to: string
  merchantId?: string | null
}): Promise<CenterCommissions> {
  const { data, error } = await supabase.rpc('center_commissions', {
    p_center_id: params.centerId,
    p_from: params.from,
    p_to: params.to,
    p_merchant_id: params.merchantId ?? null,
  })
  if (error) throw error
  return leerCenterCommissions(data)
}

export async function fetchCenterCommissionItems(params: {
  centerId: string
  from: string
  to: string
  staffUserId?: string | null
  merchantId?: string | null
}): Promise<CenterCommissionItem[]> {
  const { data, error } = await supabase.rpc('center_commission_items', {
    p_center_id: params.centerId,
    p_from: params.from,
    p_to: params.to,
    p_staff_user_id: params.staffUserId ?? null,
    p_merchant_id: params.merchantId ?? null,
  })
  if (error) throw error
  return leerCenterCommissionItems(data)
}

// ── 11-12. Pagos ("Lo que recibo") ─────────────────────────────────────────

export async function fetchCenterSettlementOutlook(
  centerId: string,
): Promise<CenterSettlementOutlook> {
  const { data, error } = await supabase.rpc('center_settlement_outlook', {
    p_center_id: centerId,
  })
  if (error) throw error
  return leerCenterSettlementOutlook(data)
}

export async function fetchCenterPayoutHistory(
  centerId: string,
  limit = 100,
): Promise<CenterPayoutHistory> {
  const { data, error } = await supabase.rpc('center_payout_history', {
    p_center_id: centerId,
    p_limit: limit,
  })
  if (error) throw error
  return leerCenterPayoutHistory(data)
}

// ── Personal del centro médico (`center_staff_*`) ──────────────────────────

export async function fetchCenterStaff(centerId: string): Promise<CenterStaffMember[]> {
  const { data, error } = await supabase.rpc('center_staff_list', {
    p_center_id: centerId,
  })
  if (error) throw error
  return leerCenterStaffList(data)
}

export async function addCenterStaff(params: {
  centerId: string
  email: string
  password: string
  fullName: string
  role: MerchantRole
  soloRegistra?: boolean
}): Promise<string> {
  const { data, error } = await supabase.rpc('center_staff_add', {
    p_center_id: params.centerId,
    p_email: params.email.trim(),
    p_password: params.password,
    p_full_name: params.fullName.trim(),
    p_role: params.role,
    p_solo_registra: params.role === 'cajero' && params.soloRegistra === true,
  })
  if (error) throw error
  return texto(comoFila(data).user_id)
}

export async function updateCenterStaff(params: {
  centerId: string
  userId: string
  fullName: string
  role: MerchantRole
  soloRegistra: boolean
}): Promise<void> {
  const { error } = await supabase.rpc('center_staff_update', {
    p_center_id: params.centerId,
    p_user_id: params.userId,
    p_full_name: params.fullName.trim(),
    p_role: params.role,
    p_solo_registra: params.role === 'cajero' && params.soloRegistra,
  })
  if (error) throw error
}

export async function setCenterStaffPassword(params: {
  centerId: string
  userId: string
  password: string
}): Promise<void> {
  const { error } = await supabase.rpc('center_staff_set_password', {
    p_center_id: params.centerId,
    p_user_id: params.userId,
    p_password: params.password,
  })
  if (error) throw error
}

export async function removeCenterStaff(params: {
  centerId: string
  userId: string
}): Promise<void> {
  const { error } = await supabase.rpc('center_staff_remove', {
    p_center_id: params.centerId,
    p_user_id: params.userId,
  })
  if (error) throw error
}

export async function sendCenterStaffWelcome(params: {
  centerId: string
  userId: string
  password: string
}): Promise<ResultadoBienvenida> {
  const { data, error } = await supabase.rpc('center_staff_send_welcome', {
    p_center_id: params.centerId,
    p_user_id: params.userId,
    p_password: params.password,
  })
  if (error) throw error
  const r = comoFila(data)
  const status =
    r.status === 'enviado' || r.status === 'sin_configurar' ? r.status : 'fallido'
  return { status, error: textoONulo(r.reason) }
}

/**
 * Comprueba si el usuario autenticado también tiene una cuenta activa como
 * personal de un especialista individual, para mostrarle el acceso directo en
 * `/centro/cuenta`.
 */
export async function fetchTieneAccesoEspecialista(userId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('merchant_users')
    .select('merchant_id')
    .eq('user_id', userId)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle()

  if (error) return false
  return data !== null
}
