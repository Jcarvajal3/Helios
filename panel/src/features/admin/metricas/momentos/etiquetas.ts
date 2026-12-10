import { formatDayShort } from '@/components/ui'
import type { Momento } from './tipos'

// ═══════════════════════════════════════════════════════════════════════════
// Cómo se nombra cada momento a partir de sus reglas reales (`inicialPct` e
// `intervaloDias`), sin textos fijos por fecha: si en el futuro cambia la
// inicial o el plazo, el nuevo momento ya nace con su nombre claro.
// ═══════════════════════════════════════════════════════════════════════════

type Reglas = Pick<Momento, 'inicialPct' | 'intervaloDias'>

/** El nombre completo del momento: «0 % inicial · cuotas semanales», «50 % inicial · cuotas a 14 días». */
export function nombreDeMomento({ inicialPct, intervaloDias }: Reglas): string {
  const plazo = intervaloDias === 7 ? 'cuotas semanales' : `cuotas a ${intervaloDias} días`
  return `${inicialPct} % inicial · ${plazo}`
}

/** El nombre corto para ejes y leyendas compactas: «0 % · 7 d», «0 % · 14 d», «50 % · 14 d». */
export function nombreCortoDeMomento({ inicialPct, intervaloDias }: Reglas): string {
  return `${inicialPct} % · ${intervaloDias} d`
}

/** La regla explicada en una línea bajo el nombre: «Sin inicial · cuotas a 7 y 14 días». */
export function descripcionDeRegla({ inicialPct, intervaloDias }: Reglas): string {
  const ini = inicialPct === 0 ? 'Sin inicial' : `${inicialPct} % de inicial`
  return `${ini} · cuotas a ${intervaloDias} y ${intervaloDias * 2} días`
}

/** El tramo de fechas con órdenes reales del momento: «16 oct – 5 nov» o «20 nov». */
export function rangoDeFechas(desde: string, hasta: string): string {
  if (desde === hasta) return formatDayShort(desde)
  const anioA = desde.slice(0, 4)
  const anioB = hasta.slice(0, 4)
  if (anioA !== anioB) return `${formatDayShort(desde)} ${anioA} – ${formatDayShort(hasta)} ${anioB}`
  return `${formatDayShort(desde)} – ${formatDayShort(hasta)}`
}
