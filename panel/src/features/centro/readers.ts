import { leerMoneda } from '@/components/ui'
import type { Moneda } from '@/components/ui'
import type { MerchantRole } from '@/features/auth/session'
import type { EstadoDeComision } from '@/features/merchant/comisiones'
import {
  leerDetalle,
  leerFilaDeFinanciamiento,
} from '@/features/merchant/financiamientos'
import type {
  DetalleDeFinanciamiento,
  FilaDeFinanciamiento,
  TotalEnMoneda,
} from '@/features/merchant/financiamientos'
import { leerMotivo } from '@/features/merchant/pagos'
import type { MotivoDeLiquidacion } from '@/features/merchant/pagos'
import { csvDinero, csvEntero } from '@/lib/csv'
import type { CsvColumn } from '@/lib/csv'
import {
  booleano,
  comoFila,
  comoLista,
  filaONula,
  filas,
  numero,
  numeroONulo,
  texto,
  textoONulo,
} from '@/lib/json'

// ═══════════════════════════════════════════════════════════════════════════
// Lectores puros del panel de centros médicos (`/centro/*`).
//
// Sin dependencias de Supabase ni variables de entorno: probables con
// `npx tsx` directamente. Ningún lector expone ni suma la Comisión Helios en
// totales del centro, ni lee deuda o mora del paciente.
// ═══════════════════════════════════════════════════════════════════════════

export type CenterStatus = 'active' | 'paused' | 'terminated'

const CENTER_STATUSES: readonly CenterStatus[] = ['active', 'paused', 'terminated']

function leerEstadoCentro(v: unknown): CenterStatus {
  return CENTER_STATUSES.find((s) => s === v) ?? 'active'
}

function leerRol(v: unknown): MerchantRole | null {
  return v === 'gerente' || v === 'cajero' ? v : null
}

// ── Sesión (`helios_my_center_context`) ────────────────────────────────────

export type CenterContext = {
  userId: string
  medicalCenterId: string
  centerName: string
  legalName: string | null
  taxId: string | null
  phone: string
  email: string | null
  address: string
  city: string | null
  logoUrl: string | null
  status: CenterStatus
  role: MerchantRole
  soloRegistra: boolean
  doctorsCount: number
}

export function leerCenterContext(v: unknown): CenterContext | null {
  const r = filaONula(v)
  if (!r) return null
  const medicalCenterId = textoONulo(r.medical_center_id)
  const role = leerRol(r.role)
  if (!medicalCenterId || !role) return null

  return {
    userId: texto(r.user_id),
    medicalCenterId,
    centerName: textoONulo(r.center_name) ?? 'Centro médico',
    legalName: textoONulo(r.legal_name),
    taxId: textoONulo(r.tax_id),
    phone: texto(r.phone),
    email: textoONulo(r.email),
    address: texto(r.address),
    city: textoONulo(r.city),
    logoUrl: textoONulo(r.logo_url),
    status: leerEstadoCentro(r.status),
    role,
    soloRegistra: role === 'cajero' && booleano(r.solo_registra),
    doctorsCount: numero(r.doctors_count),
  }
}

// ── 1. Especialistas (`center_doctors`) ────────────────────────────────────

export type CenterDoctor = {
  merchantId: string
  name: string
  ownerName: string | null
  doctorTitle: string | null
  specialty: string | null
  status: CenterStatus
  isTest: boolean
  phone: string | null
  email: string | null
  defaultBranchId: string | null
  sales30d: number
  volume30dUsd: number
  /** Solo para administrador; `null` para secretaria. */
  pendingPayoutUsd: number | null
  hasPanelAccess: boolean
  hasWhatsappBot: boolean
}

export function leerCenterDoctors(v: unknown): CenterDoctor[] {
  return filas(v).map((r) => ({
    merchantId: texto(r.merchant_id),
    name: textoONulo(r.name) ?? 'Especialista',
    ownerName: textoONulo(r.owner_name),
    doctorTitle: textoONulo(r.doctor_title),
    specialty: textoONulo(r.specialty),
    status: leerEstadoCentro(r.status),
    isTest: booleano(r.is_test),
    phone: textoONulo(r.phone),
    email: textoONulo(r.email),
    defaultBranchId: textoONulo(r.default_branch_id),
    sales30d: numero(r.sales_30d),
    volume30dUsd: numero(r.financed_30d_usd),
    pendingPayoutUsd: numeroONulo(r.pending_payout_usd),
    hasPanelAccess: booleano(r.has_panel_access),
    hasWhatsappBot: booleano(r.has_whatsapp_bot),
  }))
}

export const ESTADO_ESPECIALISTA: Record<
  CenterStatus,
  { texto: string; tone: 'success' | 'warning' | 'neutral' }
> = {
  active: { texto: 'Activo', tone: 'success' },
  paused: { texto: 'Pausado', tone: 'warning' },
  terminated: { texto: 'Inactivo', tone: 'neutral' },
}

// ── 2. Órdenes (`center_transactions`) ─────────────────────────────────────

export type CenterTransaction = FilaDeFinanciamiento & {
  merchantId: string
  doctorName: string
}

export function leerCenterTransaction(v: unknown): CenterTransaction {
  const base = leerFilaDeFinanciamiento(v)
  const r = comoFila(v)
  return {
    ...base,
    merchantId: texto(r.merchant_id),
    doctorName: textoONulo(r.doctor_name) ?? 'Especialista',
  }
}

// ── 3. Resumen de órdenes (`center_transactions_summary`) ──────────────────

export type CenterSummaryByDoctor = {
  merchantId: string
  doctorName: string
  count: number
  saleUsd: number
  saleEur: number
}

export type CenterSummaryByStaff = {
  userId: string
  name: string
  role: MerchantRole | null
  count: number
  saleUsd: number
}

export type CenterTransactionsSummary = {
  totalCount: number
  confirmedCount: number
  pendingCount: number
  awaitingDownPaymentCount: number
  totalSaleUsd: number
  totalSaleUsdPart: number
  totalSaleEur: number
  porMoneda: TotalEnMoneda[]
  totalCommissionsUsd: number
  porMedico: CenterSummaryByDoctor[]
  porPersonal: CenterSummaryByStaff[]
}

/** Arma la lista de totales por moneda original sin mezclar USD y EUR. */
export function totalesPorMonedaDeResumen(
  usdPart: number,
  eurPart: number,
): TotalEnMoneda[] {
  const lista: TotalEnMoneda[] = []
  if (usdPart > 0) lista.push({ moneda: 'USD', monto: usdPart })
  if (eurPart > 0) lista.push({ moneda: 'EUR', monto: eurPart })
  return lista
}

export function leerCenterTransactionsSummary(v: unknown): CenterTransactionsSummary {
  const r = comoFila(v)
  const totalSaleUsd = numero(r.total_sale_usd)
  const totalSaleUsdPart = numero(r.total_sale_usd_part)
  const totalSaleEur = numero(r.total_sale_eur)

  return {
    totalCount: numero(r.total_count),
    confirmedCount: numero(r.confirmed_count),
    pendingCount: numero(r.pending_count),
    awaitingDownPaymentCount: numero(r.awaiting_down_payment_count),
    totalSaleUsd,
    totalSaleUsdPart,
    totalSaleEur,
    porMoneda: totalesPorMonedaDeResumen(totalSaleUsdPart, totalSaleEur),
    totalCommissionsUsd: numero(r.total_commissions_usd),
    porMedico: filas(r.por_medico).map((m) => ({
      merchantId: texto(m.merchant_id),
      doctorName: textoONulo(m.doctor_name) ?? 'Especialista',
      count: numero(m.count),
      saleUsd: numero(m.sale_usd),
      saleEur: numero(m.sale_eur),
    })),
    porPersonal: filas(r.por_personal).map((p) => ({
      userId: texto(p.user_id),
      name: textoONulo(p.name) ?? 'Sin nombre',
      role: leerRol(p.role),
      count: numero(p.count),
      saleUsd: numero(p.sale_usd),
    })),
  }
}

// ── 4. Detalle de orden (`center_charge_detail`) ───────────────────────────

export type CenterChargeDetail = DetalleDeFinanciamiento & {
  merchantId: string
  doctorName: string | null
}

export function leerCenterChargeDetail(v: unknown): CenterChargeDetail {
  const base = leerDetalle(v)
  const r = comoFila(v)
  return {
    ...base,
    merchantId: texto(r.merchant_id),
    doctorName: textoONulo(r.doctor_name),
  }
}

// ── 5. Métricas resumen (`center_overview`) ────────────────────────────────

export type CenterOverviewDoctor = {
  merchantId: string
  doctorName: string
  specialty: string | null
  count: number
  grossUsd: number
  avgTicketUsd: number
}

export type CenterOverview = {
  days: number
  count: number
  grossUsd: number
  netUsd: number
  avgTicketUsd: number
  bestDay: string | null
  bestDayUsd: number
  activeDoctors: number
  porMedico: CenterOverviewDoctor[]
}

export function leerCenterOverview(v: unknown): CenterOverview {
  const r = comoFila(v)
  return {
    days: numero(r.days),
    count: numero(r.count),
    grossUsd: numero(r.gross_usd),
    netUsd: numero(r.net_usd),
    avgTicketUsd: numero(r.avg_ticket_usd),
    bestDay: textoONulo(r.best_day),
    bestDayUsd: numero(r.best_day_usd),
    activeDoctors: numero(r.active_doctors),
    porMedico: filas(r.por_medico).map((m) => ({
      merchantId: texto(m.merchant_id),
      doctorName: textoONulo(m.doctor_name) ?? 'Especialista',
      specialty: textoONulo(m.specialty),
      count: numero(m.count),
      grossUsd: numero(m.gross_usd),
      avgTicketUsd: numero(m.avg_ticket_usd),
    })),
  }
}

// ── 6. Serie diaria (`center_daily_series`) ────────────────────────────────

export type CenterDailyPoint = {
  businessDate: string
  count: number
  grossUsd: number
  netUsd: number
}

export function leerCenterDailySeries(v: unknown): CenterDailyPoint[] {
  return filas(v).map((r) => ({
    businessDate: texto(r.business_date),
    count: numero(r.count),
    grossUsd: numero(r.gross_usd),
    netUsd: numero(r.net_usd),
  }))
}

// ── 7. Recurrencia (`center_recurrence`) ───────────────────────────────────

export type CenterRecurrence = {
  days: number
  uniquePatients: number
  returningPatients: number
  returningPct: number
  buckets: {
    once: number
    twice: number
    three: number
    fourPlus: number
  }
}

export function leerCenterRecurrence(v: unknown): CenterRecurrence {
  const r = comoFila(v)
  const b = comoFila(r.buckets)
  const uniquePatients = numero(r.unique_patients)
  const returningPatients = numero(r.returning_patients)
  const returningPct =
    uniquePatients > 0 ? Math.round((returningPatients / uniquePatients) * 1000) / 10 : 0

  return {
    days: numero(r.days),
    uniquePatients,
    returningPatients,
    returningPct,
    buckets: {
      once: numero(b.once),
      twice: numero(b.twice),
      three: numero(b.three),
      fourPlus: numero(b.four_plus),
    },
  }
}

// ── 8. Exportación CSV (`center_sales_export`) ─────────────────────────────

export type CenterSalesExportRow = {
  doctorName: string
  orderNumber: number
  businessDate: string
  status: string
  currency: Moneda
  baseCur: number
  baseUsd: number
  concept: string | null
  patientName: string | null
  patientDocument: string | null
  requestedBy: string | null
  channel: string | null
}

export function leerCenterSalesExport(v: unknown): CenterSalesExportRow[] {
  return filas(v).map((r) => ({
    doctorName: textoONulo(r.doctor_name) ?? 'Especialista',
    orderNumber: numero(r.order_number),
    businessDate: texto(r.business_date),
    status: texto(r.status),
    currency: leerMoneda(r.currency),
    baseCur: numero(r.base_cur),
    baseUsd: numero(r.base_usd),
    concept: textoONulo(r.concept),
    patientName: textoONulo(r.patient_name),
    patientDocument: textoONulo(r.patient_document),
    requestedBy: textoONulo(r.requested_by),
    channel: textoONulo(r.channel),
  }))
}

const ESTADO_EXPORT: Record<string, string | undefined> = {
  confirmed: 'Confirmado',
  reverted: 'Revertido',
}

const CANAL_EXPORT: Record<string, string | undefined> = {
  panel: 'Panel',
  whatsapp: 'WhatsApp',
}

export const COLUMNAS_VENTAS_CENTRO: Array<CsvColumn<CenterSalesExportRow>> = [
  { header: 'Especialista', value: (r) => r.doctorName },
  { header: 'Nro. de orden', value: (r) => csvEntero(r.orderNumber) },
  { header: 'Dia operativo', value: (r) => r.businessDate },
  { header: 'Estado', value: (r) => ESTADO_EXPORT[r.status] ?? r.status },
  { header: 'Moneda', value: (r) => r.currency },
  { header: 'Consulta (moneda original)', value: (r) => csvDinero(r.baseCur) },
  { header: 'Consulta USD', value: (r) => csvDinero(r.baseUsd) },
  { header: 'Concepto', value: (r) => r.concept },
  { header: 'Paciente', value: (r) => r.patientName },
  { header: 'Cedula', value: (r) => r.patientDocument },
  { header: 'Registrado por', value: (r) => r.requestedBy },
  { header: 'Canal', value: (r) => (r.channel ? CANAL_EXPORT[r.channel] ?? r.channel : null) },
]

export const QUE_LLEVA_CENTRO =
  'El detalle de pagos en cuotas del centro médico: especialista, orden, fecha operativa, moneda, monto de consulta en moneda original y equivalente en dólares, concepto, paciente con cédula enmascarada, quien lo registró y canal. Sin incluir la Comisión Helios que paga el paciente.'

// ── 9. Comisiones (`center_commissions`) ───────────────────────────────────

export type CenterCommissionsSummary = {
  totalUsd: number
  pendingUsd: number
  paidUsd: number
  count: number
}

export type CenterCommissionByStaff = {
  userId: string
  name: string
  role: MerchantRole | null
  count: number
  totalUsd: number
  pendingUsd: number
  paidUsd: number
}

export type CenterCommissionByWeek = {
  weekStart: string
  count: number
  totalUsd: number
  pendingUsd: number
  paidUsd: number
}

export type CenterCommissionByDoctor = {
  merchantId: string
  doctorName: string
  count: number
  totalUsd: number
  pendingUsd: number
  paidUsd: number
}

export type CenterCommissions = {
  summary: CenterCommissionsSummary
  byStaff: CenterCommissionByStaff[]
  byWeek: CenterCommissionByWeek[]
  byDoctor: CenterCommissionByDoctor[]
}

export function leerCenterCommissions(v: unknown): CenterCommissions {
  const r = comoFila(v)
  const s = comoFila(r.summary)
  return {
    summary: {
      totalUsd: numero(s.total_usd),
      pendingUsd: numero(s.pending_usd),
      paidUsd: numero(s.paid_usd),
      count: numero(s.count),
    },
    byStaff: filas(r.by_staff).map((x) => ({
      userId: texto(x.user_id),
      name: textoONulo(x.name) ?? 'Sin nombre',
      role: leerRol(x.role),
      count: numero(x.count),
      totalUsd: numero(x.total_usd),
      pendingUsd: numero(x.pending_usd),
      paidUsd: numero(x.paid_usd),
    })),
    byWeek: filas(r.by_week).map((x) => ({
      weekStart: texto(x.week_start),
      count: numero(x.count),
      totalUsd: numero(x.total_usd),
      pendingUsd: numero(x.pending_usd),
      paidUsd: numero(x.paid_usd),
    })),
    byDoctor: filas(r.by_doctor).map((x) => ({
      merchantId: texto(x.merchant_id),
      doctorName: textoONulo(x.doctor_name) ?? 'Especialista',
      count: numero(x.count),
      totalUsd: numero(x.total_usd),
      pendingUsd: numero(x.pending_usd),
      paidUsd: numero(x.paid_usd),
    })),
  }
}

// ── 10. Ítems de comisión (`center_commission_items`) ──────────────────────

const ESTADOS_COMISION: readonly EstadoDeComision[] = ['devengada', 'pagada', 'revertida']

export type CenterCommissionItem = {
  id: string
  chargeId: string
  orderNumber: number
  merchantId: string
  doctorName: string
  businessDate: string
  staffUserId: string
  staffName: string
  amountUsd: number
  status: EstadoDeComision | null
  concept: string | null
  payDate: string | null
  paidOn: string | null
}

export function leerCenterCommissionItems(v: unknown): CenterCommissionItem[] {
  return filas(v).map((r) => ({
    id: texto(r.id),
    chargeId: texto(r.charge_id),
    orderNumber: numero(r.order_number),
    merchantId: texto(r.merchant_id),
    doctorName: textoONulo(r.doctor_name) ?? 'Especialista',
    businessDate: texto(r.business_date),
    staffUserId: texto(r.staff_user_id),
    staffName: textoONulo(r.staff_name) ?? 'Sin nombre',
    amountUsd: numero(r.amount_usd),
    status: ESTADOS_COMISION.find((e) => e === r.status) ?? null,
    concept: textoONulo(r.concept),
    payDate: textoONulo(r.pay_date),
    paidOn: textoONulo(r.paid_on),
  }))
}

// ── 11. Previsión de pagos (`center_settlement_outlook`) ───────────────────

export type CenterOutlookDoctor = {
  merchantId: string
  doctorName: string
  specialty: string | null
  accruedUsd: number
  upcomingUsd: number
  totalPendingUsd: number
  pendingCount: number
}

export type CenterSettlementOutlook = {
  todayDate: string
  nextRunDate: string
  nextRunUsd: number
  accruedUsd: number
  accruedCount: number
  overdueUsd: number
  oldestDueDate: string | null
  upcomingUsd: number
  totalPendingUsd: number
  accruedConsultasUsd: number
  accruedComisionesUsd: number
  nextRunConsultasUsd: number
  nextRunComisionesUsd: number
  paidTotalUsd: number
  lastPayoutOn: string | null
  lastPayoutUsd: number | null
  porMedico: CenterOutlookDoctor[]
}

export function leerCenterSettlementOutlook(v: unknown): CenterSettlementOutlook {
  const r = comoFila(v)
  return {
    todayDate: texto(r.today_date),
    nextRunDate: texto(r.next_run_date),
    nextRunUsd: numero(r.next_run_usd),
    accruedUsd: numero(r.accrued_usd),
    accruedCount: numero(r.accrued_count),
    overdueUsd: numero(r.overdue_usd),
    oldestDueDate: textoONulo(r.oldest_due_date),
    upcomingUsd: numero(r.upcoming_usd),
    totalPendingUsd: numero(r.total_pending_usd),
    accruedConsultasUsd: numero(r.accrued_consultas_usd),
    accruedComisionesUsd: numero(r.accrued_comisiones_usd),
    nextRunConsultasUsd: numero(r.next_run_consultas_usd),
    nextRunComisionesUsd: numero(r.next_run_comisiones_usd),
    paidTotalUsd: numero(r.paid_total_usd),
    lastPayoutOn: textoONulo(r.last_payout_on),
    lastPayoutUsd: numeroONulo(r.last_payout_usd),
    porMedico: filas(r.por_medico).map((m) => ({
      merchantId: texto(m.merchant_id),
      doctorName: textoONulo(m.doctor_name) ?? 'Especialista',
      specialty: textoONulo(m.specialty),
      accruedUsd: numero(m.accrued_usd),
      upcomingUsd: numero(m.upcoming_usd),
      totalPendingUsd: numero(m.total_pending_usd),
      pendingCount: numero(m.pending_count),
    })),
  }
}

// ── 12. Historial de transferencias (`center_payout_history`) ──────────────

export type CenterPayoutItem = {
  settlementId: string
  merchantId: string
  doctorName: string
  orderNumber: number | null
  reason: MotivoDeLiquidacion | null
  appliedUsd: number
  currency: Moneda
  appliedCur: number
  dueDate: string | null
}

export type CenterPayout = {
  id: string
  kind: 'center' | 'merchant'
  paidOn: string | null
  businessDate: string | null
  amountUsd: number
  consultasUsd: number
  comisionesUsd: number
  saldoUsd: number
  amountVes: number | null
  fxRate: number | null
  amountEur: number | null
  fxRateEur: number | null
  method: string
  reference: string | null
  note: string | null
  doctorsCount: number
  items: CenterPayoutItem[]
}

export type CenterPendingSettlement = {
  id: string
  merchantId: string
  doctorName: string
  orderNumber: number | null
  reason: MotivoDeLiquidacion | null
  status: 'pending' | 'partial'
  amountUsd: number
  paidUsd: number
  pendingUsd: number
  currency: Moneda
  amountCur: number
  paidCur: number
  dueDate: string | null
  runDate: string | null
}

export type CenterPayoutHistory = {
  payouts: CenterPayout[]
  pendingSettlements: CenterPendingSettlement[]
}

export function leerCenterPayoutHistory(v: unknown): CenterPayoutHistory {
  const r = comoFila(v)

  const payouts: CenterPayout[] = filas(r.payouts).map((p) => ({
    id: texto(p.id),
    kind: p.kind === 'merchant' ? 'merchant' : 'center',
    paidOn: textoONulo(p.paid_on),
    businessDate: textoONulo(p.business_date),
    amountUsd: numero(p.amount_usd),
    consultasUsd: numero(p.consultas_usd),
    comisionesUsd: numero(p.comisiones_usd),
    saldoUsd: numero(p.saldo_usd),
    amountVes: numeroONulo(p.amount_ves),
    fxRate: numeroONulo(p.fx_rate),
    amountEur: numeroONulo(p.amount_eur),
    fxRateEur: numeroONulo(p.fx_rate_eur),
    method: texto(p.method),
    reference: textoONulo(p.reference),
    note: textoONulo(p.note),
    doctorsCount: numero(p.doctors_count),
    items: filas(p.items).map((it) => ({
      settlementId: texto(it.settlement_id),
      merchantId: texto(it.merchant_id),
      doctorName: textoONulo(it.doctor_name) ?? 'Especialista',
      orderNumber: numeroONulo(it.order_number),
      reason: leerMotivo(it.reason),
      appliedUsd: numero(it.applied_usd),
      currency: leerMoneda(it.currency),
      appliedCur: numeroONulo(it.applied_cur) ?? numero(it.applied_usd),
      dueDate: textoONulo(it.due_date),
    })),
  }))

  const pendingSettlements: CenterPendingSettlement[] = filas(r.pending_settlements).map((s) => ({
    id: texto(s.id),
    merchantId: texto(s.merchant_id),
    doctorName: textoONulo(s.doctor_name) ?? 'Especialista',
    orderNumber: numeroONulo(s.order_number),
    reason: leerMotivo(s.reason),
    status: s.status === 'partial' ? 'partial' : 'pending',
    amountUsd: numero(s.amount_usd),
    paidUsd: numero(s.paid_usd),
    pendingUsd: numero(s.pending_usd),
    currency: leerMoneda(s.currency),
    amountCur: numeroONulo(s.amount_cur) ?? numero(s.amount_usd),
    paidCur: numeroONulo(s.paid_cur) ?? numero(s.paid_usd),
    dueDate: textoONulo(s.due_date),
    runDate: textoONulo(s.run_date),
  }))

  return { payouts, pendingSettlements }
}

// ── Personal del centro (`center_staff_list`) ──────────────────────────────

export type CenterStaffMember = {
  userId: string
  fullName: string | null
  email: string | null
  role: MerchantRole
  soloRegistra: boolean
  isActive: boolean
  isSelf: boolean
  createdAt: string
}

export function leerCenterStaffList(v: unknown): CenterStaffMember[] {
  return comoLista(v)
    .map(comoFila)
    .map((r) => ({
      userId: texto(r.user_id),
      fullName: textoONulo(r.full_name),
      email: textoONulo(r.email),
      role: leerRol(r.role) ?? 'cajero',
      soloRegistra: r.role === 'cajero' && booleano(r.solo_registra),
      isActive: r.is_active !== false,
      isSelf: booleano(r.is_self),
      createdAt: texto(r.created_at),
    }))
}
