import { queryOptions } from '@tanstack/react-query'

import { leerMoneda } from '@/components/ui'
import type { Moneda } from '@/components/ui'
import { uploadPayoutReceipt } from '@/features/admin/api'
import type { AdelantoDeMitad, SettlementReason, SettlementStatus } from '@/features/admin/api'
import { leerConsultasYComisiones, leerCuentaDePago } from '@/features/admin/clinicas/clinicas'
import type { ConsultasYComisiones, CuentaDePagoDeClinica } from '@/features/admin/clinicas/clinicas'
import type { PayoutMethod } from '@/features/admin/liquidaciones'
import { llamarRpc } from '@/features/admin/metricas/consulta'
import { comoFila, filaONula, filas, numero, numeroONulo, texto, textoONulo } from '@/lib/json'
import { supabase } from '@/lib/supabase'

// ═══════════════════════════════════════════════════════════════════════════
// Pagos consolidados a centros médicos (migración 20261210120100).
//
// Cada transferencia consolidada agrupa las liquidaciones de los especialistas
// de un centro médico en una sola operación (`center_payouts`) que genera
// filas hijas por especialista en `merchant_payouts` y un asiento contable por
// especialista en el libro.
// ═══════════════════════════════════════════════════════════════════════════

export type EstadoCentro = 'active' | 'paused' | 'terminated'

export type CentroDePago = {
  id: string
  name: string
  legalName: string | null
  taxId: string | null
  status: EstadoCentro
  isTest: boolean
  phone: string | null
  email: string | null
  address: string | null
  city: string | null
}

export type PrevisionDelCentro = {
  todayDate: string
  nextRunDate: string
  nextRunUsd: number
  accruedUsd: number
  accruedCount: number
  overdueUsd: number
  oldestDueDate: string | null
  upcomingUsd: number
  totalPendingUsd: number
  lastPayoutOn: string | null
  lastPayoutUsd: number | null
  desgloseHoy: ConsultasYComisiones | null
  proximoPago: ({ fecha: string; usd: number } & ConsultasYComisiones) | null
  monedas: Moneda[]
  nextRunEur: number
}

export type EspecialistaDelCentroEnPagos = {
  merchantId: string
  doctorName: string
  specialty: string | null
  status: EstadoCentro
  isTest: boolean
  accruedUsd: number
  upcomingUsd: number
  totalPendingUsd: number
  saldoAFavorUsd: number
  pendingCount: number
}

export type LiquidacionDelCentro = {
  id: string
  merchantId: string
  doctorName: string
  chargeId: string | null
  orderNumber: number | null
  reason: SettlementReason
  status: SettlementStatus
  amountUsd: number
  paidUsd: number
  pendingUsd: number
  currency: Moneda
  amountCur: number
  paidCur: number
  pendingCur: number
  pendingVesHoy: number | null
  dueDate: string
  isDue: boolean
  inNextRun: boolean
  runDate: string
  businessDate: string | null
  tasaHoy: number | null
  cuotaDelPaciente: {
    cuotas: number
    pagadas: number
    pagoEl: string | null
    tasa: number | null
  } | null
  staffUserId: string | null
  staffName: string | null
  /** Mitad por vencer que todavía no es liquidación: se puede marcar para adelantar. */
  porVencer: boolean
}

export type DetallePagosCentro = {
  center: CentroDePago
  payoutAccount: CuentaDePagoDeClinica | null
  outlook: PrevisionDelCentro
  doctors: EspecialistaDelCentroEnPagos[]
  settlements: LiquidacionDelCentro[]
  upcoming: LiquidacionDelCentro[]
  saldoAFavorTotalUsd: number
  fxRateUsd: number | null
  fxRateEur: number | null
  todayDate: string
}

export type PagoCentroRegistrado = {
  centerPayoutId: string
  amountUsd: number
  pendingUsd: number
  settlements: number
  doctorsCount: number
  consultasUsd: number
  comisionesUsd: number
  amountVes: number | null
  fxRate: number | null
  amountEur: number | null
  fxRateEur: number | null
  paidOn: string
  excedenteUsd: number
  saldoUsd: number | null
  adelantadas: number
}

export type ResumenEspecialistaTransferencia = {
  payoutId: string
  merchantId: string
  doctorName: string
  specialty: string | null
  amountUsd: number
  consultasUsd: number
  comisionesUsd: number
  saldoUsd: number
  amountVes: number | null
  amountEur: number | null
  lineas: number
}

export type LineaTransferenciaCentro = {
  payoutId: string
  settlementId: string
  merchantId: string
  doctorName: string
  reason: SettlementReason
  status: SettlementStatus
  appliedUsd: number
  settlementUsd: number
  paidUsd: number
  pendingUsd: number
  currency: Moneda
  appliedCur: number
  delSaldo: boolean
  dueDate: string
  runDate: string
  chargeId: string | null
  orderNumber: number | null
  chargeDate: string | null
  staffUserId: string | null
  staffName: string | null
}

export type DetalleTransferenciaCentro = {
  id: string
  paidOn: string
  businessDate: string
  createdAt: string
  amountUsd: number
  consultasUsd: number
  comisionesUsd: number
  saldoUsd: number
  amountVes: number | null
  fxRate: number | null
  amountEur: number | null
  fxRateEur: number | null
  method: PayoutMethod
  reference: string | null
  note: string | null
  receiptPath: string | null
  actorName: string | null
  center: {
    id: string
    name: string
    taxId: string | null
    isTest: boolean
    status: EstadoCentro
    phone: string | null
    email: string | null
  }
  byDoctor: ResumenEspecialistaTransferencia[]
  items: LineaTransferenciaCentro[]
  desglose: ConsultasYComisiones | null
}

function leerEstado(v: unknown): EstadoCentro {
  return v === 'paused' || v === 'terminated' ? v : 'active'
}

function leerMotivo(v: unknown): SettlementReason {
  if (v === 'advance' || v === 'scheduled_installment' || v === 'on_collection' || v === 'staff_commission') {
    return v
  }
  return 'scheduled_installment'
}

function leerEstadoLiquidacion(v: unknown): SettlementStatus {
  if (v === 'partial' || v === 'paid') return v
  return 'pending'
}

function leerCuotaPaciente(r: Record<string, unknown>): LiquidacionDelCentro['cuotaDelPaciente'] {
  if (r.cuotas == null) return null
  return {
    cuotas: numero(r.cuotas),
    pagadas: numero(r.cuotas_pagadas),
    pagoEl: textoONulo(r.paciente_pago_el),
    tasa: numeroONulo(r.paciente_tasa),
  }
}

/** Parsea la respuesta de `admin_center_payables_detail`. */
export function leerDetallePagosCentro(raw: unknown): DetallePagosCentro {
  const r = comoFila(raw)
  const c = comoFila(r.center)
  const o = comoFila(r.outlook)

  const settlements: LiquidacionDelCentro[] = filas(r.settlements).map((s) => {
    const amountUsd = numero(s.amount_usd)
    const paidUsd = numero(s.paid_usd)
    const pendingUsd = numeroONulo(s.pending_usd) ?? Math.max(0, amountUsd - paidUsd)
    const amountCur = numeroONulo(s.amount_cur) ?? amountUsd
    const paidCur = numero(s.paid_cur)
    const pendingCur = numeroONulo(s.pending_cur) ?? Math.max(0, amountCur - paidCur)
    return {
      id: texto(s.id),
      merchantId: texto(s.merchant_id),
      doctorName: texto(s.doctor_name, 'Especialista'),
      chargeId: textoONulo(s.charge_id),
      orderNumber: numeroONulo(s.order_number),
      reason: leerMotivo(s.reason),
      status: leerEstadoLiquidacion(s.status),
      amountUsd,
      paidUsd,
      pendingUsd,
      currency: leerMoneda(s.currency),
      amountCur,
      paidCur,
      pendingCur,
      pendingVesHoy: numeroONulo(s.pending_ves_hoy),
      dueDate: texto(s.due_date),
      isDue: Boolean(s.is_due),
      inNextRun: Boolean(s.in_next_run),
      runDate: texto(s.run_date),
      businessDate: textoONulo(s.business_date),
      tasaHoy: numeroONulo(s.tasa_hoy),
      cuotaDelPaciente: leerCuotaPaciente(s),
      staffUserId: textoONulo(s.staff_user_id),
      staffName: textoONulo(s.staff_name),
      porVencer: false,
    }
  })

  const upcoming: LiquidacionDelCentro[] = filas(r.upcoming).map((u) => {
    const chargeId = textoONulo(u.charge_id)
    const dueDate = texto(u.due_date)
    const amountUsd = numero(u.amount_usd)
    const amountCur = numeroONulo(u.amount_cur) ?? amountUsd
    return {
      id: `por-vencer:${chargeId ?? texto(u.merchant_id)}:${dueDate}`,
      merchantId: texto(u.merchant_id),
      doctorName: texto(u.doctor_name, 'Especialista'),
      chargeId,
      orderNumber: numeroONulo(u.order_number),
      reason: leerMotivo(u.reason),
      status: 'pending',
      amountUsd,
      paidUsd: 0,
      pendingUsd: amountUsd,
      currency: leerMoneda(u.currency),
      amountCur,
      paidCur: 0,
      pendingCur: amountCur,
      pendingVesHoy: numeroONulo(u.pending_ves_hoy),
      dueDate,
      isDue: false,
      inNextRun: false,
      runDate: texto(u.run_date),
      businessDate: null,
      tasaHoy: numeroONulo(u.tasa_hoy),
      cuotaDelPaciente: leerCuotaPaciente(u),
      staffUserId: null,
      staffName: null,
      porVencer: true,
    }
  })

  return {
    center: {
      id: texto(c.id),
      name: texto(c.name, 'Centro médico'),
      legalName: textoONulo(c.legal_name),
      taxId: textoONulo(c.tax_id),
      status: leerEstado(c.status),
      isTest: Boolean(c.is_test),
      phone: textoONulo(c.phone),
      email: textoONulo(c.email),
      address: textoONulo(c.address),
      city: textoONulo(c.city),
    },
    payoutAccount: leerCuentaDePago(r.payout_account),
    outlook: {
      todayDate: texto(o.today_date || r.today_date),
      nextRunDate: texto(o.next_run_date),
      nextRunUsd: numero(o.next_run_usd),
      accruedUsd: numero(o.accrued_usd),
      accruedCount: numero(o.accrued_count),
      overdueUsd: numero(o.overdue_usd),
      oldestDueDate: textoONulo(o.oldest_due_date),
      upcomingUsd: numero(o.upcoming_usd),
      totalPendingUsd: numero(o.total_pending_usd),
      lastPayoutOn: textoONulo(o.last_payout_on),
      lastPayoutUsd: numeroONulo(o.last_payout_usd),
      desgloseHoy: leerConsultasYComisiones({
        consultas_usd: o.next_run_consultas_usd,
        comisiones_usd: o.next_run_comisiones_usd,
      }),
      proximoPago:
        o.next_pay_date == null
          ? null
          : {
              fecha: texto(o.next_pay_date),
              usd: numero(o.next_pay_usd),
              consultasUsd: numero(o.next_pay_consultas_usd),
              comisionesUsd: numero(o.next_pay_comisiones_usd),
            },
      monedas: Array.isArray(o.monedas) ? o.monedas.map(leerMoneda) : [],
      nextRunEur: numero(o.next_run_eur),
    },
    doctors: filas(r.doctors).map((d) => ({
      merchantId: texto(d.merchant_id),
      doctorName: texto(d.doctor_name, 'Especialista'),
      specialty: textoONulo(d.specialty),
      status: leerEstado(d.status),
      isTest: Boolean(d.is_test),
      accruedUsd: numero(d.accrued_usd),
      upcomingUsd: numero(d.upcoming_usd),
      totalPendingUsd: numero(d.total_pending_usd),
      saldoAFavorUsd: numero(d.saldo_a_favor_usd),
      pendingCount: numero(d.pending_count),
    })),
    settlements,
    upcoming,
    saldoAFavorTotalUsd: numero(r.saldo_a_favor_total_usd),
    fxRateUsd: numeroONulo(r.fx_rate_usd),
    fxRateEur: numeroONulo(r.fx_rate_eur),
    todayDate: texto(r.today_date),
  }
}

/** Parsea la respuesta de `admin_center_payout_detail`. */
export function leerDetalleTransferenciaCentro(raw: unknown): DetalleTransferenciaCentro {
  const r = comoFila(raw)
  const c = filaONula(r.center) ?? {}

  const byDoctor: ResumenEspecialistaTransferencia[] = filas(r.by_doctor).map((d) => ({
    payoutId: texto(d.payout_id),
    merchantId: texto(d.merchant_id),
    doctorName: texto(d.doctor_name, 'Especialista'),
    specialty: textoONulo(d.specialty),
    amountUsd: numero(d.amount_usd),
    consultasUsd: numero(d.consultas_usd),
    comisionesUsd: numero(d.comisiones_usd),
    saldoUsd: numero(d.saldo_usd),
    amountVes: numeroONulo(d.amount_ves),
    amountEur: numeroONulo(d.amount_eur),
    lineas: numero(d.lineas),
  }))

  const items: LineaTransferenciaCentro[] = filas(r.items).map((it) => ({
    payoutId: texto(it.payout_id),
    settlementId: texto(it.settlement_id),
    merchantId: texto(it.merchant_id),
    doctorName: texto(it.doctor_name, 'Especialista'),
    reason: leerMotivo(it.reason),
    status: leerEstadoLiquidacion(it.status),
    appliedUsd: numero(it.applied_usd),
    settlementUsd: numero(it.settlement_usd),
    paidUsd: numero(it.paid_usd),
    pendingUsd: numero(it.pending_usd),
    currency: leerMoneda(it.currency),
    appliedCur: numeroONulo(it.applied_cur) ?? numero(it.applied_usd),
    delSaldo: it.del_saldo === true,
    dueDate: texto(it.due_date),
    runDate: texto(it.run_date),
    chargeId: textoONulo(it.charge_id),
    orderNumber: numeroONulo(it.order_number),
    chargeDate: textoONulo(it.charge_date),
    staffUserId: textoONulo(it.staff_user_id),
    staffName: textoONulo(it.staff_name),
  }))

  return {
    id: texto(r.id),
    paidOn: texto(r.paid_on),
    businessDate: texto(r.business_date),
    createdAt: texto(r.created_at),
    amountUsd: numero(r.amount_usd),
    consultasUsd: numero(r.consultas_usd),
    comisionesUsd: numero(r.comisiones_usd),
    saldoUsd: numero(r.saldo_usd),
    amountVes: numeroONulo(r.amount_ves),
    fxRate: numeroONulo(r.fx_rate),
    amountEur: numeroONulo(r.amount_eur),
    fxRateEur: numeroONulo(r.fx_rate_eur),
    method: (textoONulo(r.method) ?? 'transferencia') as PayoutMethod,
    reference: textoONulo(r.reference),
    note: textoONulo(r.note),
    receiptPath: textoONulo(r.receipt_path),
    actorName: textoONulo(r.actor_name),
    center: {
      id: texto(c.id),
      name: texto(c.name, 'Centro médico'),
      taxId: textoONulo(c.tax_id),
      isTest: Boolean(c.is_test),
      status: leerEstado(c.status),
      phone: textoONulo(c.phone),
      email: textoONulo(c.email),
    },
    byDoctor,
    items,
    desglose: leerConsultasYComisiones(
      r,
      items.map((i) => ({ reason: i.reason, amountUsd: i.appliedUsd })),
    ),
  }
}

export function consultaPagosCentro(centerId: string) {
  return queryOptions({
    queryKey: ['center-payables-detail', centerId],
    queryFn: ({ signal }) =>
      llamarRpc('admin_center_payables_detail', { p_center_id: centerId }, { signal, leer: leerDetallePagosCentro }),
  })
}

export function consultaTransferenciaCentro(centerPayoutId: string) {
  return queryOptions({
    queryKey: ['center-payout', centerPayoutId],
    queryFn: ({ signal }) =>
      llamarRpc(
        'admin_center_payout_detail',
        { p_center_payout_id: centerPayoutId },
        { signal, leer: leerDetalleTransferenciaCentro },
      ),
  })
}

/** Sube el comprobante de una transferencia consolidada al bucket privado `merchant-receipts`. */
export async function uploadCenterPayoutReceipt(params: { centerId: string; file: File }): Promise<string> {
  return uploadPayoutReceipt({ merchantId: `centros/${params.centerId}`, file: params.file })
}

export async function reportCenterPayout(params: {
  centerId: string
  settlementIds: string[]
  adelantos?: AdelantoDeMitad[]
  method: PayoutMethod
  reference?: string
  amountVes?: number
  fxRate?: number
  note?: string
  amountUsd?: number
  paidOn?: string
  receiptPath?: string
}): Promise<PagoCentroRegistrado> {
  const adelantos = params.adelantos ?? []
  const { data, error } = await supabase.rpc('admin_report_center_payout', {
    p_center_id: params.centerId,
    p_settlement_ids: params.settlementIds,
    p_method: params.method,
    p_reference: params.reference ?? null,
    p_amount_ves: params.amountVes ?? null,
    p_fx_rate: params.fxRate ?? null,
    p_note: params.note ?? null,
    p_amount_usd: params.amountUsd ?? null,
    p_paid_on: params.paidOn ?? null,
    p_receipt_path: params.receiptPath ?? null,
    p_adelantos:
      adelantos.length > 0 ? adelantos.map((a) => ({ charge_id: a.chargeId, due_date: a.dueDate })) : null,
  })
  if (error) throw error

  const r = comoFila(data)
  return {
    centerPayoutId: texto(r.center_payout_id),
    amountUsd: numero(r.amount_usd),
    pendingUsd: numero(r.pending_usd),
    settlements: numero(r.settlements),
    doctorsCount: numero(r.doctors_count),
    consultasUsd: numero(r.consultas_usd),
    comisionesUsd: numero(r.comisiones_usd),
    amountVes: numeroONulo(r.amount_ves),
    fxRate: numeroONulo(r.fx_rate),
    amountEur: numeroONulo(r.amount_eur),
    fxRateEur: numeroONulo(r.fx_rate_eur),
    paidOn: texto(r.paid_on),
    excedenteUsd: numero(r.excedente_usd),
    saldoUsd: numeroONulo(r.saldo_usd),
    adelantadas: numero(r.adelantadas),
  }
}
