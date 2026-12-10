import type { NumeroDeCuota } from '@/features/admin/metricas/cohortes/tipos'
import { unoDe } from '@/lib/busqueda'

// ═══════════════════════════════════════════════════════════════════════════
// Las claves propias de la URL de Métricas › Momentos:
//   · `cuota`:  '2' para mirar la cuota 2 en impago y curvas (sin ella, la 1)
//   · `unidad`: 'usd' para ver el gráfico en dólares (sin ella, en %)
// ═══════════════════════════════════════════════════════════════════════════

export const UNIDADES_GRAFICO = ['pct', 'usd'] as const
export type UnidadDeGrafico = (typeof UNIDADES_GRAFICO)[number]

export type BusquedaMomentos = {
  cuota?: '2'
  unidad?: 'usd'
}

export function validarMomentos(raw: Record<string, unknown>): BusquedaMomentos {
  const c = unoDe(['1', '2'] as const, typeof raw.cuota === 'number' ? String(raw.cuota) : raw.cuota)
  const u = unoDe(UNIDADES_GRAFICO, raw.unidad)
  return {
    cuota: c === '2' ? '2' : undefined,
    unidad: u === 'usd' ? 'usd' : undefined,
  }
}

export function cuotaDeMomentos(b: BusquedaMomentos): NumeroDeCuota {
  return b.cuota === '2' ? 2 : 1
}

export function unidadDeGrafico(b: BusquedaMomentos): UnidadDeGrafico {
  return b.unidad === 'usd' ? 'usd' : 'pct'
}
