import { ChartCard, SERIE, escalaBonita } from '@/components/charts'
import { TablaDelGrafico } from '@/components/charts/comun'
import { apilar, columnaBajo } from '@/components/charts/geometria'
import { Globo, lecturaDelPunto, useSenalado } from '@/components/charts/lectura'
import type { FilaDelGlobo } from '@/components/charts/lectura'
import { COLOR_DE_ESTADO } from '@/components/admin/metricas/cohortes/colores'
import { Segmented, formatPct, formatUsd, formatUsdShort } from '@/components/ui'
import { desgloseCorto } from '@/features/admin/metricas/cohortes/desglose'
import { ROTULO_DE_ESTADO } from '@/features/admin/metricas/cohortes/estados'
import { pct } from '@/features/admin/metricas/cohortes/frases'
import { ESTADOS_DE_CUOTA } from '@/features/admin/metricas/cohortes/tipos'
import type { UnidadDeGrafico } from '@/features/admin/metricas/momentos/busqueda'
import { columnasDeMomentos, fraseDelGraficoDeMomentos } from '@/features/admin/metricas/momentos/comparar'
import type { ColumnaDeMomento } from '@/features/admin/metricas/momentos/comparar'
import type { Momento } from '@/features/admin/metricas/momentos/tipos'

const ALTO = 220
const ANCHO = 'min(64px, calc(100% - 16px))'
const MARCAS_PCT = [0, 25, 50, 75, 100] as const

const OPCIONES_UNIDAD: ReadonlyArray<{ value: UnidadDeGrafico; label: string }> = [
  { value: 'pct', label: '% del total' },
  { value: 'usd', label: 'Dólares ($)' },
]

/**
 * Gráfico de columnas apiladas por momento y estado de las cuotas 1 y 2.
 * Por defecto en «% del total» para comparar momentos de distinto volumen en
 * igualdad de condiciones; con «Dólares ($)» muestra el volumen real a cobrar.
 */
export function GraficoDeMomentos({
  momentos,
  unidad,
  onCambiarUnidad,
}: {
  momentos: ReadonlyArray<Momento>
  unidad: UnidadDeGrafico
  onCambiarUnidad: (u: UnidadDeGrafico) => void
}) {
  const columnas = columnasDeMomentos(momentos, unidad)
  const n = columnas.length
  const { punto, senalar, lienzo } = useSenalado(n, columnaBajo)
  const muestras = ESTADOS_DE_CUOTA.map((e) => COLOR_DE_ESTADO[e])

  const enPct = unidad === 'pct'
  const escalaUsd = escalaBonita(Math.max(0, ...columnas.map((c) => c.total.payableUsd)))
  const tope = enPct ? 100 : escalaUsd.tope
  const marcas: ReadonlyArray<number> = enPct ? MARCAS_PCT : escalaUsd.marcas

  const marco = {
    titulo: enPct
      ? 'Estado de las cuotas 1 y 2 por momento (% del total a cobrar)'
      : 'Total a cobrar de cuotas 1 y 2 por momento, por estado ($)',
    info: 'Cada columna reparte el total a cobrar de las cuotas 1 y 2 (con comisión y su desglose) de todas las órdenes confirmadas en ese momento según su estado hoy. La inicial cobrada (cuota 0) se muestra aparte en el globo y en la tabla.',
    resumen: fraseDelGraficoDeMomentos(momentos),
    leyenda: ESTADOS_DE_CUOTA.map((e, i) => ({ rotulo: ROTULO_DE_ESTADO[e], color: muestras[i] ?? SERIE.principal })),
    controles: (
      <Segmented
        etiqueta="Unidad del gráfico"
        options={[...OPCIONES_UNIDAD]}
        value={unidad}
        onChange={onCambiarUnidad}
      />
    ),
  }

  if (n === 0 || (!enPct && tope === 0)) {
    return (
      <ChartCard {...marco}>
        <p className="type-panel-body text-panel-muted">Todavía no hay momentos con cuotas por cobrar.</p>
      </ChartCard>
    )
  }

  const filasDe = (c: ColumnaDeMomento): FilaDelGlobo[] => [
    ...ESTADOS_DE_CUOTA.map((e, i) => {
      const usd = c.dolares[i] ?? 0
      const p = c.porcentajes[i] ?? 0
      return {
        key: e,
        rotulo: ROTULO_DE_ESTADO[e],
        valor: `${formatUsd(usd)}${c.total.payableUsd > 0 && usd > 0 ? ` · ${pct(p)}` : ''}`,
        color: usd > 0 ? (muestras[i] ?? SERIE.principal) : SERIE.tenue,
        forma: 'punto' as const,
      }
    }),
    { key: '__total', rotulo: 'Total cuotas 1 y 2', valor: formatUsd(c.total.payableUsd), color: 'transparent' },
    ...(c.inicial.importe.payableUsd > 0
      ? [{ key: '__inicial', rotulo: 'Inicial ya cobrada', valor: formatUsd(c.inicial.importe.payableUsd), color: 'transparent' }]
      : []),
  ]

  const notaDe = (c: ColumnaDeMomento) =>
    `${c.subtitulo} · ${desgloseCorto(c.total)}${c.cobradoPct === null ? '' : ` · cobrado el ${pct(c.cobradoPct)}`}`

  const activa = punto === null ? null : (columnas[punto] ?? null)

  return (
    <ChartCard
      {...marco}
      tabla={
        <TablaDelGrafico
          series={[
            ...ESTADOS_DE_CUOTA.map((e) => ({ key: e, label: ROTULO_DE_ESTADO[e] })),
            ...(enPct
              ? []
              : [
                  { key: '__total', label: 'Total a cobrar (cuotas 1 y 2)' },
                  { key: '__consumo', label: 'Financiado (sin comisión)' },
                  { key: '__fee', label: 'Comisión Helios + IVA' },
                  { key: '__inicial', label: 'Inicial cobrada' },
                ]),
          ]}
          points={columnas.map((c) => ({
            key: c.clave,
            label: c.titulo,
            values: enPct
              ? [...c.porcentajes]
              : [...c.dolares, c.total.payableUsd, c.total.financedUsd, c.total.feeUsd, c.inicial.importe.payableUsd],
            note: c.cobradoPct === null ? '—' : pct(c.cobradoPct),
          }))}
          format={enPct ? (v) => formatPct(v, 1) : formatUsd}
          ejeLabel="Momento"
          unidadLabel="Cobrado (%)"
        />
      }
    >
      <div className="flex gap-2 pt-6">
        <div className="relative w-12 shrink-0" style={{ height: ALTO }} aria-hidden>
          {marcas.map((m) => (
            <span
              key={m}
              className="absolute right-0 translate-y-1/2 type-panel-caption tabular-nums text-panel-muted"
              style={{ bottom: `${(m / tope) * 100}%` }}
            >
              {enPct ? `${m} %` : formatUsdShort(m)}
            </span>
          ))}
        </div>

        <div
          role="img"
          aria-label={`${marco.titulo}. ${n} momentos. Las flechas los recorren; los números están en la tabla.`}
          {...lienzo}
          onFocus={(e) => {
            if (punto === null && e.currentTarget.matches(':focus-visible')) senalar(n - 1)
          }}
          className="relative min-w-0 flex-1 touch-pan-y rounded-extra-small"
          style={{ height: ALTO }}
        >
          {marcas.map((m) => (
            <span
              key={m}
              aria-hidden
              className={`absolute inset-x-0 -mb-px border-t ${
                m === 0 ? 'border-panel-hairline-strong' : 'border-panel-hairline'
              }`}
              style={{ bottom: `${(m / tope) * 100}%` }}
            />
          ))}

          <div className="absolute inset-0 flex items-end" aria-hidden>
            {columnas.map((c, i) => {
              const { tramos, cima: arriba } = apilar(c.valores, tope)
              const etiquetaCima = enPct
                ? c.cobradoPct === null
                  ? null
                  : `${pct(c.cobradoPct)} cobrado`
                : c.total.payableUsd > 0
                  ? formatUsdShort(c.total.payableUsd)
                  : null
              return (
                <div
                  key={c.clave}
                  className="relative h-full min-w-0 flex-1 transition-opacity duration-[var(--transition-fast)]"
                  style={{ opacity: punto === null || punto === i ? 1 : 0.45 }}
                >
                  {tramos.length === 0 ? (
                    <span
                      className="absolute bottom-0 left-1/2 h-0.75 -translate-x-1/2 rounded-full"
                      style={{ width: ANCHO, backgroundColor: SERIE.tenue }}
                    />
                  ) : (
                    tramos.map((t, k) => (
                      <span
                        key={t.serie}
                        className={`absolute left-1/2 -translate-x-1/2 ${k === tramos.length - 1 ? 'rounded-t-extra-small' : ''}`}
                        style={{
                          bottom: k === 0 ? 0 : `calc(${t.base}% + 2px)`,
                          height: k === 0 ? `${t.alto}%` : `max(1px, calc(${t.alto}% - 2px))`,
                          width: ANCHO,
                          backgroundColor: muestras[t.serie] ?? SERIE.principal,
                        }}
                      />
                    ))
                  )}
                  {punto === null && etiquetaCima && (
                    <span
                      className="absolute left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap type-panel-caption font-semibold tabular-nums text-on-surface"
                      style={{ bottom: `${arriba}%` }}
                    >
                      {etiquetaCima}
                    </span>
                  )}
                </div>
              )
            })}
          </div>

          {activa && punto !== null && (
            <Globo
              x={((punto + 0.5) / n) * 100}
              titulo={activa.titulo}
              filas={filasDe(activa)}
              nota={notaDe(activa)}
            />
          )}
        </div>
      </div>

      <div className="flex gap-2" aria-hidden>
        <div className="w-12 shrink-0" />
        <div className="mt-2 flex min-w-0 flex-1">
          {columnas.map((c, i) => (
            <div key={c.clave} className="flex min-w-0 flex-1 flex-col items-center text-center">
              <span
                className={`max-w-full truncate type-panel-caption ${
                  i === punto || c.esActual ? 'font-semibold text-on-surface' : 'text-on-surface-variant'
                }`}
              >
                {c.rotulo}
              </span>
              <span className="max-w-full truncate type-panel-caption text-panel-muted">{c.subtitulo}</span>
            </div>
          ))}
        </div>
      </div>

      <p aria-live="polite" className="sr-only">
        {activa ? lecturaDelPunto(activa.titulo, filasDe(activa), notaDe(activa)) : ''}
      </p>
    </ChartCard>
  )
}
