import { SERIE } from '@/components/charts'

// ═══════════════════════════════════════════════════════════════════════════
// Colores por momento para las curvas de cobro superpuestas.
// Todo sale de variables del panel (nunca hex ni lima):
//   · el momento actual (o el más reciente) va en el tono del área (`var(--area)`);
//   · el primero (línea base histórica) va en gris neutro (`--color-area-neutro`);
//   · los intermedios se distinguen con tonos de área distintos (`riesgo`, `caja`, `gerencia`).
// ═══════════════════════════════════════════════════════════════════════════

const TONOS_INTERMEDIOS = [
  'var(--color-area-riesgo)',
  'var(--color-area-caja)',
  'var(--color-area-gerencia)',
] as const

export function colorDeMomento(indice: number, total: number, esActual: boolean): string {
  if (esActual || (total <= 1 && indice === 0)) return SERIE.principal
  if (indice === total - 1) return SERIE.principal
  if (indice === 0) return 'var(--color-area-neutro)'
  return TONOS_INTERMEDIOS[(indice - 1) % TONOS_INTERMEDIOS.length] ?? 'var(--color-area-riesgo)'
}
