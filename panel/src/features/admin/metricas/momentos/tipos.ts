import type {
  ACobrar,
  CuotaDeCohorte,
  NumeroDeCuota,
  ParteDeCuota,
} from '@/features/admin/metricas/cohortes/tipos'
import type { CifrasPrimeraCuota } from '@/features/admin/riesgo/credito'

// ═══════════════════════════════════════════════════════════════════════════
// La forma de la respuesta de `admin_metricas_momentos`: cada momento clave
// de la política de pagos del paciente (porcentaje de inicial y plazo entre
// cuotas) tratado como una cohorte completa.
// ═══════════════════════════════════════════════════════════════════════════

/** Un día de la curva acumulada de cobro de un momento para una cuota. */
export type PuntoDeCurvaDeMomento = {
  /** Días relativos al vencimiento (0 = el día en que vence). */
  dia: number
  /**
   * % cobrado acumulado hasta ese día sobre las cuotas que ya cerraron ese
   * día (`due_date + dia < hoy`). `null` si ninguna cuota del momento ha
   * llegado todavía a ese día.
   */
  cobradoPct: number | null
  /** `true` cuando TODAS las cuotas del momento ya cerraron ese día. */
  cerrado: boolean
  /** Cuántas cuotas del momento ya cerraron ese día (denominador del %). */
  cuotasCerradas: number
  /** Total de cuotas de esa secuencia en el momento. */
  cuotasTotales: number
}

export type CurvaDeMomento = {
  numero: NumeroDeCuota
  puntos: ReadonlyArray<PuntoDeCurvaDeMomento>
}

export type ImpagoDeMomento = {
  cuota1: CifrasPrimeraCuota
  cuota2: CifrasPrimeraCuota
}

/** Un momento de la política de pagos del paciente (inicial % + plazo de cuotas). */
export type Momento = {
  clave: string
  inicialPct: number
  intervaloDias: number
  /** Coincide con las reglas vigentes hoy en `business_parameters`. */
  esActual: boolean
  /** Primer y último día operativo con órdenes confirmadas en este momento. */
  desde: string
  hasta: string
  /** Órdenes confirmadas en este momento. */
  consumos: number
  /** Total financiado sin comisión (incluye la parte financiada de la inicial). */
  consumoUsd: number
  /** Pacientes distintos con cuotas en este momento. */
  personas: number
  /** Inicial (cuota 0) ya cobrada al activar las órdenes, separada de cuotas 1 y 2. */
  inicial: ParteDeCuota
  /** Total a cobrar de cuotas 1 y 2, con sus 5 estados y desgloses. */
  aCobrar: ACobrar
  /** Cuota 1 y cuota 2, en ese orden. */
  cuotas: ReadonlyArray<CuotaDeCohorte>
  /** Impago al terminar la gracia y a 30 días (cuota 1, cuota 2 y C2 tras pagar C1). */
  impago: ImpagoDeMomento
  /** Curvas acumuladas de cobro (−6…+14 días) para cuota 1 y cuota 2. */
  curvas: ReadonlyArray<CurvaDeMomento>
}

/** Respuesta completa de `admin_metricas_momentos`. */
export type RespuestaDeMomentos = {
  hoy: string
  /** Días de gracia de «a tiempo» (`on_time_grace_days`), para la franja de las curvas. */
  graciaDias: number
  /** Días de gracia del impago (`late_fee_grace_days`), igual que Impago por cuota. */
  graciaImpagoDias: number
  /** Días del impago tardío estándar (30). */
  diasTarde: number
  local: string | null
  /** En orden cronológico: del primer momento al más reciente. */
  momentos: ReadonlyArray<Momento>
}
