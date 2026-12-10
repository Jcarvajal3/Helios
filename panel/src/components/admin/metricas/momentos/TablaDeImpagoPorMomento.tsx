import { Badge, InfoDot, Segmented, formatNumero, formatUsd } from '@/components/ui'
import { CABECERA, SEPARADOR } from '@/components/admin/metricas/cohortes/CeldasDelCobro'
import { SeccionMetricas } from '@/components/admin/metricas/kit'
import { PctConUmbral } from '@/components/admin/tableros/PctConUmbral'
import type { NumeroDeCuota } from '@/features/admin/metricas/cohortes/tipos'
import { nombreDeMomento, rangoDeFechas } from '@/features/admin/metricas/momentos/etiquetas'
import type { Momento } from '@/features/admin/metricas/momentos/tipos'
import type { CifrasPrimeraCuota } from '@/features/admin/riesgo/credito'
import type { Umbral } from '@/features/admin/umbrales'

const CELDA = 'px-2.5 py-2.5'

const OPCIONES_CUOTA = [
  { value: '1', label: 'Cuota 1' },
  { value: '2', label: 'Cuota 2' },
] as const

function ConAyuda({ texto, ayuda }: { texto: string; ayuda: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {texto}
      <InfoDot title={texto} what={ayuda} />
    </span>
  )
}

function CeldaImpago({
  pct,
  maduras,
  impagas,
  enGracia,
  umbral,
  resaltado = false,
}: {
  pct: number | null
  maduras: number
  impagas: number
  enGracia?: number
  umbral: Umbral | null
  resaltado?: boolean
}) {
  return (
    <td className={`${CELDA} text-right`}>
      <div className={resaltado ? 'type-panel-body font-bold' : 'type-panel-body font-semibold'}>
        <PctConUmbral valor={pct} umbral={umbral} />
      </div>
      <div className="type-panel-caption tabular-nums text-panel-muted">
        {maduras > 0
          ? `${formatNumero(impagas, 0)} de ${formatNumero(maduras, 0)}`
          : enGracia && enGracia > 0
            ? `${formatNumero(enGracia, 0)} por vencer`
            : 'sin maduras'}
      </div>
    </td>
  )
}

/**
 * Comparativa del impago al terminar la gracia y a 30 días por momento, con
 * las mismas definiciones que «Cobros › Impago por cuota»: cuota 1, cuota 2
 * y «cuota 2 de quien ya había pagado la 1» siempre a la vista, más el detalle
 * (a 30 días, financiado sin pagar y cuotas aún en gracia) de la cuota elegida.
 */
export function TablaDeImpagoPorMomento({
  momentos,
  cuota,
  onCambiarCuota,
  graciaImpagoDias,
  diasTarde,
  umbral,
}: {
  momentos: ReadonlyArray<Momento>
  cuota: NumeroDeCuota
  onCambiarCuota: (c: NumeroDeCuota) => void
  graciaImpagoDias: number
  diasTarde: number
  umbral: Umbral | null
}) {
  const cifrasDe = (m: Momento): CifrasPrimeraCuota => (cuota === 2 ? m.impago.cuota2 : m.impago.cuota1)

  return (
    <SeccionMetricas
      titulo="Impago al terminar la gracia, por momento"
      info={`Cuotas sin pagar el último día de la gracia (${graciaImpagoDias} días después del vencimiento) ÷ cuotas con la gracia terminada, contadas por número de cuotas. Las cuotas que todavía no han terminado su gracia no entran en el porcentaje para no confundir «aún no vence» con buen pago.`}
      ayuda={`Detalle a ${diasTarde} días y montos de la cuota ${cuota} (financiado sin comisión)`}
      acciones={
        <Segmented
          etiqueta="Detalle de cuota"
          options={[...OPCIONES_CUOTA]}
          value={String(cuota)}
          onChange={(v) => onCambiarCuota(v === '2' ? 2 : 1)}
        />
      }
    >
      <div className="-mx-3 overflow-x-auto overscroll-x-contain">
        <table className="w-full min-w-max border-collapse tabular-nums">
          <thead>
            <tr className="border-b border-panel-hairline-strong">
              <th scope="col" className={`${CABECERA} text-left`}>
                Momento
              </th>
              <th scope="col" className={`${SEPARADOR} ${CABECERA} text-right`}>
                <ConAyuda
                  texto="Cuota 1 sin pagar (%)"
                  ayuda={`Cuotas 1 sin pago registrado al terminar la gracia (${graciaImpagoDias} días) ÷ cuotas 1 maduras.`}
                />
              </th>
              <th scope="col" className={`${CABECERA} text-right`}>
                <ConAyuda
                  texto="Cuota 2 sin pagar (%)"
                  ayuda={`Cuotas 2 sin pago registrado al terminar la gracia (${graciaImpagoDias} días) ÷ cuotas 2 maduras, incluyendo a quien no pagó la 1.`}
                />
              </th>
              <th scope="col" className={`${CABECERA} text-right`}>
                <ConAyuda
                  texto="Cuota 2 de quien pagó la 1 (%)"
                  ayuda="Cuotas 2 sin pagar al terminar su gracia ÷ cuotas 2 maduras contando solo a quien ya había pagado la cuota 1 de la misma orden."
                />
              </th>
              <th scope="col" className={`${SEPARADOR} ${CABECERA} text-right`}>
                <ConAyuda
                  texto={`C${cuota} maduras`}
                  ayuda={`Cuotas ${cuota} que ya pasaron los ${graciaImpagoDias} días de gracia (denominador del porcentaje).`}
                />
              </th>
              <th scope="col" className={`${CABECERA} text-right`}>
                <ConAyuda
                  texto={`C${cuota} sin pagar a ${diasTarde} d (%)`}
                  ayuda={`Cuotas ${cuota} sin pagar a los ${diasTarde} días del vencimiento ÷ cuotas ${cuota} con ${diasTarde} días cumplidos.`}
                />
              </th>
              <th scope="col" className={`${CABECERA} text-right`}>
                <ConAyuda
                  texto={`C${cuota} financiado sin pagar`}
                  ayuda={`Financiado (sin comisión) de las cuotas ${cuota} sin pagar al terminar la gracia.`}
                />
              </th>
              <th scope="col" className={`${CABECERA} text-right`}>
                <ConAyuda
                  texto={`C${cuota} en gracia / por vencer`}
                  ayuda={`Cuotas ${cuota} que todavía no han terminado su gracia: aún no entran en el impago.`}
                />
              </th>
            </tr>
          </thead>
          <tbody>
            {momentos.map((m, idx) => {
              const c1 = m.impago.cuota1
              const c2 = m.impago.cuota2
              const tras = c2.trasPagarLaAnterior
              const sel = cifrasDe(m)
              return (
                <tr
                  key={m.clave}
                  className={`border-b border-panel-hairline align-top last:border-0 ${
                    m.esActual ? 'bg-panel-raised/60 shadow-[inset_3px_0_0_var(--area)]' : ''
                  }`}
                >
                  <th scope="row" className="px-2.5 py-2.5 text-left">
                    <div className="flex items-center gap-2">
                      <span className="type-panel-body font-bold text-on-surface">{nombreDeMomento(m)}</span>
                      {m.esActual && <Badge tone="brand">Actual</Badge>}
                    </div>
                    <p className="type-panel-caption font-normal text-panel-muted">
                      Momento {idx + 1} · {rangoDeFechas(m.desde, m.hasta)}
                    </p>
                  </th>

                  <CeldaImpago
                    pct={c1.impagoPct}
                    maduras={c1.maduras}
                    impagas={c1.impagas}
                    enGracia={c1.enGracia}
                    umbral={umbral}
                    resaltado={cuota === 1}
                  />

                  <CeldaImpago
                    pct={c2.impagoPct}
                    maduras={c2.maduras}
                    impagas={c2.impagas}
                    enGracia={c2.enGracia}
                    umbral={umbral}
                    resaltado={cuota === 2}
                  />

                  <CeldaImpago
                    pct={tras?.impagoPct ?? null}
                    maduras={tras?.maduras ?? 0}
                    impagas={tras?.impagas ?? 0}
                    umbral={umbral}
                  />

                  <td className={`${SEPARADOR} ${CELDA} text-right type-panel-body text-on-surface`}>
                    {formatNumero(sel.maduras, 0)}
                  </td>

                  <CeldaImpago
                    pct={sel.impago30Pct}
                    maduras={sel.maduras30}
                    impagas={sel.impagas30}
                    umbral={umbral}
                  />

                  <td className={`${CELDA} text-right type-panel-body text-on-surface-variant`}>
                    {sel.impagasMonto > 0 ? formatUsd(sel.impagasMonto) : '—'}
                  </td>

                  <td className={`${CELDA} text-right type-panel-body text-panel-muted`}>
                    {sel.enGracia > 0 ? formatNumero(sel.enGracia, 0) : '0'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </SeccionMetricas>
  )
}
