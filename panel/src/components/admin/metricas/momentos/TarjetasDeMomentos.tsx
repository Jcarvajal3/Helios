import { Badge, formatNumero, formatUsd } from '@/components/ui'
import { BarraDeEstados } from '@/components/admin/metricas/cohortes/BarraDeEstados'
import { PctConUmbral } from '@/components/admin/tableros/PctConUmbral'
import { tramosDeCobro } from '@/features/admin/metricas/cohortes/estados'
import { pct } from '@/features/admin/metricas/cohortes/frases'
import { descripcionDeRegla, nombreDeMomento, rangoDeFechas } from '@/features/admin/metricas/momentos/etiquetas'
import type { Momento } from '@/features/admin/metricas/momentos/tipos'
import type { Umbral } from '@/features/admin/umbrales'

/**
 * Franja superior de resumen: una tarjeta por momento lado a lado para leer
 * de un vistazo la evolución entre momentos (cobrado en cuotas 1 y 2,
 * distribución por estado, impago de cuota 1 tras la gracia e inicial cobrada).
 */
export function TarjetasDeMomentos({
  momentos,
  umbral,
}: {
  momentos: ReadonlyArray<Momento>
  umbral: Umbral | null
}) {
  const cols =
    momentos.length <= 1
      ? 'grid-cols-1'
      : momentos.length === 2
        ? 'grid-cols-1 md:grid-cols-2'
        : 'grid-cols-1 md:grid-cols-3'

  return (
    <div className={`grid gap-4 ${cols}`}>
      {momentos.map((m, idx) => {
        const c1 = m.impago.cuota1
        const tieneInicial = m.inicial.importe.payableUsd > 0
        return (
          <article
            key={m.clave}
            className={`flex flex-col gap-3 rounded-panel-card border bg-panel-card p-4 ${
              m.esActual
                ? 'border-[color-mix(in_oklab,var(--area)_45%,transparent)] shadow-[0_1px_0_rgb(255_255_255/0.06)_inset]'
                : 'border-panel-hairline'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="type-panel-caption font-semibold uppercase tracking-wide text-panel-muted">
                  Momento {idx + 1} · {rangoDeFechas(m.desde, m.hasta)}
                </p>
                <h3 className="mt-0.5 type-panel-body font-bold text-on-surface">{nombreDeMomento(m)}</h3>
                <p className="type-panel-caption text-on-surface-variant">{descripcionDeRegla(m)}</p>
              </div>
              {m.esActual && <Badge tone="brand">Actual</Badge>}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="type-panel-caption text-on-surface-variant">Cobrado (cuotas 1 y 2)</span>
                <span className="type-panel-kpi tabular-nums text-on-surface">
                  {m.aCobrar.cobradoPct === null ? '—' : pct(m.aCobrar.cobradoPct)}
                </span>
              </div>
              <BarraDeEstados
                tramos={tramosDeCobro(m.aCobrar)}
                rotulo={`${nombreDeMomento(m)}: cuotas 1 y 2 por estado`}
                titulo={`${nombreDeMomento(m)} · cuotas 1 y 2`}
                total={m.aCobrar.importe}
                alto="media"
              />
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 type-panel-caption tabular-nums text-panel-muted">
                <span>
                  {formatNumero(m.consumos, 0)} {m.consumos === 1 ? 'orden' : 'órdenes'} ·{' '}
                  {formatNumero(m.personas, 0)} {m.personas === 1 ? 'paciente' : 'pacientes'}
                </span>
                <span>Por cobrar: {formatUsd(m.aCobrar.importe.payableUsd)}</span>
              </div>
            </div>

            <div className="mt-auto grid grid-cols-2 gap-3 border-t border-panel-hairline pt-3">
              <div>
                <p className="type-panel-caption text-panel-muted">Impago C1 tras gracia</p>
                <div className="mt-0.5 type-panel-body font-bold tabular-nums">
                  <PctConUmbral valor={c1.impagoPct} umbral={umbral} />
                </div>
                <p className="type-panel-caption tabular-nums text-panel-muted">
                  {c1.maduras === 0
                    ? `${formatNumero(c1.enGracia, 0)} en gracia / por vencer`
                    : `${formatNumero(c1.impagas, 0)} de ${formatNumero(c1.maduras, 0)} maduras`}
                </p>
              </div>
              <div className="text-right">
                <p className="type-panel-caption text-panel-muted">Inicial cobrada</p>
                <p className="mt-0.5 type-panel-body font-semibold tabular-nums text-on-surface">
                  {tieneInicial ? formatUsd(m.inicial.importe.payableUsd) : '—'}
                </p>
                <p className="type-panel-caption tabular-nums text-panel-muted">
                  {tieneInicial ? `financiado ${formatUsd(m.inicial.importe.financedUsd)}` : 'Sin inicial'}
                </p>
              </div>
            </div>
          </article>
        )
      })}
    </div>
  )
}
