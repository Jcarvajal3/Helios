import { pct } from '@/features/admin/metricas/cohortes/frases'
import { ESTADOS_DE_CUOTA, NUMEROS_DE_CUOTA } from '@/features/admin/metricas/cohortes/tipos'
import type { CuotaDeCohorte, EstadoDeCuota, NumeroDeCuota, ParteDeCuota } from '@/features/admin/metricas/cohortes/tipos'
import type { Desglose } from '@/features/admin/metricas/lectura'
import { csvDinero, csvEntero } from '@/lib/csv'
import type { CsvColumn } from '@/lib/csv'
import type { UnidadDeGrafico } from './busqueda'
import { descripcionDeRegla, nombreCortoDeMomento, nombreDeMomento, rangoDeFechas } from './etiquetas'
import type { Momento } from './tipos'

// ═══════════════════════════════════════════════════════════════════════════
// Preparación de los datos comparativos entre momentos: columnas del gráfico
// apilado (en % del total o en dólares), frases de resumen y exportación CSV.
// ═══════════════════════════════════════════════════════════════════════════

export type ColumnaDeMomento = {
  clave: string
  /** Rótulo del eje X: «0 % · 7 d». */
  rotulo: string
  /** Título completo para globo y tabla: «0 % inicial · cuotas semanales». */
  titulo: string
  /** Subtítulo de contexto: «16 oct – 5 nov · 16 órdenes». */
  subtitulo: string
  /** Valores en la unidad elegida (% de 0 a 100, o dólares payable), en el orden de `ESTADOS_DE_CUOTA`. */
  valores: ReadonlyArray<number>
  /** Importes reales en USD por estado, en el orden de `ESTADOS_DE_CUOTA` (para el globo). */
  dolares: ReadonlyArray<number>
  /** % reales sobre el total a cobrar por estado (para el globo). */
  porcentajes: ReadonlyArray<number>
  /** Total a cobrar (cuotas 1 y 2), con desglose. */
  total: Desglose
  /** Inicial (cuota 0) ya cobrada, aparte. */
  inicial: ParteDeCuota
  cobradoPct: number | null
  esActual: boolean
}

export function cuotaDeMomento(m: Momento, n: NumeroDeCuota): CuotaDeCohorte | null {
  return m.cuotas.find((q) => q.numero === n) ?? null
}

/** Construye las columnas del gráfico apilado en el orden cronológico de los momentos. */
export function columnasDeMomentos(
  momentos: ReadonlyArray<Momento>,
  unidad: UnidadDeGrafico,
): ColumnaDeMomento[] {
  return momentos.map((m) => {
    const totalUsd = m.aCobrar.importe.payableUsd
    const dolares = ESTADOS_DE_CUOTA.map((e) => m.aCobrar.estados[e].importe.payableUsd)
    const porcentajes = dolares.map((v) => (totalUsd > 0 ? (v / totalUsd) * 100 : 0))
    return {
      clave: m.clave,
      rotulo: nombreCortoDeMomento(m),
      titulo: nombreDeMomento(m),
      subtitulo: `${rangoDeFechas(m.desde, m.hasta)} · ${m.consumos} ${m.consumos === 1 ? 'orden' : 'órdenes'}`,
      valores: unidad === 'usd' ? dolares : porcentajes,
      dolares,
      porcentajes,
      total: m.aCobrar.importe,
      inicial: m.inicial,
      cobradoPct: m.aCobrar.cobradoPct,
      esActual: m.esActual,
    }
  })
}

/** Resumen corto encima del gráfico apilado comparando los momentos disponibles. */
export function fraseDelGraficoDeMomentos(momentos: ReadonlyArray<Momento>): string {
  if (momentos.length === 0) return 'Todavía no hay momentos para comparar.'
  if (momentos.length === 1) {
    const m = momentos[0]
    const cob = m.aCobrar.cobradoPct === null ? 'sin cuotas por cobrar' : `${pct(m.aCobrar.cobradoPct)} cobrado en cuotas 1 y 2`
    return `${nombreDeMomento(m)}: ${cob}.`
  }
  const partes = momentos.map((m) => {
    const c = m.aCobrar.cobradoPct === null ? '—' : pct(m.aCobrar.cobradoPct)
    const v = m.aCobrar.vencidoPct !== null && m.aCobrar.vencidoPct > 0 ? `, ${pct(m.aCobrar.vencidoPct)} vencido` : ''
    return `${nombreCortoDeMomento(m)}: ${c} cobrado${v}`
  })
  return `Cuotas 1 y 2 por momento — ${partes.join(' · ')}.`
}

// ── Exportación CSV ────────────────────────────────────────────────────────

function columnasDeImporte<T>(nombre: string, de: (x: T) => Desglose | null): Array<CsvColumn<T>> {
  const dinero = (f: (d: Desglose) => number) => (x: T) => {
    const d = de(x)
    return d ? csvDinero(f(d)) : null
  }
  return [
    { header: `${nombre} ($)`, value: dinero((d) => d.payableUsd) },
    { header: `${nombre}: financiado, sin comisión ($)`, value: dinero((d) => d.financedUsd) },
    { header: `${nombre}: Comisión Helios + IVA ($)`, value: dinero((d) => d.feeUsd) },
  ]
}

function porcentaje<T>(f: (x: T) => number | null) {
  return (x: T) => {
    const v = f(x)
    return v === null ? null : csvDinero(v)
  }
}

const NOMBRE_EN_CSV: Record<EstadoDeCuota, string> = {
  a_tiempo: 'cobrado a tiempo',
  tarde: 'cobrado con atraso',
  vencida: 'vencido',
  por_vencer: 'por vencer',
  perdida: 'perdido',
}

function columnasDeCuota(n: NumeroDeCuota): Array<CsvColumn<Momento>> {
  const q = (m: Momento) => cuotaDeMomento(m, n)
  const nombre = `Cuota ${n}`
  const estado = (e: EstadoDeCuota) => (m: Momento): ParteDeCuota | null => q(m)?.estados[e] ?? null
  return [
    ...columnasDeImporte<Momento>(`${nombre} · total`, (m) => q(m)?.importe ?? null),
    ...ESTADOS_DE_CUOTA.flatMap((e) =>
      columnasDeImporte<Momento>(`${nombre} · ${NOMBRE_EN_CSV[e]}`, (m) => estado(e)(m)?.importe ?? null),
    ),
    { header: `${nombre} · cobrado (%)`, value: porcentaje((m: Momento) => q(m)?.cobradoPct ?? null) },
    { header: `${nombre} · cobrado a tiempo (%)`, value: porcentaje((m: Momento) => q(m)?.aTiempoPct ?? null) },
  ]
}

export function columnasCsvDeMomentos(): Array<CsvColumn<Momento>> {
  const parte = (f: (m: Momento) => ParteDeCuota) => (m: Momento) => f(m).importe
  return [
    { header: 'Momento', value: (m) => nombreDeMomento(m) },
    { header: 'Regla', value: (m) => descripcionDeRegla(m) },
    { header: 'Inicial (%)', value: (m) => csvEntero(m.inicialPct) },
    { header: 'Plazo entre cuotas (días)', value: (m) => csvEntero(m.intervaloDias) },
    { header: 'Desde', value: (m) => m.desde },
    { header: 'Hasta', value: (m) => m.hasta },
    { header: 'Vigente hoy', value: (m) => (m.esActual ? 'Sí' : 'No') },
    { header: 'Órdenes', value: (m) => csvEntero(m.consumos) },
    { header: 'Pacientes', value: (m) => csvEntero(m.personas) },
    ...columnasDeImporte<Momento>('Inicial cobrada', (m) => m.inicial.importe),
    ...columnasDeImporte<Momento>('Total a cobrar (cuotas 1 y 2)', (m) => m.aCobrar.importe),
    ...columnasDeImporte<Momento>('Cobrado', parte((m) => m.aCobrar.cobrado)),
    { header: 'Cobrado (%)', value: porcentaje((m: Momento) => m.aCobrar.cobradoPct) },
    ...columnasDeImporte<Momento>('Cobrado a tiempo', parte((m) => m.aCobrar.estados.a_tiempo)),
    ...columnasDeImporte<Momento>('Cobrado con atraso', parte((m) => m.aCobrar.estados.tarde)),
    ...columnasDeImporte<Momento>('Vencido', parte((m) => m.aCobrar.estados.vencida)),
    { header: 'Pacientes con vencido', value: (m) => csvEntero(m.aCobrar.estados.vencida.personas) },
    ...columnasDeImporte<Momento>('Por vencer', parte((m) => m.aCobrar.estados.por_vencer)),
    ...columnasDeImporte<Momento>('Perdido', parte((m) => m.aCobrar.estados.perdida)),
    ...NUMEROS_DE_CUOTA.flatMap(columnasDeCuota),
    { header: 'Impago C1 · cuotas maduras', value: (m) => csvEntero(m.impago.cuota1.maduras) },
    { header: 'Impago C1 · sin pagar (%)', value: porcentaje((m: Momento) => m.impago.cuota1.impagoPct) },
    { header: 'Impago C1 · a 30 días (%)', value: porcentaje((m: Momento) => m.impago.cuota1.impago30Pct) },
    { header: 'Impago C2 · cuotas maduras', value: (m) => csvEntero(m.impago.cuota2.maduras) },
    { header: 'Impago C2 · sin pagar (%)', value: porcentaje((m: Momento) => m.impago.cuota2.impagoPct) },
    {
      header: 'Impago C2 de quien pagó la 1 (%)',
      value: porcentaje((m: Momento) => m.impago.cuota2.trasPagarLaAnterior?.impagoPct ?? null),
    },
    { header: 'Impago C2 · a 30 días (%)', value: porcentaje((m: Momento) => m.impago.cuota2.impago30Pct) },
  ]
}

export function nombreDelCsvDeMomentos(hoy: string, nombreLocal: string | null): string {
  const local = nombreLocal
    ? `-${nombreLocal
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')}`
    : ''
  return `cohortes-por-momento${local}-${hoy}`
}
