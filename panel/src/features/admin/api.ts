import { supabase } from '@/lib/supabase'
import { leerMoneda } from '@/components/ui'
import type { Moneda } from '@/components/ui'
import { resizeToThumbnail } from '@/features/admin/resizeImage'
import { comoFila, comoLista, numeroONulo, textoONulo } from '@/lib/json'
import { unoDe } from '@/lib/busqueda'
import type { PayoutMethod } from '@/features/admin/liquidaciones'
import { comoTitulo, leerConsultasYComisiones } from '@/features/admin/clinicas/clinicas'
import type { ConsultasYComisiones, TituloDelMedico } from '@/features/admin/clinicas/clinicas'
import type { LineaParaGuardar, LineaParaRegistrar } from '@/features/admin/pagoMasivo'
import { esLaInicial } from '@/features/admin/rotuloDeCuota'

/** `agenda` solo entra a superadmin › Agenda (20261022220100); `capacitador`, a la Agenda y a Clínicas (20261102130100); `cobranza`, a Por cobrar (20261118120100); `driver`, solo a la ruta del día de Helios Lab (`/lab/ruta`). */
export type PlatformRole = 'operador' | 'super_admin' | 'agenda' | 'capacitador' | 'cobranza' | 'driver'

export type PlatformAdmin = {
  userId: string
  role: PlatformRole
  fullName: string | null
}

/**
 * Devuelve el contexto de super admin del usuario, o null si no lo es.
 *
 * La guardia real está en la base: `is_platform_admin()` la comprueban las
 * RLS y cada RPC. Esto solo evita enseñar un panel que fallaría al usarse.
 */
export async function fetchPlatformAdmin(): Promise<PlatformAdmin | null> {
  const { data, error } = await supabase
    .from('platform_admins')
    .select('user_id, role, full_name')
    .eq('is_active', true)
    .maybeSingle()

  if (error) throw error
  if (!data) return null

  return {
    userId: data.user_id as string,
    role: data.role as PlatformRole,
    fullName: (data.full_name as string | null) ?? null,
  }
}

export type PaymentReportStatus =
  | 'reported'
  | 'in_review'
  | 'reconciled'
  | 'rejected'
  | 'duplicate'

/**
 * Los cinco estados de un pago reportado, para cuando hace falta la cola
 * entera y no un tramo de ella. También es la lista con la que se valida el
 * estado que llega del servidor.
 */
export const ESTADOS_COLA: PaymentReportStatus[] = [
  'reported',
  'in_review',
  'reconciled',
  'rejected',
  'duplicate',
]

/** Una cuota que salda este pago, dentro de su compra. */
export type QueueInstallment = {
  installmentId: string
  sequence: number
  /**
   * El importe con el que la cuota entró en la cotización, congelado ese día.
   *
   * Es contra este —y no contra `amountUsd`— contra el que concilia el
   * servidor. Que difieran significa que la cuota cambió después de cotizar y
   * que el pago se va a rechazar solo: enseñarlo evita buscar el motivo a mano.
   */
  quotedUsd: number
  /**
   * El desglose de `quotedUsd`: facturado (sin comisión) y Comisión Helios + IVA
   * (= cotizado − facturado). `null` en una base sin 20260927697000.
   */
  financedUsd?: number | null
  feeUsd?: number | null
  amountUsd: number
  dueDate: string
  status: 'pending' | 'paid'
  daysOverdue: number
  /** Otros reportes que también tocaron esta cuota (rechazados incluidos). */
  otherReports: number
}

/** La compra de la que salen las cuotas: es lo que el operador reconoce. */
export type QueuePurchase = {
  chargeId: string
  orderNumber: number | null
  merchantId: string
  merchantName: string
  branchName: string
  chargeAmountUsd: number
  chargeStatus: string
  businessDate: string | null
  confirmedAt: string | null
  /**
   * Cuántas cuotas tiene la compra para ESTE usuario. Con inicial cuenta
   * también la cuota 0: el «de 2» sale de `cuotasDelPlanDe`.
   */
  installmentsTotal: number
  /** La inicial de la orden, en % (null o 0 = sin inicial). */
  downPaymentPct: number | null
  installments: QueueInstallment[]
}

export type QueueLateFee = {
  lateFeeId: string
  amountUsd: number
  daysLate: number
  businessDate: string
  installmentId: string | null
  sequence: number | null
  orderNumber: number | null
  merchantName: string | null
  /**
   * El cargo de una cuota que ya no viaja en este pago —porque se pagó antes—
   * o uno del modelo por episodio, sin cuota. Va con el siguiente pago sea cual
   * sea, así que aparece "suelto" y hay que decir por qué.
   */
  orphan: boolean
}

export type QueueItem = {
  reportId: string
  status: PaymentReportStatus
  createdAt: string
  method: string
  bank: string | null
  reference: string | null
  payerDocument: string | null
  payerPhone: string | null
  note: string | null
  /** Cuándo se aprobó o rechazó. `null` mientras espera (también «en revisión»). */
  reviewedAt: string | null
  /** Quién lo decidió, o quién lo marcó para revisar si sigue abierto. */
  reviewedByName: string | null
  amountUsd: number
  amountVes: number
  fxRate: number
  installmentCount: number
  /** Lo que suman las cuotas. El resto del importe son cargos por mora. */
  installmentsUsd: number
  /**
   * La parte del importe que NO son cuotas: los cargos por mora que viajaban en
   * la cotización, sumados (docs/00-BASES §2.4). 0 en la mayoría.
   *
   * Desde el 2026-09-02 pueden ser varios —€2 por cada cuota retrasada—, así
   * que esto es un total y no un cargo suelto. Sin enseñarlo, el importe no
   * cuadra con ninguna suma de cuotas y el operador marca como sospechoso un
   * pago perfectamente correcto.
   */
  lateFeeUsd: number
  /**
   * El desglose de `installmentsUsd`: facturado (sin comisión) de todas sus cuotas
   * y Comisión Helios + IVA. `null` en una base sin 20260927697000.
   */
  installmentsFinancedUsd?: number | null
  installmentsFeeUsd?: number | null
  /**
   * La moneda y la tasa de cada parte del pago (20261027000000): lo de
   * órdenes en euros se cotizó a la tasa BCV del euro (`fxRateEur`) y son
   * `amountEur` euros; lo demás, y los cargos por atraso, a la del dólar
   * (`fxRate`). `usdPartUsd` + `eurPartUsd` = `amountUsd`, en dólares del
   * libro. `undefined` en una base sin la migración: todo en dólares.
   */
  monedas?: Moneda[]
  fxRateEur?: number | null
  amountEur?: number | null
  usdPartUsd?: number
  eurPartUsd?: number
  userId: string
  fullName: string | null
  phone: string | null
  userDocument: string | null
  userStatus: string
  userLevel: number | null
  /**
   * Cuántos OTROS reportes no rechazados comparten banco + referencia.
   * Con referencias de 6 dígitos esto es sospecha, no prueba — ver
   * docs/00-BASES §3.7.
   */
  referenceCollisions: number
  /**
   * Movimientos del estado de cuenta importado que encajan con este reporte
   * (referencia + monto + fecha, las tres a la vez).
   *
   * 1 = verificado contra el banco. 0 = no aparece, o no se ha importado el
   * estado de cuenta de ese día. Más de 1 = mirarlo a mano.
   */
  statementMatches: number
  /**
   * De esos, los que todavía pueden respaldarlo: ni respaldan ya otro pago ni
   * se descartaron. Es lo que decide si el cotejo es verde.
   */
  statementMatchesAvailable: number
  /** El movimiento del extracto que respaldó la aprobación; `null` si ninguno. */
  statementLine: MovimientoDelExtracto | null
  /**
   * Quién del equipo lo registró (Helios: el paciente no reporta, lo registra
   * el equipo con `admin_register_payment`). `null` si la base no lo manda.
   * Con el doble control, esa persona no puede aprobarlo.
   */
  registeredById?: string | null
  registeredByName?: string | null
  /** La ruta de la captura en `payment-receipts`, si se subió. */
  receiptPath?: string | null
  /** Qué salda este pago, agrupado por compra. */
  purchases: QueuePurchase[]
  lateFees: QueueLateFee[]
}

/**
 * La cola de conciliación, con el árbol entero detrás de cada pago.
 *
 * Sale de una RPC y no de la vista `payment_queue` porque lo que hace falta no
 * es una fila: es pago → compras → cuotas, más los cargos por mora. Un pago sin
 * saber de qué compra viene, de qué cuota y de quién no se puede aprobar; solo
 * se puede firmar.
 */
export async function fetchPaymentQueue(
  statuses: PaymentReportStatus[],
  /**
   * Acota SOLO los resueltos (aprobados, rechazados, duplicados) por el día
   * operativo en que se revisaron. Los pendientes salen enteros siempre.
   * Cualquiera de los dos extremos puede faltar; al revés, la base responde
   * «El rango de fechas está al revés».
   */
  rango: { desde?: string; hasta?: string } = {},
): Promise<QueueItem[]> {
  const { data, error } = await supabase.rpc('admin_payment_queue', {
    p_statuses: statuses,
    p_from: rango.desde ?? null,
    p_to: rango.hasta ?? null,
  })

  if (error) throw error

  return comoLista(data).map(aQueueItem)
}

/**
 * Un pago de la cola, ya tipado.
 *
 * Lo usan la cola y la ficha (`admin_payment_report` devuelve exactamente un
 * elemento de la cola), así que las dos leen el pago con la misma función y
 * no pueden divergir.
 */
export function aQueueItem(raw: unknown): QueueItem {
  const row = comoFila(raw)
  const user = comoFila(row.user)

  return {
    reportId: String(row.report_id),
    status: unoDe(ESTADOS_COLA, row.status) ?? 'reported',
    createdAt: String(row.created_at),
    method: String(row.method),
    bank: textoONulo(row.bank),
    reference: textoONulo(row.reference),
    payerDocument: textoONulo(row.payer_document),
    payerPhone: textoONulo(row.payer_phone),
    note: textoONulo(row.rejection_note),
    reviewedAt: textoONulo(row.reviewed_at),
    reviewedByName: textoONulo(row.reviewed_by_name),
    amountUsd: Number(row.amount_usd),
    amountVes: Number(row.amount_ves),
    fxRate: Number(row.fx_rate),
    installmentCount: Number(row.installment_count),
    installmentsUsd: Number(row.installments_usd),
    lateFeeUsd: numeroONulo(row.late_fee_usd) ?? 0,
    installmentsFinancedUsd: numeroONulo(row.installments_financed_usd),
    installmentsFeeUsd: numeroONulo(row.installments_fee_usd),
    monedas: Array.isArray(row.monedas) ? row.monedas.map(leerMoneda) : undefined,
    fxRateEur: numeroONulo(row.fx_rate_eur),
    amountEur: numeroONulo(row.amount_eur),
    usdPartUsd: numeroONulo(row.usd_part_usd) ?? undefined,
    eurPartUsd: numeroONulo(row.eur_part_usd) ?? undefined,
    userId: String(user.user_id),
    fullName: textoONulo(user.full_name),
    phone: textoONulo(user.phone_e164),
    userDocument: textoONulo(user.document_number),
    userStatus: String(user.status),
    userLevel: numeroONulo(user.level),
    referenceCollisions: Number(row.reference_collisions),
    statementMatches: Number(row.statement_matches),
    // Sin el campo (una base sin la migración 145000), todos cuentan como libres.
    statementMatchesAvailable: numeroONulo(row.statement_matches_available) ?? Number(row.statement_matches),
    statementLine: leerMovimiento(row.statement_line),
    registeredById: textoONulo(row.registered_by),
    registeredByName: textoONulo(row.registered_by_name),
    receiptPath: textoONulo(row.receipt_path),
    purchases: comoLista(row.purchases).map((compra) => {
      const p = comoFila(compra)
      return {
        chargeId: String(p.charge_id),
        orderNumber: numeroONulo(p.order_number),
        merchantId: String(p.merchant_id),
        merchantName: String(p.merchant_name),
        branchName: String(p.branch_name),
        chargeAmountUsd: Number(p.charge_amount_usd),
        chargeStatus: String(p.charge_status),
        businessDate: textoONulo(p.business_date),
        confirmedAt: textoONulo(p.confirmed_at),
        installmentsTotal: Number(p.installments_total),
        downPaymentPct: numeroONulo(p.down_payment_pct),
        installments: comoLista(p.installments).map((cuota) => {
          const i = comoFila(cuota)
          return {
            installmentId: String(i.installment_id),
            sequence: Number(i.sequence),
            quotedUsd: Number(i.quoted_usd),
            financedUsd: numeroONulo(i.financed_usd),
            feeUsd: numeroONulo(i.fee_usd),
            amountUsd: Number(i.amount_usd),
            dueDate: String(i.due_date),
            status: i.status === 'paid' ? ('paid' as const) : ('pending' as const),
            // La inicial (cuota 0) nunca está vencida: la base ya la manda en
            // 0 (docs/01 «La inicial»); esto es solo defensa.
            daysOverdue: esLaInicial(Number(i.sequence)) ? 0 : Number(i.days_overdue),
            otherReports: Number(i.other_reports),
          }
        }),
      }
    }),
    lateFees: comoLista(row.late_fees).map((cargo) => {
      const f = comoFila(cargo)
      return {
        lateFeeId: String(f.late_fee_id),
        amountUsd: Number(f.amount_usd),
        daysLate: Number(f.days_late),
        businessDate: String(f.business_date),
        installmentId: textoONulo(f.installment_id),
        sequence: numeroONulo(f.sequence),
        orderNumber: numeroONulo(f.order_number),
        merchantName: textoONulo(f.merchant_name),
        orphan: Boolean(f.orphan),
      }
    }),
  }
}

export async function reconcilePayment(params: {
  reportId: string
  approve: boolean
  note?: string
  /**
   * El movimiento del extracto que respalda la aprobación. Sin él, la base
   * liga el único candidato libre si lo hay; con varios, exige el motivo de
   * «aprobar sin cotejo».
   */
  statementLineId?: string
}): Promise<void> {
  const { error } = await supabase.rpc('admin_reconcile_payment', {
    p_report_id: params.reportId,
    p_approve: params.approve,
    p_note: params.note ?? null,
    p_statement_line_id: params.statementLineId ?? null,
  })
  if (error) throw error
}

export async function flagForReview(reportId: string, note: string): Promise<void> {
  const { error } = await supabase.rpc('admin_flag_for_review', {
    p_report_id: reportId,
    p_note: note,
  })
  if (error) throw error
}

// ── Comercios ──────────────────────────────────────────────────────────────

/**
 * Las categorías de una clínica (`merchant_category`). Los valores médicos
 * los añade la migración H8 (plan §4.4), y `cosmetologia` la de 2026-10-06
 * (Helios cubre medicina, odontología y cosmetología); los de Ronda (`discoteca`,
 * `conciertos`) siguen en el enum de la base pero el panel no los ofrece, y
 * si llegara uno se lee como «sin categoría».
 */
export type MerchantCategory =
  | 'clinica'
  | 'consultorio'
  | 'odontologia'
  | 'cosmetologia'
  | 'laboratorio'
  | 'imagenes'
  | 'otros'

export const MERCHANT_CATEGORY_LABEL: Record<MerchantCategory, string> = {
  clinica: 'Clínica',
  consultorio: 'Consultorio',
  odontologia: 'Odontología',
  cosmetologia: 'Cosmetología',
  laboratorio: 'Laboratorio',
  imagenes: 'Imágenes',
  otros: 'Otros',
}

/** En el orden en que se ofrecen al dar de alta o editar una clínica. */
export const CATEGORIAS_CLINICA: ReadonlyArray<MerchantCategory> = [
  'clinica',
  'consultorio',
  'odontologia',
  'cosmetologia',
  'laboratorio',
  'imagenes',
  'otros',
]

/** Una categoría de la base, o `null` si no es de las de Helios. */
export function comoCategoria(v: unknown): MerchantCategory | null {
  return CATEGORIAS_CLINICA.find((c) => c === v) ?? null
}

export type MerchantRow = {
  id: string
  name: string
  legalName: string | null
  taxId: string | null
  status: 'active' | 'paused' | 'terminated'
  createdAt: string
  staffCount: number
  salesCount: number
  /** Los últimos 30 días. El total histórico no distingue al local que vende
   *  todas las noches del que vendió mucho hace un año y ya no abre. */
  sales30d: number
  financed30d: number
  /** La categoría médica, la ciudad y el logo (opcional). `handle` y
   *  `socialUrl` son columnas heredadas de Ronda, de la app que Helios no
   *  tiene: se leen pero no se enseñan ni se editan. */
  category: MerchantCategory | null
  city: string | null
  handle: string | null
  logoUrl: string | null
  socialUrl: string | null
  /** Comercio de prueba: todo lo que se venda en él queda fuera de las cifras. */
  isTest: boolean
  /** El médico titular (`merchants.owner_name`); null si el alta no lo trajo. */
  ownerName: string | null
  /** El nombre del consultorio o centro médico, un dato secundario: `name` es
   *  el del médico titular («Dra. Ana Lara», 20261029190000). */
  consultorio: string | null
  /** El teléfono del perfil del médico (`merchants.phone`), tal como se cargó. */
  phone: string | null
  /** Centro médico al que pertenece el especialista, si aplica (`merchants.medical_center_id`). */
  medicalCenterId: string | null
  medicalCenterName: string | null
  medicalCenterPhone: string | null
  contactPhone: string | null
}

export async function fetchMerchants(): Promise<MerchantRow[]> {
  const { data, error } = await supabase
    .from('merchant_directory')
    .select('*')
    .order('created_at', { ascending: false })

  if (error) throw error

  return data.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    legalName: (row.legal_name as string | null) ?? null,
    taxId: (row.tax_id as string | null) ?? null,
    status: row.status as MerchantRow['status'],
    createdAt: row.created_at as string,
    staffCount: Number(row.staff_count),
    salesCount: Number(row.sales_count),
    sales30d: Number(row.sales_30d ?? 0),
    financed30d: Number(row.financed_30d ?? 0),
    isTest: Boolean(row.is_test),
    category: comoCategoria(row.category),
    city: (row.city as string | null) ?? null,
    handle: (row.handle as string | null) ?? null,
    logoUrl: (row.logo_url as string | null) ?? null,
    socialUrl: (row.social_url as string | null) ?? null,
    ownerName: (row.owner_name as string | null) ?? null,
    consultorio: textoONulo(row.consultorio),
    phone: textoONulo(row.phone),
    medicalCenterId: textoONulo(row.medical_center_id),
    medicalCenterName: textoONulo(row.medical_center_name),
    medicalCenterPhone: textoONulo(row.medical_center_phone),
    contactPhone: textoONulo(row.contact_phone),
  }))
}

// El alta y la baja de personal viven en `features/merchant/staff.ts`: las
// hacen el equipo de Ronda Y el gerente del local, así que no son del cliente
// de admin.

// ── Pagos al comercio ──────────────────────────────────────────────────────

/**
 * Lo que se le debe a cada comercio, con el pago de hoy delante.
 *
 * Desde el 2026-10-06 a la clínica se le paga a diario, cada liquidación en su
 * día de pago: la consulta a los días 8 y 15 de la orden, en todas las órdenes
 * y sin depender del vencimiento de la cuota (desde el 2026-11-06, días 14 y 28
 * en las nuevas), y la comisión de la secretaria junto con la primera mitad. El
 * «cierre» de las RPC (`next_run_date`, `run_date`) es el pago de un día.
 *
 * `accruedUsd` son filas reales de `settlements`; `upcomingUsd` es la mitad que
 * todavía no se ha devengado y por tanto no existe en ninguna tabla. Se piden a una
 * RPC y no a la vista `merchant_payables` porque la previsión necesita leer
 * `installments` y la vista es `security_invoker`: la misma consulta desde el
 * panel del comercio volvería en cero sin dar error.
 */
/** Una fila de pagos puede ser un médico independiente o un centro médico consolidado. */
export type TipoDeEntidadPago = 'merchant' | 'center'

export type MerchantPayable = {
  /** `'center'` en una fila consolidada de centro médico; `'merchant'` en un médico independiente. */
  entityType?: TipoDeEntidadPago
  merchantId: string | null
  medicalCenterId?: string | null
  medicalCenterName?: string | null
  /** Cantidad de especialistas con saldo en la fila (1 en médicos independientes). */
  doctorsCount?: number
  merchantName: string
  /**
   * El médico titular con su título («Dra. Nadia Khabbaze»): es como lo conoce
   * el equipo y va delante del nombre de la clínica. Sin titular, el nombre de
   * la clínica. `undefined` si la base no lo manda.
   */
  doctorName?: string
  taxId: string | null
  /** Local de prueba: su fila se ve, con etiqueta, pero no suma en las cifras. */
  isTest: boolean
  /** Día operativo de hoy, de medianoche a medianoche en Caracas. */
  todayDate: string
  /** El día del próximo pago: hoy (se paga a diario). */
  nextRunDate: string
  /** Lo que hay que transferirle hoy, con lo atrasado. */
  nextRunUsd: number
  accruedUsd: number
  accruedCount: number
  /** Pagos de días anteriores que siguen sin transferirse. Eso sí es un atraso. */
  overdueUsd: number
  oldestDueDate: string | null
  /** Mitades que aún no se han devengado: se le deberán, pero todavía no toca. */
  upcomingUsd: number
  totalPendingUsd: number
  /** Cuándo salió la última transferencia, y de cuánto. Es la primera pregunta
   *  del gerente que llama. */
  lastPayoutOn: string | null
  lastPayoutUsd: number | null
  /**
   * Lo que sale hoy partido en consultas y comisiones del personal
   * (contrato §2.5). `null` si la base no lo manda.
   */
  desglose?: ConsultasYComisiones | null
  /**
   * El próximo pago, el primer día DESPUÉS del de hoy con algo que
   * transferirle: las mitades de la consulta (también las que el cron todavía
   * no ha creado) y las comisiones de ese día, sumadas (20261022100000).
   * `null` si no hay nada más adelante.
   */
  proximoPago?: ({ fecha: string; usd: number } & ConsultasYComisiones) | null
  /**
   * Las monedas de lo que se le debe, dólares primero (20261026235000): cada
   * parte se le paga en bolívares a la tasa BCV de la suya. `undefined` si la
   * base no lo manda.
   */
  monedas?: Moneda[]
  /** De lo que sale hoy, lo que va a la tasa del euro, en euros. */
  nextRunEur?: number
}

export async function fetchMerchantPayables(): Promise<MerchantPayable[]> {
  const { data, error } = await supabase.rpc('admin_merchant_payables')

  if (error) throw error

  return (data as Array<Record<string, unknown>>).map((row) => ({
    entityType: row.entity_type === 'center' ? 'center' : 'merchant',
    merchantId: textoONulo(row.merchant_id),
    medicalCenterId: textoONulo(row.medical_center_id),
    medicalCenterName: textoONulo(row.medical_center_name),
    doctorsCount: numeroONulo(row.doctors_count) ?? 1,
    merchantName: row.merchant_name as string,
    doctorName: (row.doctor_name as string | null) ?? (row.merchant_name as string),
    taxId: (row.tax_id as string | null) ?? null,
    isTest: Boolean(row.is_test),
    todayDate: String(row.today_date),
    nextRunDate: String(row.next_run_date),
    nextRunUsd: Number(row.next_run_usd ?? 0),
    accruedUsd: Number(row.accrued_usd ?? 0),
    accruedCount: Number(row.accrued_count ?? 0),
    overdueUsd: Number(row.overdue_usd ?? 0),
    oldestDueDate: (row.oldest_due_date as string | null) ?? null,
    upcomingUsd: Number(row.upcoming_usd ?? 0),
    totalPendingUsd: Number(row.total_pending_usd ?? 0),
    lastPayoutOn: (row.last_payout_on as string | null) ?? null,
    lastPayoutUsd: row.last_payout_usd == null ? null : Number(row.last_payout_usd),
    // Lo de HOY partido: `consultas_usd`/`comisiones_usd` son todo lo devengado
    // (también lo que sale otro día) y bajo «Sale hoy» enseñaban comisiones
    // que no tocaban.
    desglose: leerConsultasYComisiones({
      consultas_usd: row.next_run_consultas_usd,
      comisiones_usd: row.next_run_comisiones_usd,
    }),
    proximoPago:
      row.next_pay_date == null
        ? null
        : {
            fecha: String(row.next_pay_date),
            usd: Number(row.next_pay_usd ?? 0),
            consultasUsd: Number(row.next_pay_consultas_usd ?? 0),
            comisionesUsd: Number(row.next_pay_comisiones_usd ?? 0),
          },
    monedas: Array.isArray(row.monedas) ? row.monedas.map(leerMoneda) : undefined,
    nextRunEur: Number(row.next_run_eur ?? 0),
  }))
}

/** `staff_commission`: la comisión del personal de la clínica (plan §6), que se paga en la misma transferencia. */
export type SettlementReason = 'advance' | 'scheduled_installment' | 'on_collection' | 'staff_commission'

export type SettlementStatus = 'pending' | 'partial' | 'paid'

export type Settlement = {
  id: string
  reason: SettlementReason
  status: SettlementStatus
  /** Lo que se devengó. En una parcial NO es lo que falta: eso es `pendingUsd`. */
  amountUsd: number
  paidUsd: number
  /** Lo que queda por transferir de esta línea. Es lo que se suma y lo que se paga. */
  pendingUsd: number
  /**
   * La moneda de su orden (2026-10-07). A la clínica se le paga en bolívares
   * a la tasa BCV de ESA moneda del día del pago; las cifras `Usd` siguen
   * siendo dólares.
   */
  currency: Moneda
  /** Lo devengado, lo pagado y lo que falta, en la moneda de su orden. */
  amountCur: number
  paidCur: number
  pendingCur: number
  /** Lo que falta, en bolívares de hoy a la tasa de su moneda. `null` sin tasa. */
  pendingVesHoy: number | null
  /** El número de la orden del consumo, que es como lo llama el local. */
  orderNumber: number | null
  dueDate: string
  /** Ya le tocaba cobrar. Al comercio se le liquida por fecha, se retrase o
   *  no el usuario (docs/05 §3). */
  isDue: boolean
  /**
   * Entra en el pago de hoy (con lo atrasado).
   *
   * No es lo mismo que `isDue` y por eso existe: lo que ya está vencido puede
   * tener su día de pago mañana (`runDate`). Marcarlo sería adelantarle un día
   * a la clínica.
   */
  inNextRun: boolean
  /** El día concreto en que se paga esta liquidación. Lo dice la base; no se calcula de `dueDate` ni de la cuota. */
  runDate: string
  /**
   * Una mitad de la consulta que todavía no es liquidación: no ha llegado su
   * fecha y el cron la creará ese día. Se enseña en su día de pago y, desde
   * el 2026-12-04, se puede pagar antes: viaja como adelanto (`chargeId` +
   * `dueDate`) y la base la crea y la paga en la misma transferencia
   * (`fetchMerchantUpcomingSettlements`).
   */
  porVencer?: boolean
  /** La orden de una mitad por vencer: con su `dueDate`, lo que la identifica. */
  chargeId?: string
  /**
   * La tasa BCV de su moneda hoy, en bolívares por unidad: la del euro en una
   * de una orden en euros, la del dólar si no. Es a la que se le paga hoy al
   * médico. `null` sin tasa cargada.
   */
  tasaHoy: number | null
  /**
   * Cómo pagó el paciente la cuota que liquida esta línea (20261026235000).
   * `null` en la comisión del personal, que no viene de ninguna cuota. Se le
   * paga al médico pague o no el paciente: esto es para saber a qué tasa
   * entró el dinero, no una condición.
   */
  cuotaDelPaciente: {
    cuotas: number
    pagadas: number
    /** Día (Caracas) del último pago; `null` si todavía no paga. */
    pagoEl: string | null
    /** La tasa con la que pagó, en bolívares por unidad de `currency`. */
    tasa: number | null
  } | null
  /** Si ya se le transfirió: el día y la tasa de su moneda con la que salió. */
  transferida: { el: string | null; tasa: number | null } | null
}

/** Lo de la cuota del paciente y de la transferencia, como lo manda la base. */
function leerTasasDeLaLinea(
  row: Record<string, unknown>,
): Pick<Settlement, 'tasaHoy' | 'cuotaDelPaciente' | 'transferida'> {
  return {
    tasaHoy: numeroONulo(row.tasa_hoy),
    cuotaDelPaciente:
      row.cuotas == null
        ? null
        : {
            cuotas: Number(row.cuotas),
            pagadas: Number(row.cuotas_pagadas ?? 0),
            pagoEl: textoONulo(row.paciente_pago_el),
            tasa: numeroONulo(row.paciente_tasa),
          },
    transferida:
      row.pagado_el == null && row.pagado_tasa == null
        ? null
        : { el: textoONulo(row.pagado_el), tasa: numeroONulo(row.pagado_tasa) },
  }
}

/**
 * Las mitades de la consulta por vencer de una clínica: las que el cron creará
 * al llegar su fecha y que hoy solo cuentan en «Por pagar en los próximos
 * días». Mismo cálculo que esa cifra (20261021220000), una línea por mitad,
 * con la forma de una liquidación para ponerla en su día de pago. No tienen
 * id en la base: el suyo es inventado y no viaja en `p_settlement_ids`; para
 * pagarlas antes se mandan como adelanto (`reportMerchantPayout`).
 */
export async function fetchMerchantUpcomingSettlements(merchantId: string): Promise<Settlement[]> {
  const { data, error } = await supabase.rpc('admin_merchant_upcoming_settlements', {
    p_merchant_id: merchantId,
  })
  if (error) throw error

  return (data as Array<Record<string, unknown>>).map((row) => {
    const amountUsd = Number(row.amount_usd)
    const amountCur = Number(row.amount_cur ?? row.amount_usd)
    return {
      id: `por-vencer:${String(row.charge_id)}:${String(row.due_date)}`,
      chargeId: String(row.charge_id),
      reason: row.reason as SettlementReason,
      status: 'pending' as const,
      amountUsd,
      paidUsd: 0,
      pendingUsd: amountUsd,
      currency: leerMoneda(row.currency),
      amountCur,
      paidCur: 0,
      pendingCur: amountCur,
      pendingVesHoy: row.pending_ves_hoy == null ? null : Number(row.pending_ves_hoy),
      orderNumber: row.order_number == null ? null : Number(row.order_number),
      dueDate: String(row.due_date),
      isDue: false,
      inNextRun: false,
      runDate: String(row.run_date),
      porVencer: true,
      ...leerTasasDeLaLinea(row),
    }
  })
}

/**
 * Las liquidaciones de un comercio.
 *
 * Sin `runDate`, lo que se le debe hoy venga del día de pago que venga —lo
 * que necesita la tarea diaria—. Con `runDate`, las de ese día de pago y solo
 * ésas, incluidas las ya transferidas: un pago saldado tiene que poder contar
 * qué pasó, no quedarse en blanco.
 */
export async function fetchMerchantSettlements(
  merchantId: string,
  runDate?: string,
): Promise<Settlement[]> {
  const { data, error } = await supabase.rpc('admin_merchant_settlements', {
    p_merchant_id: merchantId,
    p_run_date: runDate ?? null,
  })
  if (error) throw error

  return (data as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id),
    reason: row.reason as SettlementReason,
    status: row.status as SettlementStatus,
    amountUsd: Number(row.amount_usd),
    paidUsd: Number(row.paid_usd ?? 0),
    pendingUsd: Number(row.pending_usd ?? 0),
    currency: leerMoneda(row.currency),
    amountCur: Number(row.amount_cur ?? row.amount_usd),
    paidCur: Number(row.paid_cur ?? row.paid_usd ?? 0),
    pendingCur: Number(row.pending_cur ?? row.pending_usd ?? 0),
    pendingVesHoy: row.pending_ves_hoy == null ? null : Number(row.pending_ves_hoy),
    orderNumber: row.order_number == null ? null : Number(row.order_number),
    dueDate: String(row.due_date),
    isDue: Boolean(row.is_due),
    inNextRun: Boolean(row.in_next_run),
    runDate: String(row.run_date),
    ...leerTasasDeLaLinea(row),
  }))
}

/**
 * Un día de pago con filas: el día, lo que vencía la víspera, lo que salió del
 * banco y lo que quedó a deber.
 *
 * Cada liquidación pertenece a un día de pago y solo a uno (la consulta, a los
 * 8 y a los 15 días de la orden; hasta el 2026-10-06 era el primer lunes
 * posterior). La base lo calcula al leer, así
 * que también lo pasado sale por días: hay una fila por cada día con pagos.
 */
export type SettlementRun = {
  runDate: string
  generadoUsd: number
  transferidoUsd: number
  pendienteUsd: number
  lineas: number
  comercios: number
  primerVencimiento: string
  ultimoVencimiento: string
  /** El pago de hoy. Lo dice el servidor, que es quien sabe qué día operativo es. */
  isNext: boolean
  /** Un día de pago que ya pasó: lo que quede sin pagar aquí es atraso de verdad. */
  isPast: boolean
  /** Lo de los locales de prueba, contado aparte y nunca dentro de lo de arriba. */
  pendientePruebaUsd: number
  lineasPrueba: number
}

export async function fetchSettlementRuns(): Promise<SettlementRun[]> {
  const { data, error } = await supabase.rpc('admin_settlement_runs')
  if (error) throw error

  return (data as Array<Record<string, unknown>>).map((row) => ({
    runDate: String(row.run_date),
    generadoUsd: Number(row.generado_usd ?? 0),
    transferidoUsd: Number(row.transferido_usd ?? 0),
    pendienteUsd: Number(row.pendiente_usd ?? 0),
    lineas: Number(row.lineas ?? 0),
    comercios: Number(row.comercios ?? 0),
    primerVencimiento: String(row.primer_vencimiento),
    ultimoVencimiento: String(row.ultimo_vencimiento),
    isNext: Boolean(row.is_next),
    isPast: Boolean(row.is_past),
    pendientePruebaUsd: Number(row.pendiente_prueba_usd ?? 0),
    lineasPrueba: Number(row.lineas_prueba ?? 0),
  }))
}

/** Un comercio o centro médico dentro de un día de pago concreto. Sin proyección: lo que fue. */
export type RunPayable = {
  entityType: TipoDeEntidadPago
  merchantId: string | null
  medicalCenterId: string | null
  doctorsCount: number
  merchantName: string
  taxId: string | null
  isTest: boolean
  generadoUsd: number
  transferidoUsd: number
  pendienteUsd: number
  lineas: number
  primerVencimiento: string
}

export async function fetchRunPayables(runDate: string): Promise<RunPayable[]> {
  const { data, error } = await supabase.rpc('admin_run_payables', {
    p_run_date: runDate,
  })
  if (error) throw error

  return (data as Array<Record<string, unknown>>).map((row) => ({
    entityType: row.entity_type === 'center' ? 'center' : 'merchant',
    merchantId: textoONulo(row.merchant_id),
    medicalCenterId: textoONulo(row.medical_center_id),
    doctorsCount: numeroONulo(row.doctors_count) ?? 1,
    merchantName: row.merchant_name as string,
    taxId: (row.tax_id as string | null) ?? null,
    isTest: Boolean(row.is_test),
    generadoUsd: Number(row.generado_usd ?? 0),
    transferidoUsd: Number(row.transferido_usd ?? 0),
    pendienteUsd: Number(row.pendiente_usd ?? 0),
    lineas: Number(row.lineas ?? 0),
    primerVencimiento: String(row.primer_vencimiento),
  }))
}

// Los medios y sus nombres viven en `liquidaciones.ts`, que es puro y se
// prueba; aquí se reexportan para no mover a quien ya los importa de aquí.
export { METODOS_DE_PAGO } from '@/features/admin/liquidaciones'
export type { PayoutMethod } from '@/features/admin/liquidaciones'

/** Una mitad por vencer que se paga antes de su día (2026-12-04). */
export type AdelantoDeMitad = { chargeId: string; dueDate: string }

/** Lo que contesta la base al registrar una transferencia, lo que se usa. */
export type PagoRegistrado = {
  /** El saldo a favor del médico que queda después de aplicarlo. */
  saldoUsd: number | null
  /** Cuántas mitades por vencer se crearon y pagaron por adelantado. */
  adelantadas: number | null
}

export async function reportMerchantPayout(params: {
  merchantId: string
  /** Las liquidaciones que ya existen. Puede ir vacía si hay adelantos. */
  settlementIds: string[]
  /**
   * Mitades por vencer que se pagan antes de su día: la base las crea y las
   * paga en la misma llamada. Solo viaja si hay alguna, para no pedirle el
   * parámetro a una base que todavía no lo tenga.
   */
  adelantos?: AdelantoDeMitad[]
  method: PayoutMethod
  reference?: string
  amountVes?: number
  /**
   * La tasa escrita a mano: la de la moneda de lo marcado. Si lo marcado
   * mezcla dólares y euros la base la rechaza; vacía, usa la BCV de cada
   * moneda del día del pago.
   */
  fxRate?: number
  note?: string
  /** Distinto de lo marcado. Menos: se reparte de la liquidación más antigua
   *  a la más nueva y la última que alcanza queda parcial. Más (2026-12-04):
   *  lo que sobra queda como saldo a favor del médico y la base lo aplica sola
   *  a lo siguiente que se le deba. Sin esto se paga todo lo marcado. */
  amountUsd?: number
  /** Cuándo salió del banco, que no es cuándo se registra. */
  paidOn?: string
  receiptPath?: string
}): Promise<PagoRegistrado> {
  const adelantos = params.adelantos ?? []
  const { data, error } = await supabase.rpc('admin_report_merchant_payout', {
    p_merchant_id: params.merchantId,
    p_settlement_ids: params.settlementIds,
    p_method: params.method,
    p_reference: params.reference ?? null,
    p_amount_ves: params.amountVes ?? null,
    p_fx_rate: params.fxRate ?? null,
    p_note: params.note ?? null,
    p_amount_usd: params.amountUsd ?? null,
    p_paid_on: params.paidOn ?? null,
    p_receipt_path: params.receiptPath ?? null,
    ...(adelantos.length > 0
      ? { p_adelantos: adelantos.map((a) => ({ charge_id: a.chargeId, due_date: a.dueDate })) }
      : {}),
  })
  if (error) throw error
  const r = (data ?? {}) as Record<string, unknown>
  return { saldoUsd: numeroONulo(r.saldo_usd), adelantadas: numeroONulo(r.adelantadas) }
}

/**
 * El saldo a favor de un médico (2026-12-04): lo que se le transfirió de más
 * y todavía no se ha descontado. La base lo aplica sola a las próximas
 * mitades, de la más antigua a la más nueva; esto es para verlo.
 */
export type SaldoAFavor = {
  saldoUsd: number
  /** Las transferencias de las que sale, con lo que queda de cada una. */
  transferencias: Array<{ payoutId: string; paidOn: string; amountUsd: number; saldoUsd: number }>
}

export async function fetchMerchantSaldoAFavor(merchantId: string): Promise<SaldoAFavor> {
  const { data, error } = await supabase.rpc('admin_merchant_saldo_a_favor', {
    p_merchant_id: merchantId,
  })
  if (error) throw error
  const r = (data ?? {}) as Record<string, unknown>
  return {
    saldoUsd: Number(r.saldo_usd ?? 0),
    transferencias: (Array.isArray(r.transferencias) ? (r.transferencias as Array<Record<string, unknown>>) : []).map(
      (t) => ({
        payoutId: String(t.payout_id),
        paidOn: String(t.paid_on),
        amountUsd: Number(t.amount_usd ?? 0),
        saldoUsd: Number(t.saldo_usd ?? 0),
      }),
    ),
  }
}

/**
 * Guarda el archivo de pago masivo que se va a bajar: sus filas, con las
 * liquidaciones exactas de cada clínica. Si los bolívares de una fila ya no
 * son los de hoy, la base no lo guarda y hay que volver a abrir la ventana.
 */
export async function createBulkPayout(params: {
  payDate: string
  description: string
  debitAccount: string
  lines: LineaParaGuardar[]
}): Promise<string> {
  const { data, error } = await supabase.rpc('admin_create_bulk_payout', {
    p_pay_date: params.payDate,
    p_description: params.description,
    p_debit_account: params.debitAccount,
    p_lines: params.lines,
  })
  if (error) throw error
  return String((data as { bulk_payout_id: string }).bulk_payout_id)
}

/**
 * Registra de una vez las transferencias de un archivo de pago masivo que el
 * banco ya procesó. Todo o nada; una línea ya registrada no se repite.
 */
export async function registerBulkPayout(params: {
  bulkPayoutId: string
  lines: LineaParaRegistrar[]
  note: string
}): Promise<{ registered: number; alreadyRegistered: number }> {
  const { data, error } = await supabase.rpc('admin_register_bulk_payout', {
    p_bulk_payout_id: params.bulkPayoutId,
    p_lines: params.lines,
    p_note: params.note,
  })
  if (error) throw error
  const r = data as { registered: number; already_registered: number }
  return { registered: Number(r.registered), alreadyRegistered: Number(r.already_registered) }
}

/**
 * Sube el comprobante de una transferencia a un local.
 *
 * El bucket es privado: dentro hay datos bancarios de un tercero. Solo el
 * panel escribe y solo el panel lee, y la lectura va siempre por un enlace
 * firmado que caduca.
 *
 * Devuelve la ruta, no una URL: lo que se guarda en la fila es la ruta, y el
 * enlace se pide en el momento de mirarlo.
 */
export async function uploadPayoutReceipt(params: {
  merchantId: string
  file: File
}): Promise<string> {
  const ext = params.file.name.split('.').pop()?.toLowerCase() ?? 'bin'
  const path = `${params.merchantId}/${Date.now()}.${ext}`

  const { error } = await supabase.storage
    .from('merchant-receipts')
    .upload(path, params.file, { contentType: params.file.type, upsert: false })

  if (error) throw error
  return path
}

/**
 * El histórico de transferencias a locales.
 *
 * Existía en la base desde agosto —`merchant_payouts`, con su medio, su
 * referencia, su fecha de banco y su comprobante— y no había forma de mirarlo:
 * el panel solo sabía escribir ahí. Lo único que se veía era «última
 * transferencia», en una columna de la tabla.
 *
 * `paidOn` es cuándo salió del banco y `businessDate` cuándo se registró en el
 * panel. Son distintas cada vez que alguien registra el lunes lo del viernes,
 * y la que se coteja contra el extracto es la primera.
 */
export type Payout = {
  entityType: TipoDeEntidadPago
  id: string
  merchantId: string | null
  medicalCenterId: string | null
  centerPayoutId: string | null
  doctorsCount: number
  merchantName: string
  isTest: boolean
  paidOn: string
  businessDate: string
  createdAt: string
  amountUsd: number
  amountVes: number | null
  /** La tasa del dólar del pago (la de la parte en dólares, si la hubo). */
  fxRate: number | null
  /** La parte que iba en euros, en euros, y su tasa. `null` si todo era en dólares. */
  amountEur: number | null
  fxRateEur: number | null
  method: PayoutMethod
  reference: string | null
  note: string | null
  tieneComprobante: boolean
  /** Quién la registró. Null si esa cuenta ya no es del equipo. */
  actorName: string | null
  /** Cuántas liquidaciones cubrió y entre qué vencimientos. */
  lineas: number
  primerVencimiento: string | null
  ultimoVencimiento: string | null
  /** Consultas y comisiones del personal, si la base las manda. */
  desglose?: ConsultasYComisiones | null
  /** Lo que de esta transferencia sigue como saldo a favor, si la base lo manda. */
  saldoUsd?: number | null
}

export type MerchantPayoutRow = Payout

export type PayoutFilters = {
  merchantId?: string | null
  from?: string | null
  to?: string | null
  method?: PayoutMethod | null
  limit?: number
}

export async function fetchMerchantPayouts(filters: PayoutFilters = {}): Promise<Payout[]> {
  const { data, error } = await supabase.rpc('admin_merchant_payouts', {
    p_merchant_id: filters.merchantId ?? null,
    p_from: filters.from ?? null,
    p_to: filters.to ?? null,
    p_method: filters.method ?? null,
    p_limit: filters.limit ?? 200,
  })
  if (error) throw error

  return (data as Array<Record<string, unknown>>).map(mapPayout)
}

function mapPayout(row: Record<string, unknown>): Payout {
  return {
    entityType: row.entity_type === 'center' ? 'center' : 'merchant',
    id: String(row.id),
    merchantId: textoONulo(row.merchant_id),
    medicalCenterId: textoONulo(row.medical_center_id),
    centerPayoutId: textoONulo(row.center_payout_id),
    doctorsCount: numeroONulo(row.doctors_count) ?? 1,
    merchantName: row.merchant_name as string,
    isTest: Boolean(row.is_test),
    paidOn: String(row.paid_on),
    businessDate: String(row.business_date),
    createdAt: String(row.created_at),
    amountUsd: Number(row.amount_usd ?? 0),
    amountVes: row.amount_ves == null ? null : Number(row.amount_ves),
    fxRate: row.fx_rate == null ? null : Number(row.fx_rate),
    amountEur: row.amount_eur == null ? null : Number(row.amount_eur),
    fxRateEur: row.fx_rate_eur == null ? null : Number(row.fx_rate_eur),
    method: row.method as PayoutMethod,
    reference: (row.reference as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    tieneComprobante: Boolean(row.tiene_comprobante),
    actorName: (row.actor_name as string | null) ?? null,
    lineas: Number(row.lineas ?? 0),
    primerVencimiento: (row.primer_vencimiento as string | null) ?? null,
    ultimoVencimiento: (row.ultimo_vencimiento as string | null) ?? null,
    desglose: leerConsultasYComisiones(row),
    saldoUsd: numeroONulo(row.saldo_usd),
  }
}

/** Una liquidación cubierta por una transferencia. */
export type PayoutItem = {
  settlementId: string
  reason: SettlementReason
  status: SettlementStatus
  /** Lo que ESTE pago le aplicó. Con un pago parcial no es su importe. */
  appliedUsd: number
  /** La moneda de la liquidación y lo aplicado en ella. */
  currency: Moneda
  appliedCur: number
  settlementUsd: number
  paidUsd: number
  pendingUsd: number
  dueDate: string
  runDate: string
  chargeId: string | null
  orderNumber: number | null
  chargeDate: string | null
  /** Se cubrió después, con el saldo a favor que dejó esta transferencia. */
  delSaldo?: boolean
}

export type PayoutDetail = {
  id: string
  paidOn: string
  businessDate: string
  createdAt: string
  amountUsd: number
  amountVes: number | null
  fxRate: number | null
  /** La parte que iba en euros, en euros, y su tasa. `null` si todo era en dólares. */
  amountEur: number | null
  fxRateEur: number | null
  method: PayoutMethod
  reference: string | null
  note: string | null
  receiptPath: string | null
  actorName: string | null
  merchant: {
    id: string
    name: string
    taxId: string | null
    isTest: boolean
    status: 'active' | 'paused' | 'terminated'
  }
  items: PayoutItem[]
  /** Consultas y comisiones del personal: de la base, o de las líneas. */
  desglose?: ConsultasYComisiones | null
  /** Lo que de esta transferencia sigue como saldo a favor, si la base lo manda. */
  saldoUsd?: number | null
}

export async function fetchPayoutDetail(payoutId: string): Promise<PayoutDetail> {
  const { data, error } = await supabase.rpc('admin_payout_detail', {
    p_payout_id: payoutId,
  })
  if (error) throw error

  const raw = data as Record<string, any>
  const items: PayoutItem[] = ((raw.items ?? []) as Array<Record<string, any>>).map((item) => ({
    settlementId: String(item.settlement_id),
    reason: item.reason as SettlementReason,
    status: item.status as SettlementStatus,
    appliedUsd: Number(item.applied_usd ?? 0),
    currency: leerMoneda(item.currency),
    appliedCur: Number(item.applied_cur ?? item.applied_usd ?? 0),
    settlementUsd: Number(item.settlement_usd ?? 0),
    paidUsd: Number(item.paid_usd ?? 0),
    pendingUsd: Number(item.pending_usd ?? 0),
    dueDate: String(item.due_date),
    runDate: String(item.run_date),
    chargeId: item.charge_id ?? null,
    orderNumber: item.order_number == null ? null : Number(item.order_number),
    chargeDate: item.charge_date ?? null,
    delSaldo: item.del_saldo === true,
  }))

  return {
    id: String(raw.id),
    paidOn: String(raw.paid_on),
    businessDate: String(raw.business_date),
    createdAt: String(raw.created_at),
    amountUsd: Number(raw.amount_usd ?? 0),
    amountVes: raw.amount_ves == null ? null : Number(raw.amount_ves),
    fxRate: raw.fx_rate == null ? null : Number(raw.fx_rate),
    amountEur: raw.amount_eur == null ? null : Number(raw.amount_eur),
    fxRateEur: raw.fx_rate_eur == null ? null : Number(raw.fx_rate_eur),
    method: raw.method as PayoutMethod,
    reference: raw.reference ?? null,
    note: raw.note ?? null,
    receiptPath: raw.receipt_path ?? null,
    actorName: raw.actor_name ?? null,
    merchant: {
      id: String(raw.merchant?.id),
      name: String(raw.merchant?.name),
      taxId: raw.merchant?.tax_id ?? null,
      isTest: Boolean(raw.merchant?.is_test),
      status: raw.merchant?.status as 'active' | 'paused' | 'terminated',
    },
    items,
    desglose: leerConsultasYComisiones(
      raw,
      items.map((i) => ({ reason: i.reason, amountUsd: i.appliedUsd })),
    ),
    saldoUsd: numeroONulo(raw.saldo_usd),
  }
}

/** Enlace firmado para mirar un comprobante. Caduca en diez minutos. */
export async function payoutReceiptUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from('merchant-receipts')
    .createSignedUrl(path, 600)
  if (error) throw error
  return data.signedUrl
}

// ── Estados de cuenta ──────────────────────────────────────────────────────

export type StatementLine = {
  moved_on: string
  reference: string
  amount_ves: number
  description?: string
}

export type ImportResult = {
  received: number
  inserted: number
  duplicates: number
}

export async function importStatement(
  bank: string,
  lines: StatementLine[],
  fileName?: string,
  rowsRead?: number,
): Promise<ImportResult> {
  const { data, error } = await supabase.rpc('admin_import_statement', {
    p_bank: bank,
    p_lines: lines,
    p_file_name: fileName ?? null,
    p_rows_read: rowsRead ?? null,
  })
  if (error) throw error

  const raw = data as Record<string, unknown>
  return {
    received: Number(raw.received),
    inserted: Number(raw.inserted),
    duplicates: Number(raw.duplicates),
  }
}

/**
 * Quién subió qué archivo y cuándo.
 *
 * `daysSinceLast` es null cuando nunca se importó nada: la pantalla tiene que
 * distinguir "hace mucho" de "nunca", que se resuelven distinto.
 */
export type StatementImport = {
  id: string
  bank: string
  fileName: string | null
  rowsRead: number
  deposits: number
  inserted: number
  duplicates: number
  importedAt: string
  importedByName: string
}

export async function fetchStatementImports(limit = 30): Promise<{
  lastImportAt: string | null
  daysSinceLast: number | null
  rows: StatementImport[]
}> {
  const { data, error } = await supabase.rpc('admin_statement_imports', {
    p_limit: limit,
  })
  if (error) throw error

  const raw = data as Record<string, any>
  return {
    lastImportAt: raw.last_import_at ?? null,
    daysSinceLast: raw.days_since_last == null ? null : Number(raw.days_since_last),
    rows: (raw.rows ?? []).map((r: Record<string, any>) => ({
      id: String(r.id),
      bank: String(r.bank),
      fileName: r.file_name ?? null,
      rowsRead: Number(r.rows_read),
      deposits: Number(r.deposits),
      inserted: Number(r.inserted),
      duplicates: Number(r.duplicates),
      importedAt: String(r.imported_at),
      importedByName: String(r.imported_by_name),
    })),
  }
}

/** Un movimiento del extracto importado, tal cual lo trae el banco. */
export type MovimientoDelExtracto = {
  id: string
  bank: string
  movedOn: string
  reference: string
  amountVes: number
  description: string | null
}

function leerMovimiento(v: unknown): MovimientoDelExtracto | null {
  if (v === null || v === undefined) return null
  const r = comoFila(v)
  return {
    id: String(r.id),
    bank: String(r.bank),
    movedOn: String(r.moved_on),
    reference: String(r.reference),
    amountVes: Number(r.amount_ves),
    description: textoONulo(r.description),
  }
}

export type StatementMatch = MovimientoDelExtracto & {
  differenceVes: number
  /** Se puede elegir para respaldar este pago. */
  disponible: boolean
  /** Es el que ya respalda a este pago. */
  ligado: boolean
  /** Se descartó como ajeno a los usuarios. */
  descartado: boolean
  /** El pago al que ya respalda, si es otro. */
  usadoPor: { reportId: string; userId: string; fullName: string | null } | null
}

/**
 * Los movimientos del extracto que tienen la referencia del pago.
 *
 * Por defecto, los que además cuadran en monto (±1 Bs, lo mismo que cuenta
 * `statement_matches` en la cola). Con `toleranciaVes` se ensancha el monto:
 * es la forma de encontrar la referencia que sí está en el banco pero por
 * otra cifra, que con la tolerancia normal no sale nunca.
 */
export async function fetchStatementMatches(
  reportId: string,
  toleranciaVes?: number,
): Promise<StatementMatch[]> {
  const { data, error } = await supabase.rpc('admin_statement_matches', {
    p_report_id: reportId,
    ...(toleranciaVes === undefined ? {} : { p_tolerance_ves: toleranciaVes }),
  })
  if (error) throw error

  return comoLista(data).map((fila) => {
    const row = comoFila(fila)
    const usado = row.used_by === null || row.used_by === undefined ? null : comoFila(row.used_by)
    return {
      id: String(row.id),
      bank: String(row.bank),
      movedOn: String(row.moved_on),
      reference: String(row.reference),
      amountVes: Number(row.amount_ves),
      description: textoONulo(row.description),
      differenceVes: Number(row.difference_ves),
      // Sin el campo (una base sin la migración 145000), libre como antes.
      disponible: row.available !== false,
      ligado: row.linked === true,
      descartado: row.discarded === true,
      usadoPor: usado
        ? { reportId: String(usado.report_id), userId: String(usado.user_id), fullName: textoONulo(usado.full_name) }
        : null,
    }
  })
}

// ── Editar comercios ───────────────────────────────────────────────────────

export type SettlementPolicy = 'scheduled' | 'on_collection'

export type MerchantTerms = {
  upfrontPct: number
  perInstallmentPct: number
  commissionPct: number
  policy: SettlementPolicy
  /**
   * La comisión por financiamiento que se le paga al personal de esta
   * clínica (plan §6). `null`: usa el parámetro global `staff_commission_usd`.
   */
  staffCommissionUsd: number | null
}

export type MerchantStaff = {
  userId: string
  name: string | null
  email: string | null
  /** Solo lo tienen las cuentas antiguas creadas antes de 2026-08-22, cuando
   *  el alta de personal buscaba por teléfono en vez de crear la cuenta. */
  phone: string | null
  role: 'gerente' | 'cajero' | 'inventario'
  branch: string | null
}

export type MerchantProfile = {
  category: MerchantCategory | null
  city: string | null
  handle: string | null
  logoUrl: string | null
  socialUrl: string | null
  /** El RIF se edita aquí para poder completar los comercios dados de alta
   *  antes de que fuera obligatorio. Vacío deja el que ya tenía. */
  taxId: string | null
}

/**
 * Los datos médicos y de contacto de una clínica (contrato §2.5). Se ponen en
 * el alta y se corrigen desde la ficha (`admin_set_merchant_profile`).
 */
export type DatosDeLaClinica = {
  specialty: string | null
  mppsNumber: string | null
  phone: string | null
  email: string | null
  address: string | null
  /** El nombre del consultorio o centro médico; el de la clínica es el de su titular. */
  consultorio: string | null
  /** Teléfono de contacto en el directorio (`merchants.contact_phone`). */
  contactPhone: string | null
  /** Centro médico al que pertenece el especialista (`merchants.medical_center_id`). */
  medicalCenterId: string | null
  medicalCenterName: string | null
  medicalCenterPhone: string | null
}

/** El médico titular de la clínica (`admin_set_merchant_owner`). */
export type TitularDeLaClinica = {
  ownerName: string | null
  ownerDocument: string | null
  collegeNumber: string | null
  /** El título delante de su nombre en los mensajes a sus pacientes. */
  doctorTitle: TituloDelMedico | null
  /** Cómo lo leen sus pacientes hoy: el título y el nombre del titular («Dra. Nadia Khabbaze Alfaro»). */
  doctorName: string | null
}

// El título vive con el alta (`clinicas.ts`), que también lo pide.
export { TITULOS_DEL_MEDICO } from '@/features/admin/clinicas/clinicas'
export type { TituloDelMedico } from '@/features/admin/clinicas/clinicas'

export type MerchantDetail = {
  profile: MerchantProfile
  datos: DatosDeLaClinica
  titular: TitularDeLaClinica
  /** `null` para el capacitador: la ficha le llega sin dinero. */
  terms: MerchantTerms | null
  staff: MerchantStaff[]
  /** Lo devengado y todavía sin transferir. Cerrar un comercio con esto por
   *  encima de cero está bloqueado en el servidor. */
  pendingUsd: number
}

export async function fetchMerchantDetail(merchantId: string): Promise<MerchantDetail> {
  const { data, error } = await supabase.rpc('admin_merchant_detail', {
    p_merchant_id: merchantId,
  })
  if (error) throw error

  const raw = data as Record<string, any>
  return {
    profile: {
      category: comoCategoria(raw.profile.category),
      city: (raw.profile.city as string | null) ?? null,
      handle: (raw.profile.handle as string | null) ?? null,
      logoUrl: (raw.profile.logo_url as string | null) ?? null,
      socialUrl: (raw.profile.social_url as string | null) ?? null,
      taxId: (raw.profile.tax_id as string | null) ?? null,
    },
    datos: {
      specialty: textoONulo(raw.profile.specialty),
      mppsNumber: textoONulo(raw.profile.mpps_number),
      phone: textoONulo(raw.profile.phone),
      email: textoONulo(raw.profile.email),
      address: textoONulo(raw.profile.address),
      consultorio: textoONulo(raw.profile.consultorio),
      contactPhone: textoONulo(raw.profile.contact_phone),
      medicalCenterId: textoONulo(raw.profile.medical_center_id),
      medicalCenterName: textoONulo(raw.profile.medical_center_name),
      medicalCenterPhone: textoONulo(raw.profile.medical_center_phone),
    },
    titular: {
      ownerName: textoONulo(raw.profile.owner_name),
      ownerDocument: textoONulo(raw.profile.owner_document),
      collegeNumber: textoONulo(raw.profile.college_number),
      doctorTitle: comoTitulo(raw.profile.doctor_title),
      doctorName: textoONulo(raw.profile.doctor_name),
    },
    // Al capacitador la ficha le llega sin dinero (20261102130100): sin
    // condiciones y sin lo que se le debe.
    terms: raw.terms == null ? null : {
      upfrontPct: Number(raw.terms.upfront_pct),
      perInstallmentPct: Number(raw.terms.per_installment_pct),
      commissionPct: Number(raw.terms.commission_pct),
      policy: raw.terms.policy as SettlementPolicy,
      staffCommissionUsd: numeroONulo(raw.terms.staff_commission_usd),
    },
    staff: (raw.staff as Array<Record<string, unknown>>).map((s) => ({
      userId: String(s.user_id),
      name: (s.name as string | null) ?? null,
      email: (s.email as string | null) ?? null,
      phone: (s.phone as string | null) ?? null,
      role: s.role as MerchantStaff['role'],
      branch: (s.branch as string | null) ?? null,
    })),
    pendingUsd: Number(raw.pending_usd ?? 0),
  }
}

/**
 * Para los datos médicos, la base entiende `null` = no tocar y `''` =
 * borrar (contrato §2.5). `cambiosDeDatos` traduce el formulario a eso.
 */
export function cambiosDeDatos(antes: DatosDeLaClinica, despues: DatosDeLaClinica) {
  const campo = (a: string | null, d: string | null): string | null => {
    const nuevo = (d ?? '').trim()
    return nuevo === (a ?? '').trim() ? null : nuevo
  }
  return {
    p_specialty: campo(antes.specialty, despues.specialty),
    p_mpps_number: campo(antes.mppsNumber, despues.mppsNumber),
    p_phone: campo(antes.phone, despues.phone),
    p_email: campo(antes.email, despues.email),
    p_address: campo(antes.address, despues.address),
    p_consultorio: campo(antes.consultorio, despues.consultorio),
  }
}

export async function setMerchantProfile(params: {
  merchantId: string
  profile: MerchantProfile
  /** Los datos médicos ya traducidos con `cambiosDeDatos`. Sin ellos, no se tocan. */
  datos?: ReturnType<typeof cambiosDeDatos>
}): Promise<void> {
  const { error } = await supabase.rpc('admin_set_merchant_profile', {
    p_merchant_id: params.merchantId,
    p_category: params.profile.category,
    p_city: params.profile.city,
    p_handle: params.profile.handle,
    p_logo_url: params.profile.logoUrl,
    p_social_url: params.profile.socialUrl,
    p_tax_id: params.profile.taxId,
    ...(params.datos ?? {}),
  })
  if (error) throw error
}

/**
 * Sube el logo del comercio al bucket `merchant-logos` y devuelve su URL
 * pública.
 *
 * Antes esto era un campo de texto donde se pegaba la URL de un CDN ajeno.
 * El problema no era la comodidad: el día que esa imagen desaparecía, la
 * tarjeta del local se quedaba vacía en la app y nadie se enteraba. Ahora la
 * imagen es nuestra.
 *
 * El nombre del archivo lleva la marca de tiempo a propósito. Con un nombre
 * fijo, reemplazar el logo no se vería: el navegador —y el CDN de Storage—
 * seguirían sirviendo el viejo desde su caché.
 */
export async function uploadMerchantLogo(params: {
  /** Id del comercio, o uno nuevo si todavía no existe (alta). */
  folder: string
  file: File
}): Promise<string> {
  // Se sube el thumbnail, no el original. Nadie va a ver ese logo a más de
  // 512 px, y quien lo descarga es un teléfono en el wifi de un bar.
  const thumbnail = await resizeToThumbnail(params.file)
  const path = `${params.folder}/logo-${Date.now()}.${thumbnail.extension}`

  const { error } = await supabase.storage
    .from('merchant-logos')
    .upload(path, thumbnail.blob, { contentType: thumbnail.blob.type, upsert: false })

  if (error) throw error

  const { data } = supabase.storage.from('merchant-logos').getPublicUrl(path)
  return data.publicUrl
}

export async function setMerchantStatus(params: {
  merchantId: string
  status: MerchantRow['status']
  note?: string
}): Promise<void> {
  const { error } = await supabase.rpc('admin_set_merchant_status', {
    p_merchant_id: params.merchantId,
    p_status: params.status,
    p_note: params.note ?? null,
  })
  if (error) throw error
}

export async function setSettlementTerms(params: {
  merchantId: string
  terms: MerchantTerms
  /** Desde cuándo. Nunca en el pasado: los consumos anteriores conservan las
   *  suyas, que es justo lo que arregla esto. */
  effectiveFrom?: string
  note?: string
}): Promise<void> {
  const { error } = await supabase.rpc('admin_set_settlement_terms', {
    p_merchant_id: params.merchantId,
    p_upfront_pct: params.terms.upfrontPct,
    p_per_installment_pct: params.terms.perInstallmentPct,
    p_commission_pct: params.terms.commissionPct,
    p_policy: params.terms.policy,
    p_staff_commission_usd: params.terms.staffCommissionUsd,
    p_effective_from: params.effectiveFrom ?? null,
    p_note: params.note ?? null,
  })
  if (error) throw error
}

/** El histórico de condiciones de un comercio, para explicar una venta vieja. */
export type TermsHistoryRow = {
  id: string
  upfrontPct: number
  perInstallmentPct: number
  commissionPct: number
  policy: SettlementPolicy
  /** `null`: el global de su momento. */
  staffCommissionUsd: number | null
  effectiveFrom: string
  note: string | null
  createdAt: string
  /** Falso si todavía no ha entrado en vigor. */
  isCurrentOrPast: boolean
  createdByName: string
}

export async function fetchMerchantTermsHistory(
  merchantId: string,
): Promise<TermsHistoryRow[]> {
  const { data, error } = await supabase.rpc('admin_merchant_terms_history', {
    p_merchant_id: merchantId,
  })
  if (error) throw error

  return (data as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id),
    upfrontPct: Number(row.upfront_pct),
    perInstallmentPct: Number(row.per_installment_pct),
    commissionPct: Number(row.commission_pct),
    policy: row.policy as SettlementPolicy,
    staffCommissionUsd: numeroONulo(row.staff_commission_usd),
    effectiveFrom: String(row.effective_from),
    note: (row.note as string | null) ?? null,
    createdAt: String(row.created_at),
    isCurrentOrPast: Boolean(row.is_current_or_past),
    createdByName: String(row.created_by_name),
  }))
}

/**
 * Las cifras de un local: volumen de la ventana, su cartera entera y su punto
 * de empate.
 *
 * El empate depende de su modalidad: por cobranza no se le adelanta nada, así
 * que lo único que se pierde en un impago es el fee y el umbral es mucho más
 * alto. Es la diferencia que el local compra cuando negocia.
 */
export type MerchantStats = {
  windowDays: number
  chargeCount: number
  /** Consumo de la ventana, sin el service fee. */
  financedUsd: number
  distinctUsers: number
  avgTicketUsd: number
  /**
   * Su cartera al cierre de hoy o, con `semana`, al cierre de esa semana.
   * Lo que se paga en cuotas (`…Usd` a secas) viene con sus dos partes
   * (`…FinancedUsd` + `…FeeUsd`): no se enseña nunca sin ellas. Las partes
   * son `null` si la base todavía no las manda (anterior a 20260927501000):
   * entonces no se inventan.
   */
  portfolio: {
    /** El día que hizo de «hoy» para decidir qué estaba vencido. */
    diaDeReferencia: string | null
    billedUsd: number
    paidUsd: number
    overdueUsd: number
    overdueFinancedUsd: number | null
    overdueFeeUsd: number | null
    /** Lo vivo (vencido + por vencer), sin lo dado por perdido. */
    openUsd: number
    openFinancedUsd: number | null
    openFeeUsd: number | null
    writtenOffUsd: number
    arrearsPct: number
    badDebtPct: number
    onTimePct: number | null
    dueCount: number
    onTimeCount: number
    overdueCount: number
  }
  breakEven: {
    policy: SettlementPolicy
    feeUsd: number
    atRiskUsd: number
    breakEvenPct: number | null
  }
}

/**
 * La respuesta de `admin_merchant_stats`, leída campo a campo: lo que falte
 * es cero o nulo, nunca un `NaN`. Lo vivo, si la base no lo manda, es lo
 * emitido menos lo pagado y lo perdido; sus partes no se deducen.
 */
export function leerMerchantStats(data: unknown): MerchantStats {
  const raw = comoFila(data)
  const p = comoFila(raw.portfolio)
  const b = comoFila(raw.break_even)
  const n = (v: unknown) => numeroONulo(v) ?? 0

  const billedUsd = n(p.billed_usd)
  const paidUsd = n(p.paid_usd)
  const writtenOffUsd = n(p.written_off_usd)
  const openUsd = numeroONulo(p.open_usd) ?? billedUsd - paidUsd - writtenOffUsd
  const overdueUsd = n(p.overdue_usd)

  return {
    windowDays: n(raw.window_days),
    chargeCount: n(raw.charge_count),
    financedUsd: n(raw.financed_usd),
    distinctUsers: n(raw.distinct_users),
    avgTicketUsd: n(raw.avg_ticket_usd),
    portfolio: {
      diaDeReferencia: textoONulo(p.dia_de_referencia),
      billedUsd,
      paidUsd,
      overdueUsd,
      overdueFinancedUsd: numeroONulo(p.overdue_financed_usd),
      overdueFeeUsd: numeroONulo(p.overdue_fee_usd),
      openUsd,
      openFinancedUsd: numeroONulo(p.open_financed_usd),
      openFeeUsd: numeroONulo(p.open_fee_usd),
      writtenOffUsd,
      arrearsPct: n(p.arrears_pct),
      badDebtPct: n(p.bad_debt_pct),
      onTimePct: numeroONulo(p.on_time_pct),
      dueCount: n(p.due_count),
      onTimeCount: n(p.on_time_count),
      overdueCount: n(p.overdue_count),
    },
    breakEven: {
      policy: unoDe(['scheduled', 'on_collection'] as const, b.policy) ?? 'scheduled',
      feeUsd: n(b.fee_usd),
      atRiskUsd: n(b.at_risk_usd),
      breakEvenPct: numeroONulo(b.break_even_pct),
    },
  }
}

/**
 * Los argumentos de `admin_merchant_stats`. Con `semana` (un lunes), lo
 * vendido es el de esa semana y la cartera, la de su cierre.
 */
export function argumentosDeMerchantStats(
  merchantId: string,
  days = 30,
  semana?: string,
): { p_merchant_id: string; p_days: number; p_semana?: string } {
  return semana
    ? { p_merchant_id: merchantId, p_days: days, p_semana: semana }
    : { p_merchant_id: merchantId, p_days: days }
}

export async function fetchMerchantStats(
  merchantId: string,
  days = 30,
  semana?: string,
): Promise<MerchantStats> {
  const { data, error } = await supabase.rpc(
    'admin_merchant_stats',
    argumentosDeMerchantStats(merchantId, days, semana),
  )
  if (error) throw error
  return leerMerchantStats(data)
}

