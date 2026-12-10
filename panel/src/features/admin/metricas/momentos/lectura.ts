import { leerACobrar, leerCuota, leerParte, RespuestaRota } from '@/features/admin/metricas/cohortes/lectura'
import type { NumeroDeCuota } from '@/features/admin/metricas/cohortes/tipos'
import { leerHoyUsado } from '@/features/admin/metricas/lectura'
import type { CifrasPrimeraCuota, CifrasTrasPagarLaAnterior } from '@/features/admin/riesgo/credito'
import { esLaInicial } from '@/features/admin/rotuloDeCuota'
import { comoDia } from '@/lib/busqueda'
import { booleano, comoLista, filaONula, numero, numeroONulo, texto, textoONulo } from '@/lib/json'
import type { CurvaDeMomento, ImpagoDeMomento, Momento, PuntoDeCurvaDeMomento, RespuestaDeMomentos } from './tipos'

// ═══════════════════════════════════════════════════════════════════════════
// Lectura estricta del JSON de `admin_metricas_momentos`.
// Reutiliza `leerACobrar`, `leerCuota` y `leerParte` de Cohortes para que las
// cifras de cuotas 1 y 2 compartan exactamente el mismo contrato.
// ═══════════════════════════════════════════════════════════════════════════

function exigir<T>(valor: T | null | undefined, que: string): T {
  if (valor === null || valor === undefined) throw new RespuestaRota(que)
  return valor
}

function numeroDeCuota(v: unknown): NumeroDeCuota | null {
  const n = numeroONulo(v)
  return n === 1 || n === 2 ? n : null
}

function noEsLaInicial(v: unknown): boolean {
  return !esLaInicial(numeroONulo(filaONula(v)?.sequence))
}

function leerTrasPagarLaAnterior(v: unknown): CifrasTrasPagarLaAnterior | null {
  const f = filaONula(v)
  if (!f) return null
  return {
    maduras: numero(f.matured_count),
    impagas: numero(f.defaulted_count),
    impagoPct: numeroONulo(f.defaulted_pct),
    madurasMonto: numero(f.matured_financed_usd),
    impagasMonto: numero(f.defaulted_financed_usd),
    maduras30: numero(f.matured_30_count),
    impagas30: numero(f.defaulted_30_count),
    impago30Pct: numeroONulo(f.defaulted_30_pct),
  }
}

function leerCifrasImpago(v: unknown, que: string): CifrasPrimeraCuota {
  const f = exigir(filaONula(v), que)
  return {
    maduras: numero(f.matured_count),
    impagas: numero(f.defaulted_count),
    impagoPct: numeroONulo(f.defaulted_pct),
    madurasMonto: numero(f.matured_financed_usd),
    impagasMonto: numero(f.defaulted_financed_usd),
    maduras30: numero(f.matured_30_count),
    impagas30: numero(f.defaulted_30_count),
    impago30Pct: numeroONulo(f.defaulted_30_pct),
    impagas30Monto: numero(f.defaulted_30_financed_usd),
    enGracia: numero(f.in_grace_count),
    trasPagarLaAnterior: leerTrasPagarLaAnterior(f.previous_paid),
  }
}

function leerImpago(v: unknown): ImpagoDeMomento {
  const f = exigir(filaONula(v), 'el impago de un momento')
  return {
    cuota1: leerCifrasImpago(f.cuota_1, 'el impago de la cuota 1'),
    cuota2: leerCifrasImpago(f.cuota_2, 'el impago de la cuota 2'),
  }
}

function leerPuntoDeCurva(v: unknown): PuntoDeCurvaDeMomento {
  const f = exigir(filaONula(v), 'un día de la curva de un momento')
  return {
    dia: exigir(numeroONulo(f.dia), 'el día de la curva'),
    cobradoPct: numeroONulo(f.cobrado_pct),
    cerrado: booleano(f.cerrado),
    cuotasCerradas: numero(f.cuotas_cerradas),
    cuotasTotales: numero(f.cuotas_totales),
  }
}

function leerCurvaDeMomento(v: unknown): CurvaDeMomento {
  const f = exigir(filaONula(v), 'la curva de un momento')
  return {
    numero: exigir(numeroDeCuota(f.sequence), 'el número de cuota de una curva'),
    puntos: comoLista(f.dias)
      .map(leerPuntoDeCurva)
      .sort((a, b) => a.dia - b.dia),
  }
}

export function leerMomento(v: unknown): Momento {
  const f = exigir(filaONula(v), 'un momento')
  const clave = exigir(texto(f.clave) || null, 'la clave de un momento')
  const desde = exigir(comoDia(f.desde), `la fecha de inicio de ${clave}`)
  const hasta = exigir(comoDia(f.hasta), `la fecha de cierre de ${clave}`)
  const inicialPct = exigir(numeroONulo(f.inicial_pct), `el porcentaje de inicial de ${clave}`)
  const intervaloDias = exigir(numeroONulo(f.intervalo_dias), `el plazo entre cuotas de ${clave}`)

  return {
    clave,
    inicialPct,
    intervaloDias,
    esActual: booleano(f.es_actual),
    desde,
    hasta,
    consumos: numero(f.consumos),
    consumoUsd: exigir(numeroONulo(f.financed_usd), `el total financiado de ${clave}`),
    personas: numero(f.personas),
    inicial: leerParte(f.inicial, `la inicial de ${clave}`),
    aCobrar: leerACobrar(f.a_cobrar),
    cuotas: comoLista(f.cuotas)
      .filter(noEsLaInicial)
      .map(leerCuota)
      .sort((a, b) => a.numero - b.numero),
    impago: leerImpago(f.impago),
    curvas: comoLista(f.curvas)
      .filter(noEsLaInicial)
      .map(leerCurvaDeMomento)
      .sort((a, b) => a.numero - b.numero),
  }
}

export function leerMomentos(crudo: unknown): RespuestaDeMomentos {
  const f = exigir(filaONula(crudo), 'nada')
  const hoy = exigir(leerHoyUsado(f.hoy), 'el día de hoy')
  return {
    hoy,
    graciaDias: numero(f.gracia_dias),
    graciaImpagoDias: numero(f.gracia_impago_dias),
    diasTarde: numeroONulo(f.dias_tarde) ?? 30,
    local: textoONulo(f.local),
    momentos: comoLista(f.momentos)
      .map(leerMomento)
      .sort(
        (a, b) =>
          (a.desde < b.desde ? -1 : a.desde > b.desde ? 1 : 0) ||
          a.inicialPct - b.inicialPct ||
          a.intervaloDias - b.intervaloDias,
      ),
  }
}
