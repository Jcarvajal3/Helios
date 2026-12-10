import { ChartCard } from '@/components/charts'
import type { EntradaDeLeyenda } from '@/components/charts/tarjeta'
import { TablaDelGrafico } from '@/components/charts/comun'
import { indiceCercano } from '@/components/charts/geometria'
import { Globo, lecturaDelPunto, useSenalado } from '@/components/charts/lectura'
import type { FilaDelGlobo } from '@/components/charts/lectura'
import { Segmented, formatPct } from '@/components/ui'
import { MARCAS_PCT, marcasDeDias, xDeDia, yDePct } from '@/features/admin/metricas/cohortes/curva'
import { pct } from '@/features/admin/metricas/cohortes/frases'
import { rotuloDeDia } from '@/features/admin/metricas/cohortes/semanas'
import type { NumeroDeCuota } from '@/features/admin/metricas/cohortes/tipos'
import {
  curvaDeMomento,
  posicionarFinales,
  prepararSerieDeCurva,
  tramoDeCurvas,
} from '@/features/admin/metricas/momentos/curvas'
import { nombreCortoDeMomento, nombreDeMomento } from '@/features/admin/metricas/momentos/etiquetas'
import type { Momento, PuntoDeCurvaDeMomento } from '@/features/admin/metricas/momentos/tipos'
import { colorDeMomento } from './colores'

const ALTO = 210
const formatoPct = (v: number) => formatPct(v, 1)

/**
 * Curvas acumuladas de cobro superpuestas entre momentos (−6 … +14 días desde
 * el vencimiento) para la cuota 1 o la cuota 2.
 *
 * Trazo continuo: días que ya cerraron TODAS las cuotas de ese momento.
 * Trazo discontinuo: días con madurez parcial (medidos solo sobre las cuotas
 * de ese momento que ya pasaron ese día, sin sesgo de supervivencia).
 */
export function CurvasDeMomentos({
  momentos,
  cuota,
  onCambiarCuota,
  graciaDias,
}: {
  momentos: ReadonlyArray<Momento>
  cuota: NumeroDeCuota
  onCambiarCuota: (c: NumeroDeCuota) => void
  graciaDias: number
}) {
  const pares = momentos.map((m, idx) => ({
    momento: m,
    color: colorDeMomento(idx, momentos.length, m.esActual),
    puntos: curvaDeMomento(m, cuota)?.puntos ?? [],
  }))

  const t = tramoDeCurvas(pares.map((p) => p.puntos))
  const diasBase: ReadonlyArray<number> =
    pares.find((p) => p.puntos.length > 0)?.puntos.map((x) => x.dia) ??
    Array.from({ length: t.hasta - t.desde + 1 }, (_, i) => t.desde + i)

  const n = diasBase.length
  const { punto, senalar, lienzo } = useSenalado(n, indiceCercano)

  const seriesPreparadas = pares.map((p) => ({
    ...p,
    serie: prepararSerieDeCurva(p.momento.clave, p.puntos, t),
  }))

  const tieneAlgunDato = seriesPreparadas.some((s) => s.serie.ultimo !== null)
  const hayParciales = seriesPreparadas.some((s) => s.serie.trazoParcial.length > 0)

  const titulo = `Cuota ${cuota}: curvas de cobro comparadas por momento (%)`
  const leyenda: Array<EntradaDeLeyenda> = seriesPreparadas.map((s) => ({
    rotulo: nombreDeMomento(s.momento),
    color: s.color,
    forma: s.serie.trazoCerrado.length === 0 && s.serie.trazoParcial.length > 0 ? 'discontinua' : 'linea',
  }))

  const controles = (
    <Segmented
      etiqueta="Qué cuota"
      options={[
        { value: '1', label: 'Cuota 1' },
        { value: '2', label: 'Cuota 2' },
      ]}
      value={String(cuota)}
      onChange={(v) => onCambiarCuota(v === '2' ? 2 : 1)}
    />
  )

  const resumen = (() => {
    const partes = seriesPreparadas.map((s) => {
      const enGracia = s.puntos.find((x) => x.dia === graciaDias)
      if (!enGracia || enGracia.cobradoPct === null) return `${nombreCortoDeMomento(s.momento)}: aún sin cierre en +${graciaDias} d`
      const sufijo = enGracia.cerrado ? '' : ` (${enGracia.cuotasCerradas}/${enGracia.cuotasTotales} cuotas)`
      return `${nombreCortoDeMomento(s.momento)}: ${pct(enGracia.cobradoPct)}${sufijo}`
    })
    return `Al cierre de la gracia (+${graciaDias} días) — ${partes.join(' · ')}.`
  })()

  const marco = {
    titulo,
    info: `Cobrado acumulado de la cuota ${cuota} hasta cada día contado desde su vencimiento (por día operativo en que se registró el pago) ÷ total de las cuotas que ya cerraron ese día, en dólares con comisión. La franja marca los ${graciaDias} días de gracia (lo cobrado hasta su borde es a tiempo). Un tramo discontinuo indica que solo una parte de las cuotas de ese momento ha llegado todavía a ese día.`,
    resumen,
    leyenda,
    controles,
  }

  if (n === 0 || !tieneAlgunDato) {
    return (
      <ChartCard {...marco}>
        <p className="type-panel-body text-panel-muted">
          Todavía no hay cuotas {cuota} que hayan alcanzado la ventana de la curva en ninguno de los momentos.
        </p>
      </ChartCard>
    )
  }

  const finales = posicionarFinales(
    seriesPreparadas.flatMap((s) =>
      s.serie.ultimo && s.serie.ultimo.cobradoPct !== null
        ? [{ clave: s.momento.clave, dia: s.serie.ultimo.dia, pct: s.serie.ultimo.cobradoPct }]
        : [],
    ),
    t,
    ALTO,
    16,
  )
  const finalPorClave = new Map(finales.map((f) => [f.clave, f]))

  const diaActivo = punto === null ? null : (diasBase[punto] ?? null)
  const puntoDe = (puntos: ReadonlyArray<PuntoDeCurvaDeMomento>, dia: number): PuntoDeCurvaDeMomento | undefined =>
    puntos.find((p) => p.dia === dia)

  const filasDelGlobo: Array<FilaDelGlobo> =
    diaActivo === null
      ? []
      : seriesPreparadas.map((s) => {
          const pt = puntoDe(s.puntos, diaActivo)
          const valor =
            !pt || pt.cobradoPct === null
              ? 'aún no llega'
              : pt.cerrado
                ? `${pct(pt.cobradoPct)} (${pt.cuotasCerradas}/${pt.cuotasTotales})`
                : `${pct(pt.cobradoPct)} (${pt.cuotasCerradas}/${pt.cuotasTotales} parcial)`
          return {
            key: s.momento.clave,
            rotulo: nombreCortoDeMomento(s.momento),
            valor,
            color: s.color,
            forma: pt && !pt.cerrado ? ('discontinua' as const) : ('linea' as const),
          }
        })

  const notaDelDia =
    diaActivo !== null && graciaDias > 0 && diaActivo >= 0 && diaActivo <= graciaDias
      ? `Día de gracia: lo pagado hasta el día +${graciaDias} es a tiempo`
      : undefined

  const xVence = xDeDia(0, t)
  const xGracia = xDeDia(Math.min(graciaDias, t.hasta), t)
  const diaDeEntrada = Math.max(0, diasBase.indexOf(0))

  return (
    <ChartCard
      {...marco}
      tabla={
        <TablaDelGrafico
          series={seriesPreparadas.map((s) => ({ key: s.momento.clave, label: nombreDeMomento(s.momento) }))}
          points={diasBase.map((dia) => ({
            key: String(dia),
            label: rotuloDeDia(dia),
            values: seriesPreparadas.map((s) => puntoDe(s.puntos, dia)?.cobradoPct ?? null),
            note: seriesPreparadas
              .map((s) => {
                const pt = puntoDe(s.puntos, dia)
                return pt ? `${pt.cuotasCerradas}/${pt.cuotasTotales}` : '0/0'
              })
              .join(' · '),
          }))}
          format={formatoPct}
          ejeLabel="Día"
          unidadLabel="Cuotas cerradas por momento"
        />
      }
    >
      <div className="flex gap-2 pt-2">
        <div className="relative w-11 shrink-0" style={{ height: ALTO }} aria-hidden>
          {MARCAS_PCT.map((m) => (
            <span
              key={m}
              className="absolute right-0 translate-y-1/2 type-panel-caption tabular-nums text-panel-muted"
              style={{ bottom: `${m}%` }}
            >
              {m} %
            </span>
          ))}
        </div>

        <div
          role="img"
          aria-label={`${titulo}. ${n} días, de ${rotuloDeDia(t.desde)} a ${rotuloDeDia(t.hasta)}. Las flechas los recorren; los números están en la tabla.`}
          {...lienzo}
          onFocus={(e) => {
            if (punto === null && e.currentTarget.matches(':focus-visible')) senalar(diaDeEntrada)
          }}
          className="relative min-w-0 flex-1 touch-pan-y rounded-extra-small"
          style={{ height: ALTO }}
        >
          {graciaDias > 0 && xGracia > xVence && (
            <span
              aria-hidden
              className="absolute inset-y-0"
              style={{
                left: `${xVence}%`,
                width: `${xGracia - xVence}%`,
                backgroundColor: 'color-mix(in oklab, var(--area) 9%, transparent)',
              }}
            />
          )}

          {MARCAS_PCT.map((m) => (
            <span
              key={m}
              aria-hidden
              className={`absolute inset-x-0 -mb-px border-t ${
                m === 0 ? 'border-panel-hairline-strong' : 'border-panel-hairline'
              }`}
              style={{ bottom: `${m}%` }}
            />
          ))}

          <span
            aria-hidden
            className="absolute inset-y-0 -translate-x-1/2 border-l border-dashed border-panel-hairline-strong"
            style={{ left: `${xVence}%` }}
          />

          {diaActivo !== null && (
            <span
              aria-hidden
              className="absolute inset-y-0 w-px -translate-x-1/2 bg-on-surface/20"
              style={{ left: `${xDeDia(diaActivo, t)}%` }}
            />
          )}

          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden
            className="absolute inset-0 size-full overflow-visible"
          >
            {seriesPreparadas.map((s) => {
              const grosor = s.momento.esActual ? 2.5 : 2
              return (
                <g key={s.momento.clave}>
                  {s.serie.trazoParcial && (
                    <path
                      d={s.serie.trazoParcial}
                      fill="none"
                      strokeWidth={grosor}
                      strokeDasharray="5 4"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                      style={{ stroke: s.color, opacity: 0.8 }}
                    />
                  )}
                  {s.serie.trazoCerrado && (
                    <path
                      d={s.serie.trazoCerrado}
                      fill="none"
                      strokeWidth={grosor}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                      style={{ stroke: s.color }}
                    />
                  )}
                </g>
              )
            })}
          </svg>

          {seriesPreparadas.map((s) => {
            const ultimo = s.serie.ultimo
            const rotulo = finalPorClave.get(s.momento.clave)
            if (!ultimo || ultimo.cobradoPct === null || !rotulo) return null
            const activoEnDia = diaActivo !== null ? puntoDe(s.puntos, diaActivo) : undefined
            return (
              <span key={`fin-${s.momento.clave}`} aria-hidden>
                {activoEnDia && activoEnDia.cobradoPct !== null && (
                  <span
                    className="absolute z-10 size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full ring-2 ring-panel-card"
                    style={{
                      left: `${xDeDia(activoEnDia.dia, t)}%`,
                      bottom: `${yDePct(activoEnDia.cobradoPct)}%`,
                      backgroundColor: s.color,
                    }}
                  />
                )}
                <span
                  className="absolute z-10 size-2 -translate-x-1/2 translate-y-1/2 rounded-full ring-2 ring-panel-card"
                  style={{
                    left: `${xDeDia(ultimo.dia, t)}%`,
                    bottom: `${yDePct(ultimo.cobradoPct)}%`,
                    backgroundColor: s.color,
                  }}
                />
                <span
                  className="absolute z-10 translate-y-1/2 whitespace-nowrap type-panel-caption font-semibold tabular-nums"
                  style={{
                    left: `calc(${xDeDia(ultimo.dia, t)}% + 8px)`,
                    bottom: `${rotulo.yAjustada}%`,
                    color: s.color,
                  }}
                >
                  {pct(ultimo.cobradoPct)}
                </span>
              </span>
            )
          })}

          {diaActivo !== null && (
            <Globo
              x={xDeDia(diaActivo, t)}
              titulo={rotuloDeDia(diaActivo)}
              filas={filasDelGlobo}
              nota={notaDelDia}
            />
          )}
        </div>

        <div className="w-16 shrink-0" />
      </div>

      <div className="flex gap-2">
        <div className="w-11 shrink-0" />
        <div className="relative mt-2 h-4 min-w-0 flex-1" aria-hidden>
          {marcasDeDias(t).map((d) => {
            const x = xDeDia(d, t)
            const ancla = x < 8 ? 'left-0' : x > 92 ? 'right-0' : '-translate-x-1/2'
            return (
              <span
                key={d}
                className={`absolute whitespace-nowrap type-panel-caption tabular-nums ${ancla} ${
                  d === 0 ? 'font-semibold text-on-surface' : 'text-panel-muted'
                }`}
                style={x < 8 || x > 92 ? undefined : { left: `${x}%` }}
              >
                {rotuloDeDia(d)}
              </span>
            )
          })}
        </div>
        <div className="w-16 shrink-0" />
      </div>

      {hayParciales && (
        <p className="mt-2 type-panel-caption text-panel-muted">
          Línea continua: todas las cuotas del momento ya cerraron ese día. Línea discontinua: avance parcial sobre las
          cuotas que ya llegaron a ese día.
        </p>
      )}

      <p aria-live="polite" className="sr-only">
        {diaActivo !== null ? lecturaDelPunto(rotuloDeDia(diaActivo), filasDelGlobo, notaDelDia) : ''}
      </p>
    </ChartCard>
  )
}
