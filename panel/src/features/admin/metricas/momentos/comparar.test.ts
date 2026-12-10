/**
 * Pruebas unitarias de `momentos/comparar.ts` y `momentos/curvas.ts`.
 *
 *   npx tsx src/features/admin/metricas/momentos/comparar.test.ts
 */
import { columnasCsvDeMomentos, columnasDeMomentos, fraseDelGraficoDeMomentos, nombreDelCsvDeMomentos } from './comparar'
import { posicionarFinales, prepararSerieDeCurva } from './curvas'
import { leerMomentos } from './lectura'

let fallos = 0

function igual<T>(dio: T, esperado: T, titulo: string) {
  const a = JSON.stringify(dio)
  const b = JSON.stringify(esperado)
  const ok = a === b
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — dio ${a}, se esperaba ${b}`}`)
}

const p0 = { cuotas: 0, personas: 0, payable_usd: 0, financed_usd: 0, fee_usd: 0 }
const base = leerMomentos({
  hoy: '2026-12-10',
  gracia_dias: 2,
  gracia_impago_dias: 3,
  dias_tarde: 30,
  local: null,
  momentos: [
    {
      clave: 'ini_0_d_7',
      inicial_pct: 0,
      intervalo_dias: 7,
      es_actual: false,
      desde: '2026-10-16',
      hasta: '2026-11-05',
      consumos: 10,
      financed_usd: 1000,
      personas: 9,
      inicial: p0,
      a_cobrar: {
        cuotas: 20,
        personas: 9,
        payable_usd: 1000,
        financed_usd: 880,
        fee_usd: 120,
        vence_desde: '2026-10-23',
        vence_hasta: '2026-11-19',
        cobrado_pct: 60,
        a_tiempo_pct: 60,
        vencido_pct: 40,
        falta_pct: 40,
        cobrado: { cuotas: 12, personas: 5, payable_usd: 600, financed_usd: 528, fee_usd: 72 },
        falta: { cuotas: 8, personas: 4, payable_usd: 400, financed_usd: 352, fee_usd: 48 },
        estados: {
          a_tiempo: { cuotas: 12, personas: 5, payable_usd: 600, financed_usd: 528, fee_usd: 72 },
          tarde: p0,
          vencida: { cuotas: 8, personas: 4, payable_usd: 400, financed_usd: 352, fee_usd: 48 },
          por_vencer: p0,
          perdida: p0,
        },
      },
      cuotas: [],
      impago: {
        cuota_1: {
          matured_count: 10,
          defaulted_count: 4,
          defaulted_pct: 40,
          matured_financed_usd: 440,
          defaulted_financed_usd: 176,
          matured_30_count: 10,
          defaulted_30_count: 4,
          defaulted_30_pct: 40,
          matured_30_financed_usd: 440,
          defaulted_30_financed_usd: 176,
          in_grace_count: 0,
          previous_paid: null,
        },
        cuota_2: {
          matured_count: 10,
          defaulted_count: 4,
          defaulted_pct: 40,
          matured_financed_usd: 440,
          defaulted_financed_usd: 176,
          matured_30_count: 10,
          defaulted_30_count: 4,
          defaulted_30_pct: 40,
          matured_30_financed_usd: 440,
          defaulted_30_financed_usd: 176,
          in_grace_count: 0,
          previous_paid: {
            matured_count: 6,
            defaulted_count: 0,
            defaulted_pct: 0,
            matured_financed_usd: 264,
            defaulted_financed_usd: 0,
            matured_30_count: 6,
            defaulted_30_count: 0,
            defaulted_30_pct: 0,
          },
        },
      },
      curvas: [],
    },
  ],
})

console.log('── Columnas del gráfico y CSV ────────────────────────────────')
{
  const pctCols = columnasDeMomentos(base.momentos, 'pct')
  igual(pctCols[0].valores, [60, 0, 40, 0, 0], 'en %, los estados suman 100')
  const usdCols = columnasDeMomentos(base.momentos, 'usd')
  igual(usdCols[0].valores, [600, 0, 400, 0, 0], 'en $, los estados conservan dólares')
  igual(fraseDelGraficoDeMomentos(base.momentos).includes('0 % inicial · cuotas semanales'), true, 'frase incluye nombre del momento')
  igual(nombreDelCsvDeMomentos('2026-12-10', 'Dra. Ana Lara'), 'cohortes-por-momento-dra-ana-lara-2026-12-10', 'nombre de CSV limpio')
  const headers = columnasCsvDeMomentos().map((c) => c.header)
  igual(headers.includes('Inicial cobrada ($)'), true, 'CSV incluye inicial cobrada')
  igual(headers.includes('Impago C2 de quien pagó la 1 (%)'), true, 'CSV incluye impago C2 tras pagar C1')
}

console.log('\n── Trazos de curvas (cerrado vs parcial) ─────────────────────')
{
  const t = { desde: -6, hasta: 14 }
  const s = prepararSerieDeCurva(
    'ini_0_d_14',
    [
      { dia: -6, cobradoPct: 10, cerrado: true, cuotasCerradas: 8, cuotasTotales: 8 },
      { dia: 0, cobradoPct: 80, cerrado: true, cuotasCerradas: 8, cuotasTotales: 8 },
      { dia: 7, cobradoPct: 90, cerrado: false, cuotasCerradas: 4, cuotasTotales: 8 },
      { dia: 14, cobradoPct: null, cerrado: false, cuotasCerradas: 0, cuotasTotales: 8 },
    ],
    t,
  )
  igual(s.trazoCerrado.startsWith('M0 90 L30 20'), true, 'trazo cerrado cubre los días 100 % cerrados')
  igual(s.trazoParcial.startsWith('M30 20 L65 10'), true, 'trazo parcial enlaza desde el último día cerrado sin hueco')
  igual(s.ultimo?.dia, 7, 'último punto con dato ignora días nulos')

  const finales = posicionarFinales(
    [
      { clave: 'a', dia: 14, pct: 50 },
      { clave: 'b', dia: 14, pct: 50 },
    ],
    t,
    180,
    15,
  )
  igual(finales[1].yAjustada - finales[0].yAjustada >= 8, true, 'separa rótulos finales que coinciden en día y porcentaje')
}

console.log(fallos === 0 ? '\nTodo bien.' : `\n${fallos} fallo(s).`)
if (fallos > 0) process.exit(1)
