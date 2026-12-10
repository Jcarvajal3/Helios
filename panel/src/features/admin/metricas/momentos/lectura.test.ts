/**
 * Pruebas unitarias de `momentos/busqueda.ts`, `etiquetas.ts` y `lectura.ts`.
 *
 *   npx tsx src/features/admin/metricas/momentos/lectura.test.ts
 */
import { cuotaDeMomentos, unidadDeGrafico, validarMomentos } from './busqueda'
import { descripcionDeRegla, nombreCortoDeMomento, nombreDeMomento, rangoDeFechas } from './etiquetas'
import { leerMomentos } from './lectura'

let fallos = 0

function igual<T>(dio: T, esperado: T, titulo: string) {
  const a = JSON.stringify(dio)
  const b = JSON.stringify(esperado)
  const ok = a === b
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — dio ${a}, se esperaba ${b}`}`)
}

function falla(fn: () => unknown, titulo: string) {
  try {
    fn()
    fallos++
    console.log(` FALLA  ${titulo} — no lanzó error`)
  } catch {
    console.log(`  ok    ${titulo}`)
  }
}

const parteCero = { cuotas: 0, personas: 0, payable_usd: 0, financed_usd: 0, fee_usd: 0 }
const estadosCero = {
  a_tiempo: parteCero,
  tarde: parteCero,
  vencida: parteCero,
  por_vencer: parteCero,
  perdida: parteCero,
}
const impagoCero = {
  matured_count: 0,
  defaulted_count: 0,
  defaulted_pct: null,
  matured_financed_usd: 0,
  defaulted_financed_usd: 0,
  matured_30_count: 0,
  defaulted_30_count: 0,
  defaulted_30_pct: null,
  matured_30_financed_usd: 0,
  defaulted_30_financed_usd: 0,
  in_grace_count: 0,
  previous_paid: null,
}

function momentoCrudo(extra: Record<string, unknown> = {}) {
  return {
    clave: 'ini_0_d_7',
    inicial_pct: 0,
    intervalo_dias: 7,
    es_actual: false,
    desde: '2026-10-16',
    hasta: '2026-11-05',
    consumos: 16,
    financed_usd: 1363.65,
    personas: 14,
    inicial: parteCero,
    a_cobrar: {
      cuotas: 32,
      personas: 14,
      payable_usd: 1553.48,
      financed_usd: 1363.65,
      fee_usd: 189.83,
      vence_desde: '2026-10-23',
      vence_hasta: '2026-11-19',
      cobrado_pct: 41.31,
      a_tiempo_pct: 41.31,
      vencido_pct: 58.69,
      falta_pct: 58.69,
      cobrado: { cuotas: 16, personas: 6, payable_usd: 641.77, financed_usd: 563.35, fee_usd: 78.42 },
      falta: { cuotas: 16, personas: 8, payable_usd: 911.71, financed_usd: 800.3, fee_usd: 111.41 },
      estados: {
        ...estadosCero,
        a_tiempo: { cuotas: 16, personas: 6, payable_usd: 641.77, financed_usd: 563.35, fee_usd: 78.42 },
        vencida: { cuotas: 16, personas: 8, payable_usd: 911.71, financed_usd: 800.3, fee_usd: 111.41 },
      },
    },
    cuotas: [
      {
        sequence: 1,
        vence_desde: '2026-10-23',
        vence_hasta: '2026-11-12',
        cuotas: 16,
        personas: 14,
        payable_usd: 776.77,
        financed_usd: 681.85,
        fee_usd: 94.92,
        cobrado_pct: 41.31,
        a_tiempo_pct: 41.31,
        vencido_pct: 58.69,
        estados: estadosCero,
      },
    ],
    impago: {
      cuota_1: { ...impagoCero, matured_count: 16, defaulted_count: 8, defaulted_pct: 50 },
      cuota_2: {
        ...impagoCero,
        matured_count: 16,
        defaulted_count: 8,
        defaulted_pct: 50,
        previous_paid: {
          matured_count: 8,
          defaulted_count: 0,
          defaulted_pct: 0,
          matured_financed_usd: 281.66,
          defaulted_financed_usd: 0,
          matured_30_count: 8,
          defaulted_30_count: 0,
          defaulted_30_pct: 0,
        },
      },
    },
    curvas: [
      {
        sequence: 1,
        dias: [
          { dia: 0, cobrado_pct: 35, cerrado: true, cuotas_cerradas: 16, cuotas_totales: 16 },
          { dia: -6, cobrado_pct: 0, cerrado: true, cuotas_cerradas: 16, cuotas_totales: 16 },
        ],
      },
    ],
    ...extra,
  }
}

console.log('── Búsqueda ──────────────────────────────────────────────────')
igual(validarMomentos({}), { cuota: undefined, unidad: undefined }, 'por defecto sin claves')
igual(validarMomentos({ cuota: '1', unidad: 'pct' }), { cuota: undefined, unidad: undefined }, 'los valores por defecto se omiten')
igual(validarMomentos({ cuota: '2', unidad: 'usd' }), { cuota: '2', unidad: 'usd' }, 'acepta cuota 2 y usd')
igual(validarMomentos({ cuota: 2, unidad: 'otra' }), { cuota: '2', unidad: undefined }, 'acepta número y descarta unidad inválida')
igual(cuotaDeMomentos({}), 1, 'sin cuota, cuota 1')
igual(cuotaDeMomentos({ cuota: '2' }), 2, 'con cuota 2, cuota 2')
igual(unidadDeGrafico({}), 'pct', 'sin unidad, porcentaje')
igual(unidadDeGrafico({ unidad: 'usd' }), 'usd', 'con usd, dólares')

console.log('\n── Etiquetas ─────────────────────────────────────────────────')
igual(nombreDeMomento({ inicialPct: 0, intervaloDias: 7 }), '0 % inicial · cuotas semanales', 'semanal')
igual(nombreDeMomento({ inicialPct: 0, intervaloDias: 14 }), '0 % inicial · cuotas a 14 días', '0 % a 14 días')
igual(nombreDeMomento({ inicialPct: 50, intervaloDias: 14 }), '50 % inicial · cuotas a 14 días', '50 % a 14 días')
igual(nombreCortoDeMomento({ inicialPct: 50, intervaloDias: 14 }), '50 % · 14 d', 'corto')
igual(descripcionDeRegla({ inicialPct: 0, intervaloDias: 7 }), 'Sin inicial · cuotas a 7 y 14 días', 'regla 0/7')
igual(descripcionDeRegla({ inicialPct: 50, intervaloDias: 14 }), '50 % de inicial · cuotas a 14 y 28 días', 'regla 50/14')
igual(rangoDeFechas('2026-10-16', '2026-10-16').length > 0, true, 'rango de un solo día')

console.log('\n── Lectura ───────────────────────────────────────────────────')
{
  const leido = leerMomentos({
    hoy: '2026-12-10',
    gracia_dias: 2,
    gracia_impago_dias: 3,
    dias_tarde: 30,
    local: null,
    momentos: [
      momentoCrudo({ clave: 'ini_50_d_14', inicial_pct: 50, intervalo_dias: 14, desde: '2026-11-20', hasta: '2026-12-08', es_actual: true }),
      momentoCrudo(),
    ],
  })
  igual(leido.hoy, '2026-12-10', 'lee hoy')
  igual(leido.graciaDias, 2, 'lee gracia de cobro')
  igual(leido.graciaImpagoDias, 3, 'lee gracia de impago')
  igual(leido.momentos.map((m) => m.clave), ['ini_0_d_7', 'ini_50_d_14'], 'ordena cronológicamente por fecha desde')
  igual(leido.momentos[0].impago.cuota1.impagoPct, 50, 'lee impago de cuota 1')
  igual(leido.momentos[0].impago.cuota2.trasPagarLaAnterior?.maduras, 8, 'lee previous_paid de cuota 2')
  igual(leido.momentos[0].curvas[0].puntos.map((p) => p.dia), [-6, 0], 'ordena días de la curva ascendente')
}

falla(() => leerMomentos(null), 'rechaza respuesta vacía')
falla(() => leerMomentos({ momentos: [] }), 'rechaza respuesta sin hoy')

console.log(fallos === 0 ? '\nTodo bien.' : `\n${fallos} fallo(s).`)
if (fallos > 0) process.exit(1)
