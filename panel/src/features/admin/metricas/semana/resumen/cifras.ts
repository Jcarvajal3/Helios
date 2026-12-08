import { formatUsd } from '@/components/ui'
import { delta, textoDeDesglose, textoDeDesgloseCorto } from '@/features/admin/metricas/formato'
import type { Delta } from '@/features/admin/metricas/formato'
import { etiquetaDeSemana, tramoDeDias, tramoHastaElCorte } from '@/features/admin/metricas/semana/etiquetas'
import type { CifrasDelTramo, RespuestaResumen, SemanaDeLaChispa } from './tipos'

// ═══════════════════════════════════════════════════════════════════════════
// Las seis cifras de Semana › Resumen:
//
//   Total financiado (sin comisión) · Comisión Helios + IVA · Total a cobrar (cuotas 1 y 2)
//   Financiamientos · Pacientes que se financiaron · Cobrado en inicial
//
// Cada total que lleva la comisión dentro (`Total a cobrar` y `Cobrado en
// inicial`) muestra siempre sus dos partes (financiamiento + comisión), tanto
// en el pie de la tarjeta como en el globo de su chispa. Cada cifra va frente
// a la semana anterior (hasta el mismo momento si la elegida está en curso) y
// con su chispa de las ocho últimas semanas.
//
// Aquí no hay aritmética nueva: los valores son los de la base. Solo se
// eligen las palabras y los pies.
//
// Puro: se prueba en `cifras.test.ts`.
// ═══════════════════════════════════════════════════════════════════════════

export type IdCifraResumen = 'facturado' | 'fee' | 'total' | 'consumos' | 'usuarios' | 'inicial'

/** Primera fila: lo financiado, la Comisión Helios + IVA y el total a cobrar (cuotas 1 y 2). */
export const CIFRAS_DE_ARRIBA = ['facturado', 'fee', 'total'] as const satisfies ReadonlyArray<IdCifraResumen>

/** Segunda fila: financiamientos, pacientes y lo ya cobrado en inicial. */
export const CIFRAS_DE_ABAJO = ['consumos', 'usuarios', 'inicial'] as const satisfies ReadonlyArray<IdCifraResumen>

/**
 * El título de cada tarjeta. Lo que es consumo dice si lleva la comisión, y la comisión
 * se llama por su nombre: «Comisión Helios», nunca «servicio».
 */
export const TITULOS_DEL_RESUMEN: Record<IdCifraResumen, string> = {
  facturado: 'Total financiado (sin comisión)',
  fee: 'Comisión Helios + IVA',
  total: 'Total a cobrar',
  consumos: 'Financiamientos',
  usuarios: 'Pacientes que se financiaron',
  inicial: 'Cobrado en inicial',
}

/** Qué es cada cifra, en el `InfoDot` de su título. */
export const AYUDAS_DEL_RESUMEN: Record<IdCifraResumen, string> = {
  facturado:
    'Sin la Comisión Helios: lo que se financió en las clínicas en la semana (la en curso, hasta ahora), por día operativo. Solo financiamientos confirmados y sin los de prueba.',
  fee: 'La Comisión Helios de esos financiamientos, con su IVA dentro. El pie lo parte en la Comisión Helios sin IVA (el ingreso de Helios) y el IVA, que no es de Helios.',
  total:
    'Lo que falta por cobrar en las cuotas 1 y 2 (sin la inicial) de los financiamientos de la semana: su parte financiada más su Comisión Helios + IVA.',
  consumos: 'Financiamientos confirmados de la semana, sin los de prueba.',
  usuarios:
    'Los pacientes distintos con cuota en los financiamientos de la semana. Quien vino dos días o a dos clínicas cuenta una vez. El pie: cuántos se financiaban por primera vez en alguna clínica (o en la elegida).',
  inicial:
    'Lo ya cobrado en la inicial (cuota 0) al activarse los financiamientos de la semana, con su parte financiada y su Comisión Helios + IVA. Sumado al Total a cobrar da el total de los financiamientos.',
}

export type ChispaDeCifra = {
  valores: number[]
  etiquetas: string[]
  rotulo: string
  formato: (n: number) => string
  /** El nombre de la cifra junto al valor en el globo: el título de la tarjeta. */
  serie: string
}

export type CifraDelResumen = {
  id: IdCifraResumen
  titulo: string
  /** Ya escrita. */
  valor: string
  delta: Delta | null
  /**
   * Una línea: lo que completa la cifra. El total a cobrar no lleva: sus dos
   * sumandos son las tarjetas de al lado (en el móvil, las de encima).
   */
  pie: string | undefined
  info: string
  chispa: ChispaDeCifra
}

/** Un recuento, con el punto de miles de aquí. */
export function escribirNumero(n: number): string {
  return n.toLocaleString('es-VE')
}

/** «14–20 sep»: la semana de una barra de la chispa. */
function etiquetaDe(s: SemanaDeLaChispa): string {
  return etiquetaDeSemana(s.desde, s.hasta)
}

/**
 * La semana de una barra con comisión dentro (total a cobrar o inicial),
 * con sus dos partes: en el globo, lo que se cobra nunca sale sin decir de qué
 * está hecho.
 */
export function etiquetaConDesglose(
  s: SemanaDeLaChispa,
  partes: { financedUsd: number; feeUsd: number } = {
    financedUsd: s.aCobrarFinancedUsd,
    feeUsd: s.aCobrarFeeUsd,
  },
): string {
  return `${etiquetaDe(s)} (${textoDeDesglose(partes).replace('Financiamiento', 'financiamiento')})`
}

/** «7 días · 3 clínicas»: en cuántos días y clínicas se repartió lo financiado. */
export function repartoDeLaSemana(r: RespuestaResumen): string {
  const noches = new Set(r.noches.map((n) => n.dia)).size
  const locales = new Set(r.noches.map((n) => n.merchantId)).size
  if (noches === 0) return 'Ningún financiamiento todavía'
  const enNoches = `${noches} ${noches === 1 ? 'día' : 'días'}`
  // Con una clínica elegida, todas las filas son de ella: las clínicas sobran.
  return r.local ? enNoches : `${enNoches} · ${locales} ${locales === 1 ? 'clínica' : 'clínicas'}`
}

/** «$225,80 sin IVA + $36,12 de IVA»: de qué está hecho el fee. */
export function partesDelFee(c: Pick<CifrasDelTramo, 'servicioUsd' | 'ivaUsd'>): string {
  return `${formatUsd(c.servicioUsd)} sin IVA + ${formatUsd(c.ivaUsd)} de IVA`
}

/**
 * «30 nuevos en alguna clínica»: los pacientes que se financiaron por primera
 * vez en alguna clínica (en la elegida, con clínica), contados una vez. No es
 * «nuevos en Helios» (la fila «Pacientes nuevos» de Rendimiento): quien ya
 * había ido a otra clínica cuenta aquí si estrenó una.
 */
export function nuevosEnElLocal(nuevas: number, conLocal: boolean): string {
  const donde = conLocal ? 'en la clínica' : 'en alguna clínica'
  if (nuevas === 0) return conLocal ? 'Ningún paciente nuevo en la clínica' : 'Ningún paciente nuevo en ninguna clínica'
  return `${escribirNumero(nuevas)} ${nuevas === 1 ? 'nuevo' : 'nuevos'} ${donde}`
}

/** «Ticket medio $26,26 (sin fee)». */
export function pieDeConsumos(c: Pick<CifrasDelTramo, 'ticketMedioUsd'>): string {
  return c.ticketMedioUsd === null ? 'Sin financiamientos, sin ticket medio' : `Ticket medio ${formatUsd(c.ticketMedioUsd)} (sin comisión)`
}

/**
 * Con qué se compara, en una línea encima de las cifras: la semana en curso
 * con la anterior HASTA EL MISMO MOMENTO (hace exactamente siete días: con
 * días enteros, a media tarde la anterior llevaba una noche entera de más);
 * una cerrada, con la anterior entera.
 */
export function lineaDeLaComparacion(r: Pick<RespuestaResumen, 'semana' | 'dias' | 'anterior'>): string {
  if (r.semana.enCurso) {
    const antes = tramoHastaElCorte(r.anterior.desde, r.anterior.hasta, r.anterior.corte)
    if (r.anterior.corte) {
      return `Semana en curso: cada cifra se compara con la anterior hasta el mismo momento, ${antes}.`
    }
    const llevaDias = r.dias === 1 ? '1 día de 7' : `${r.dias} días de 7`
    return `Semana en curso (${llevaDias}): cada cifra se compara con los mismos días de la anterior, ${antes}.`
  }
  return `Cada cifra se compara con la semana anterior entera, ${tramoDeDias(r.anterior.desde, r.anterior.hasta)}.`
}

/** Las seis cifras: tres arriba y tres abajo. */
export function cifrasDelResumen(r: RespuestaResumen): CifraDelResumen[] {
  const c = r.cifras
  const antes = r.comparacion
  const etiquetas = r.semanas.map(etiquetaDe)

  function cifra(
    id: IdCifraResumen,
    valorDe: (t: CifrasDelTramo) => number,
    formato: (n: number) => string,
    pie: string | undefined,
    etiquetasDeLaChispa: string[] = etiquetas,
  ): CifraDelResumen {
    const titulo = TITULOS_DEL_RESUMEN[id]
    return {
      id,
      titulo,
      valor: formato(valorDe(c)),
      // Más es mejor en las seis: más consumo, más cobro inicial, más gente. Ninguna es un riesgo.
      delta: delta(valorDe(c), valorDe(antes), { tipo: 'relativo', arribaEsBueno: true }),
      pie,
      info: AYUDAS_DEL_RESUMEN[id],
      chispa: {
        valores: r.semanas.map(valorDe),
        etiquetas: etiquetasDeLaChispa,
        rotulo: `${titulo}, de las últimas ${r.semanas.length} semanas`,
        formato,
        serie: titulo,
      },
    }
  }

  return [
    cifra('facturado', (t) => t.financedUsd, formatUsd, repartoDeLaSemana(r)),
    cifra('fee', (t) => t.feeUsd, formatUsd, partesDelFee(c)),
    cifra(
      'total',
      (t) => t.aCobrarPayableUsd,
      formatUsd,
      textoDeDesgloseCorto({ financedUsd: c.aCobrarFinancedUsd, feeUsd: c.aCobrarFeeUsd }),
      r.semanas.map((s) =>
        etiquetaConDesglose(s, { financedUsd: s.aCobrarFinancedUsd, feeUsd: s.aCobrarFeeUsd }),
      ),
    ),
    cifra('consumos', (t) => t.consumos, escribirNumero, pieDeConsumos(c)),
    cifra('usuarios', (t) => t.personas, escribirNumero, nuevosEnElLocal(c.nuevas, r.local !== null)),
    cifra(
      'inicial',
      (t) => t.inicialPayableUsd,
      formatUsd,
      textoDeDesgloseCorto({ financedUsd: c.inicialFinancedUsd, feeUsd: c.inicialFeeUsd }),
      r.semanas.map((s) =>
        etiquetaConDesglose(s, { financedUsd: s.inicialFinancedUsd, feeUsd: s.inicialFeeUsd }),
      ),
    ),
  ]
}
