import { Download } from 'lucide-react'

import { Badge, Button, InfoDot, formatNumero } from '@/components/ui'
import { Muestra } from '@/components/charts/lectura'
import { BarraDeEstados } from '@/components/admin/metricas/cohortes/BarraDeEstados'
import { CABECERA, CabecerasDelCobro, SEPARADOR } from '@/components/admin/metricas/cohortes/CeldasDelCobro'
import { COLOR_DE_ESTADO } from '@/components/admin/metricas/cohortes/colores'
import { ImporteDeCuota } from '@/components/admin/metricas/cohortes/ImporteDeCuota'
import { SeccionMetricas } from '@/components/admin/metricas/kit'
import { ROTULO_DE_ESTADO, aunNoVence, tramosDeCobro } from '@/features/admin/metricas/cohortes/estados'
import { pct } from '@/features/admin/metricas/cohortes/frases'
import { ESTADOS_DE_CUOTA, NUMEROS_DE_CUOTA } from '@/features/admin/metricas/cohortes/tipos'
import type { CuotaDeCohorte, ParteDeCuota } from '@/features/admin/metricas/cohortes/tipos'
import {
  columnasCsvDeMomentos,
  cuotaDeMomento,
  nombreDelCsvDeMomentos,
} from '@/features/admin/metricas/momentos/comparar'
import { descripcionDeRegla, nombreDeMomento, rangoDeFechas } from '@/features/admin/metricas/momentos/etiquetas'
import type { Momento } from '@/features/admin/metricas/momentos/tipos'
import { construirCsv, descargarCsv } from '@/lib/csv'

const CELDA = 'px-2.5 py-2'

function CeldaDeImporte({ parte, clase }: { parte: ParteDeCuota; clase?: string }) {
  return (
    <td className={`${CELDA} text-right`}>
      {parte.importe.payableUsd > 0 ? (
        <ImporteDeCuota
          importe={parte.importe}
          variante="celda"
          claseCifra={clase ?? 'type-panel-body text-on-surface-variant'}
        />
      ) : (
        <span className="type-panel-body text-panel-muted">—</span>
      )}
    </td>
  )
}

function FilaDeCuota({ n, cuota, hoy, de }: { n: number; cuota: CuotaDeCohorte | null; hoy: string; de: string }) {
  return (
    <span className="flex items-center gap-2">
      <span className="w-3 type-panel-caption text-panel-muted">{n}</span>
      {cuota ? (
        <>
          <BarraDeEstados
            tramos={tramosDeCobro(cuota)}
            rotulo={`${de}: cuota ${n} por estado`}
            titulo={`${de} · cuota ${n}`}
            total={cuota.importe}
            alto="fina"
            className="w-14 shrink-0"
          />
          <span className="whitespace-nowrap type-panel-caption font-semibold text-on-surface">
            {aunNoVence(cuota, hoy) && (cuota.cobradoPct ?? 0) === 0 ? (
              <span className="font-normal text-panel-muted">aún no vence</span>
            ) : cuota.cobradoPct === null ? (
              '—'
            ) : (
              pct(cuota.cobradoPct)
            )}
          </span>
        </>
      ) : (
        <span className="type-panel-caption text-panel-muted">—</span>
      )}
    </span>
  )
}

/**
 * Tabla comparada de todos los momentos, con las mismas columnas de cobro que
 * «Cobros › Semanas» (total a cobrar de cuotas 1 y 2, barra de estados,
 * cobrado, vencido, por vencer, cobrado por cuota 1 y 2) más Órdenes y la
 * columna aparte de Inicial cobrada (cuota 0) con su desglose.
 */
export function TablaDeMomentos({
  momentos,
  hoy,
  nombreLocal,
}: {
  momentos: ReadonlyArray<Momento>
  hoy: string
  nombreLocal: string | null
}) {
  function bajarCsv() {
    descargarCsv(nombreDelCsvDeMomentos(hoy, nombreLocal), construirCsv(columnasCsvDeMomentos(), [...momentos]))
  }

  return (
    <SeccionMetricas
      titulo="Estado de las cuotas por momento de la política de pagos"
      info="Una fila por momento de condiciones de pago (inicial % y plazo entre cuotas). Las columnas de cobro comparan las cuotas 1 y 2 en igualdad de condiciones entre momentos; la inicial ya cobrada (cuota 0) aparece aparte con su desglose."
      acciones={
        <Button variant="text" size="sm" onClick={bajarCsv} disabled={momentos.length === 0}>
          <Download size={15} aria-hidden />
          Descargar CSV
        </Button>
      }
    >
      <div className="-mx-3 overflow-x-auto overscroll-x-contain">
        <table className="w-full min-w-max border-collapse tabular-nums">
          <thead>
            <tr className="border-b border-panel-hairline-strong">
              <th scope="col" className={`${CABECERA} text-left`}>
                Momento
              </th>
              <th scope="col" className={`${CABECERA} text-right`}>
                Órdenes
              </th>
              <th scope="col" className={`${SEPARADOR} ${CABECERA} text-right`}>
                <span className="inline-flex items-center gap-1">
                  Inicial cobrada
                  <InfoDot
                    title="Inicial cobrada"
                    what="Lo ya cobrado el día de la orden en cuota 0 (con su desglose: financiado y Comisión Helios + IVA). Va aparte de las cuotas 1 y 2 para comparar el riesgo de impago en igualdad de condiciones."
                  />
                </span>
              </th>
              <CabecerasDelCobro />
              <th scope="col" className={`${CABECERA} text-right`}>
                Pacientes
              </th>
            </tr>
          </thead>
          <tbody>
            {momentos.map((m, idx) => {
              const nombre = nombreDeMomento(m)
              const a = m.aCobrar
              return (
                <tr
                  key={m.clave}
                  className={`border-b border-panel-hairline align-top last:border-0 ${
                    m.esActual ? 'bg-panel-raised/60 shadow-[inset_3px_0_0_var(--area)]' : ''
                  }`}
                >
                  <th scope="row" className="px-2.5 py-2 text-left">
                    <div className="flex items-center gap-2">
                      <span className="type-panel-body font-bold text-on-surface">{nombre}</span>
                      {m.esActual && <Badge tone="brand">Actual</Badge>}
                    </div>
                    <p className="type-panel-caption font-normal text-on-surface-variant">
                      Momento {idx + 1} · {rangoDeFechas(m.desde, m.hasta)}
                    </p>
                    <p className="type-panel-caption font-normal text-panel-muted">{descripcionDeRegla(m)}</p>
                  </th>

                  <td className={`${CELDA} text-right type-panel-body font-semibold text-on-surface`}>
                    {formatNumero(m.consumos, 0)}
                  </td>

                  <td className={`${SEPARADOR} ${CELDA} text-right`}>
                    {m.inicial.importe.payableUsd > 0 ? (
                      <ImporteDeCuota
                        importe={m.inicial.importe}
                        variante="celda"
                        claseCifra="type-panel-body font-semibold text-on-surface"
                      />
                    ) : (
                      <span className="type-panel-body text-panel-muted">—</span>
                    )}
                  </td>

                  <td className={`${SEPARADOR} ${CELDA} text-right`}>
                    <ImporteDeCuota
                      importe={a.importe}
                      variante="celda"
                      claseCifra="type-panel-body font-semibold text-on-surface"
                    />
                  </td>

                  <td className={CELDA}>
                    <span className="flex items-center gap-2.5">
                      <BarraDeEstados
                        tramos={tramosDeCobro(a)}
                        rotulo={`${nombre}: lo que hay que cobrar, por estado`}
                        titulo={`${nombre} · total a cobrar (cuotas 1 y 2)`}
                        total={a.importe}
                        alto="media"
                        className="w-20 shrink-0"
                      />
                      <span className="whitespace-nowrap type-panel-body font-bold text-on-surface">
                        {a.cobradoPct === null ? '—' : pct(a.cobradoPct)}
                      </span>
                    </span>
                  </td>

                  <CeldaDeImporte parte={a.cobrado} />
                  <CeldaDeImporte parte={a.estados.vencida} clase="type-panel-body font-semibold text-warning" />
                  <CeldaDeImporte parte={a.estados.por_vencer} />

                  <td className={`${SEPARADOR} ${CELDA}`}>
                    <span className="flex flex-col gap-1.5">
                      {NUMEROS_DE_CUOTA.map((n) => (
                        <FilaDeCuota key={n} n={n} cuota={cuotaDeMomento(m, n)} hoy={hoy} de={nombre} />
                      ))}
                    </span>
                  </td>

                  <td className={`${CELDA} text-right type-panel-body text-on-surface-variant`}>
                    {formatNumero(m.personas, 0)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <ul aria-label="Colores de los estados" className="flex flex-wrap gap-x-4 gap-y-1.5">
        {ESTADOS_DE_CUOTA.map((e) => (
          <li key={e} className="inline-flex items-center gap-1.5 type-panel-caption text-on-surface-variant">
            <Muestra color={COLOR_DE_ESTADO[e]} />
            {ROTULO_DE_ESTADO[e]}
          </li>
        ))}
      </ul>
    </SeccionMetricas>
  )
}
