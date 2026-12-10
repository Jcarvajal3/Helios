/**
 * Pruebas unitarias de permisos, navegación y lectores del panel de centros médicos.
 *
 *   npx tsx src/features/centro/permissions.test.ts
 */
import { centerBarraInferiorFor, centerNavGroupsFor } from './navegacion'
import { CENTER_ROLE_LABEL, canSeeCenter, queHaceEnCentro } from './permissions'
import type { CenterSection } from './permissions'
import {
  COLUMNAS_VENTAS_CENTRO,
  leerCenterChargeDetail,
  leerCenterCommissions,
  leerCenterContext,
  leerCenterDoctors,
  leerCenterOverview,
  leerCenterPayoutHistory,
  leerCenterRecurrence,
  leerCenterSettlementOutlook,
  leerCenterStaffList,
  leerCenterTransaction,
  leerCenterTransactionsSummary,
} from './readers'

let fallos = 0

function comprueba(ok: boolean, titulo: string, detalle = '') {
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — ${detalle}`}`)
}

function igual<T>(dio: T, esperado: T, titulo: string) {
  comprueba(JSON.stringify(dio) === JSON.stringify(esperado), titulo, `dio ${JSON.stringify(dio)}`)
}

console.log('── permisos por rol en el centro médico ──────────────────────')

const todasLasSecciones: CenterSection[] = [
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
]

const gerente = { role: 'gerente' as const, soloRegistra: false }
const secretaria = { role: 'cajero' as const, soloRegistra: false }
const soloRegistra = { role: 'cajero' as const, soloRegistra: true }

for (const s of todasLasSecciones) {
  comprueba(canSeeCenter(gerente, s), `administrador ve ${s}`)
}

igual(
  todasLasSecciones.filter((s) => canSeeCenter(secretaria, s)),
  ['registrar', 'medicos', 'financiamientos', 'comisiones', 'cuenta'],
  'secretaria regular ve registro, especialistas, sus órdenes, sus comisiones y cuenta',
)

igual(
  todasLasSecciones.filter((s) => canSeeCenter(soloRegistra, s)),
  ['registrar', 'comisiones', 'cuenta'],
  'secretaria que solo registra ve únicamente registro, comisiones y cuenta',
)

comprueba(!canSeeCenter(secretaria, 'pagos'), 'secretaria no ve pagos del centro')
comprueba(!canSeeCenter(secretaria, 'metricas'), 'secretaria no ve métricas del centro')
comprueba(!canSeeCenter(secretaria, 'personal'), 'secretaria no gestiona personal')
comprueba(!canSeeCenter(secretaria, 'contabilidad'), 'secretaria no exporta CSV')
comprueba(!canSeeCenter(soloRegistra, 'financiamientos'), 'soloRegistra no ve historial de órdenes')
comprueba(!canSeeCenter(soloRegistra, 'medicos'), 'soloRegistra no ve resumen de especialistas')

// Un administrador con soloRegistra en true por error nunca pierde acceso.
comprueba(canSeeCenter({ role: 'gerente', soloRegistra: true }, 'pagos'), 'administrador ignora soloRegistra')

igual(CENTER_ROLE_LABEL.gerente, 'Administrador', 'etiqueta gerente')
igual(CENTER_ROLE_LABEL.cajero, 'Secretaria', 'etiqueta cajero')
comprueba(queHaceEnCentro(soloRegistra).includes('sin ver el historial'), 'descripción de soloRegistra')

console.log('\n── navegación y barra inferior ───────────────────────────────')

const navGerente = centerNavGroupsFor(gerente).flatMap((g) => g.items.map((i) => i.path))
igual(
  navGerente,
  [
    '/centro/registrar',
    '/centro/medicos',
    '/centro/financiamientos',
    '/centro/comisiones',
    '/centro/pagos',
    '/centro/metricas',
    '/centro/personal',
  ],
  'menú completo para administrador',
)

const navSecretaria = centerNavGroupsFor(secretaria).flatMap((g) => g.items.map((i) => i.path))
igual(
  navSecretaria,
  ['/centro/registrar', '/centro/medicos', '/centro/financiamientos', '/centro/comisiones'],
  'menú acotado para secretaria regular',
)

const navSoloRegistra = centerNavGroupsFor(soloRegistra).flatMap((g) => g.items.map((i) => i.path))
igual(
  navSoloRegistra,
  ['/centro/registrar', '/centro/comisiones'],
  'menú acotado para secretaria que solo registra',
)

igual(
  centerBarraInferiorFor(gerente).map((i) => i.path),
  ['/centro/registrar', '/centro/medicos', '/centro/financiamientos'],
  'barra inferior móvil del administrador (máx 3)',
)
igual(
  centerBarraInferiorFor(soloRegistra).map((i) => i.path),
  ['/centro/registrar', '/centro/comisiones'],
  'barra inferior móvil de soloRegistra',
)

console.log('\n── lectores de contexto y RPCs ───────────────────────────────')

igual(leerCenterContext(null), null, 'contexto nulo si no pertenece a un centro')
const ctx = leerCenterContext({
  user_id: 'u1',
  medical_center_id: 'mc1',
  center_name: 'Centro Salud Integral',
  legal_name: 'Salud Integral C.A.',
  tax_id: 'J-12345678-9',
  phone: '584141234567',
  email: 'admin@centro.com',
  address: 'Av. Principal',
  city: 'Caracas',
  logo_url: null,
  status: 'active',
  role: 'gerente',
  solo_registra: true,
  doctors_count: 5,
})
igual(ctx?.medicalCenterId, 'mc1', 'contexto lee medical_center_id')
igual(ctx?.soloRegistra, false, 'gerente siempre tiene soloRegistra en false')
igual(ctx?.doctorsCount, 5, 'doctorsCount numérico')

const docs = leerCenterDoctors([
  {
    merchant_id: 'm1',
    name: 'Dra. Ana Lara',
    specialty: 'Pediatría',
    status: 'active',
    sales_30d: 8,
    financed_30d_usd: '640.00',
    pending_payout_usd: null,
    has_panel_access: true,
    has_whatsapp_bot: true,
  },
])
igual(docs[0].volume30dUsd, 640, 'center_doctors lee volumen 30d')
igual(docs[0].pendingPayoutUsd, null, 'pendingPayoutUsd queda null para secretaria')

const tx = leerCenterTransaction({
  charge_id: 'ch1',
  merchant_id: 'm1',
  doctor_name: 'Dra. Ana Lara',
  order_number: 1055,
  business_date: '2026-12-10',
  amount_usd: 113.92,
  merchant_sale_usd: '100.00',
  currency: 'USD',
  merchant_sale_cur: '100.00',
  status: 'confirmed',
})
igual(tx.doctorName, 'Dra. Ana Lara', 'center_transactions incluye doctorName')
igual(tx.merchantSaleUsd, 100, 'center_transactions nunca usa amount_usd con comisión Helios')

const sum = leerCenterTransactionsSummary({
  total_count: 3,
  confirmed_count: 2,
  pending_count: 1,
  awaiting_down_payment_count: 0,
  total_sale_usd: '212.60',
  total_sale_usd_part: '100.00',
  total_sale_eur: '100.00',
  total_commissions_usd: '1.00',
  por_medico: [{ merchant_id: 'm1', doctor_name: 'Dra. Ana Lara', count: 2, sale_usd: '212.60', sale_eur: '100.00' }],
  por_personal: [{ user_id: 'u1', name: 'María', role: 'cajero', count: 2, sale_usd: '212.60' }],
})
igual(
  sum.porMoneda,
  [
    { moneda: 'USD', monto: 100 },
    { moneda: 'EUR', monto: 100 },
  ],
  'resumen separa totales por moneda USD y EUR',
)

const detail = leerCenterChargeDetail({
  charge_id: 'ch1',
  merchant_id: 'm1',
  doctor_name: 'Dra. Ana Lara',
  order_number: 1055,
  status: 'confirmed',
  created_at: '2026-12-10T12:00:00Z',
  merchant_sale_usd: 100,
  is_gerente: true,
})
igual(detail.doctorName, 'Dra. Ana Lara', 'center_charge_detail lee doctorName')
igual(detail.isGerente, true, 'center_charge_detail lee isGerente')

const ov = leerCenterOverview({
  days: 30,
  count: 10,
  gross_usd: '900.00',
  net_usd: '900.00',
  avg_ticket_usd: '90.00',
  best_day: '2026-12-09',
  best_day_usd: '200.00',
  active_doctors: 3,
  por_medico: [{ merchant_id: 'm1', doctor_name: 'Dra. Ana Lara', specialty: 'Pediatría', count: 6, gross_usd: '540', avg_ticket_usd: '90' }],
})
igual(ov.activeDoctors, 3, 'center_overview lee activeDoctors')
igual(ov.porMedico[0].grossUsd, 540, 'center_overview lee comparativa por especialista')

const rec = leerCenterRecurrence({
  days: 30,
  unique_patients: 20,
  returning_patients: 5,
  buckets: { once: 15, twice: 3, three: 1, four_plus: 1 },
})
igual(rec.returningPct, 25, 'recurrencia calcula porcentaje correcto')

const comm = leerCenterCommissions({
  summary: { total_usd: '5.50', pending_usd: '2.50', paid_usd: '3.00', count: 11 },
  by_staff: [{ user_id: 'u1', name: 'María', role: 'cajero', count: 11, total_usd: '5.50', pending_usd: '2.50', paid_usd: '3.00' }],
  by_week: [{ week_start: '2026-12-07', count: 11, total_usd: '5.50', pending_usd: '2.50', paid_usd: '3.00' }],
  by_doctor: [{ merchant_id: 'm1', doctor_name: 'Dra. Ana Lara', count: 11, total_usd: '5.50', pending_usd: '2.50', paid_usd: '3.00' }],
})
igual(comm.summary.totalUsd, 5.5, 'center_commissions lee resumen')
igual(comm.byDoctor[0].doctorName, 'Dra. Ana Lara', 'center_commissions lee desglose por especialista')

const outl = leerCenterSettlementOutlook({
  today_date: '2026-12-10',
  next_run_date: '2026-12-11',
  next_run_usd: '150.00',
  accrued_usd: '150.00',
  accrued_count: 3,
  overdue_usd: '0.00',
  upcoming_usd: '200.00',
  total_pending_usd: '350.00',
  accrued_consultas_usd: '148.50',
  accrued_comisiones_usd: '1.50',
  next_run_consultas_usd: '148.50',
  next_run_comisiones_usd: '1.50',
  paid_total_usd: '1000.00',
  last_payout_on: '2026-12-08',
  last_payout_usd: '300.00',
  por_medico: [{ merchant_id: 'm1', doctor_name: 'Dra. Ana Lara', specialty: 'Pediatría', accrued_usd: '150', upcoming_usd: '200', total_pending_usd: '350', pending_count: 3 }],
})
igual(outl.totalPendingUsd, 350, 'center_settlement_outlook lee pendiente total')
igual(outl.porMedico[0].pendingCount, 3, 'center_settlement_outlook lee por_medico')

const hist = leerCenterPayoutHistory({
  payouts: [
    {
      id: 'cp1',
      kind: 'center',
      paid_on: '2026-12-08',
      business_date: '2026-12-08',
      amount_usd: '300.00',
      consultas_usd: '298.00',
      comisiones_usd: '2.00',
      saldo_usd: '0',
      method: 'transferencia',
      reference: '0001234',
      doctors_count: 2,
      items: [
        {
          settlement_id: 's1',
          merchant_id: 'm1',
          doctor_name: 'Dra. Ana Lara',
          order_number: 1001,
          reason: 'scheduled_installment',
          applied_usd: '150.00',
          currency: 'USD',
          applied_cur: '150.00',
          due_date: '2026-12-07',
        },
      ],
    },
  ],
  pending_settlements: [
    {
      id: 's2',
      merchant_id: 'm1',
      doctor_name: 'Dra. Ana Lara',
      order_number: 1002,
      reason: 'scheduled_installment',
      status: 'pending',
      amount_usd: '50.00',
      paid_usd: '0.00',
      pending_usd: '50.00',
      currency: 'USD',
      amount_cur: '50.00',
      paid_cur: '0.00',
      due_date: '2026-12-10',
      run_date: '2026-12-11',
    },
  ],
})
igual(hist.payouts[0].kind, 'center', 'center_payout_history lee transferencias consolidadas')
igual(hist.payouts[0].items[0].doctorName, 'Dra. Ana Lara', 'ítems de transferencia traen especialista')
igual(hist.pendingSettlements[0].pendingUsd, 50, 'liquidaciones pendientes se leen bien')

const staff = leerCenterStaffList([
  { user_id: 'u1', full_name: 'Ana Admin', email: 'ana@centro.com', role: 'gerente', solo_registra: false, is_active: true, is_self: true, created_at: '2026-12-01T10:00:00Z' },
])
igual(staff[0].isSelf, true, 'center_staff_list lee isSelf')

const cabecerasCsv = COLUMNAS_VENTAS_CENTRO.map((c) => c.header.toLowerCase()).join('|')
comprueba(
  !/pr[eé]stamo|financiam|financiar|cr[eé]dito|fee|comisi[oó]n helios/.test(cabecerasCsv),
  'cabeceras CSV del centro libres de vocabulario prohibido y sin Comisión Helios',
)

console.log(fallos === 0 ? '\nTODO BIEN' : `\n${fallos} FALLOS`)
process.exit(fallos === 0 ? 0 : 1)
