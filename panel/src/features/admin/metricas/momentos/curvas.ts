import { xDeDia, yDePct } from '@/features/admin/metricas/cohortes/curva'
import type { Tramo } from '@/features/admin/metricas/cohortes/curva'
import type { NumeroDeCuota } from '@/features/admin/metricas/cohortes/tipos'
import type { CurvaDeMomento, Momento, PuntoDeCurvaDeMomento } from './tipos'

// ═══════════════════════════════════════════════════════════════════════════
// Geometría de las curvas de cobro superpuestas entre momentos.
//
// Cada momento se dibuja en dos trazos:
//   · `trazoCerrado` (línea continua): días que TODAS las cuotas del momento
//     ya cerraron (`cerrado === true`).
//   · `trazoParcial` (línea discontinua): días con madurez parcial
//     (`0 < cuotasCerradas < cuotasTotales`), enlazada al último día cerrado
//     para que no haya un corte visual en el paso de cerrado a parcial.
// ═══════════════════════════════════════════════════════════════════════════

export type SerieDeCurva = {
  clave: string
  puntos: ReadonlyArray<PuntoDeCurvaDeMomento>
  /** Trazo continuo: días 100 % cerrados. */
  trazoCerrado: string
  /** Trazo discontinuo: días con madurez parcial (unido al último cerrado). */
  trazoParcial: string
  /** Último punto con dato para el punto final y su rótulo. */
  ultimo: PuntoDeCurvaDeMomento | null
}

function redondo(n: number): string {
  return String(Math.round(n * 100) / 100)
}

export function curvaDeMomento(m: Momento, numero: NumeroDeCuota): CurvaDeMomento | null {
  return m.curvas.find((c) => c.numero === numero) ?? null
}

export function tramoDeCurvas(series: ReadonlyArray<ReadonlyArray<PuntoDeCurvaDeMomento>>): Tramo {
  const dias = series.flatMap((s) => s.map((p) => p.dia))
  if (dias.length === 0) return { desde: -6, hasta: 14 }
  return { desde: Math.min(...dias), hasta: Math.max(...dias) }
}

/** Construye un `d` de SVG sobre un lienzo 100×100 con `y` invertida. */
function construirTrazo(
  puntos: ReadonlyArray<PuntoDeCurvaDeMomento>,
  t: Tramo,
  incluir: (p: PuntoDeCurvaDeMomento, i: number) => boolean,
): string {
  const partes: string[] = []
  let abierto = false
  for (let i = 0; i < puntos.length; i++) {
    const p = puntos[i]
    if (p.cobradoPct === null || !incluir(p, i)) {
      abierto = false
      continue
    }
    const x = redondo(xDeDia(p.dia, t))
    const y = redondo(100 - yDePct(p.cobradoPct))
    partes.push(`${abierto ? 'L' : 'M'}${x} ${y}`)
    abierto = true
  }
  return partes.join(' ')
}

/** Arma los trazos continuo (cerrado) y discontinuo (parcial) de un momento. */
export function prepararSerieDeCurva(
  clave: string,
  puntos: ReadonlyArray<PuntoDeCurvaDeMomento>,
  t: Tramo,
): SerieDeCurva {
  const trazoCerrado = construirTrazo(puntos, t, (p) => p.cerrado)

  // Para que la parte discontinua nazca del último día cerrado sin dejar un
  // hueco entre ambos, incluimos en el trazo parcial cualquier punto cerrado
  // inmediatamente adyacente a un punto parcial con dato.
  const trazoParcial = construirTrazo(puntos, t, (p, i) => {
    if (!p.cerrado) return true
    const antParcial = i > 0 && puntos[i - 1].cobradoPct !== null && !puntos[i - 1].cerrado
    const sigParcial = i + 1 < puntos.length && puntos[i + 1].cobradoPct !== null && !puntos[i + 1].cerrado
    return antParcial || sigParcial
  })

  let ultimo: PuntoDeCurvaDeMomento | null = null
  for (let i = puntos.length - 1; i >= 0; i--) {
    if (puntos[i].cobradoPct !== null) {
      ultimo = puntos[i]
      break
    }
  }

  return { clave, puntos, trazoCerrado, trazoParcial, ultimo }
}

export type RotuloFinal = {
  clave: string
  dia: number
  pct: number
  /** Posición vertical ajustada (0–100 %) para que dos cifras no se pisen. */
  yAjustada: number
}

/**
 * Reparte los rótulos finales en el borde derecho (o al final de cada línea)
 * evitando que se superpongan cuando dos momentos acaban en el mismo % y día.
 */
export function posicionarFinales(
  candidatos: ReadonlyArray<{ clave: string; dia: number; pct: number }>,
  t: Tramo,
  altoPx: number,
  separacionPx = 15,
): RotuloFinal[] {
  const pasoPct = altoPx > 0 ? (separacionPx / altoPx) * 100 : 8
  const ordenados = [...candidatos]
    .map((c) => ({ ...c, x: xDeDia(c.dia, t), yAjustada: yDePct(c.pct) }))
    .sort((a, b) => a.yAjustada - b.yAjustada)

  for (let i = 1; i < ordenados.length; i++) {
    const prev = ordenados[i - 1]
    const curr = ordenados[i]
    if (Math.abs(curr.x - prev.x) <= 18 && curr.yAjustada - prev.yAjustada < pasoPct) {
      curr.yAjustada = Math.min(100, prev.yAjustada + pasoPct)
    }
  }
  for (let i = ordenados.length - 2; i >= 0; i--) {
    const next = ordenados[i + 1]
    const curr = ordenados[i]
    if (Math.abs(curr.x - next.x) <= 18 && next.yAjustada - curr.yAjustada < pasoPct) {
      curr.yAjustada = Math.max(0, next.yAjustada - pasoPct)
    }
  }

  return ordenados.map(({ clave, dia, pct, yAjustada }) => ({ clave, dia, pct, yAjustada }))
}
