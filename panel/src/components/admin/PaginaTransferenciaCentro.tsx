import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Building2, FileText } from 'lucide-react'

import { DataTable, ENLACE_EN_CELDA } from '@/components/DataTable'
import type { Column } from '@/components/DataTable'
import { SeccionSinLeer } from '@/components/admin/directorio/SeccionSinLeer'
import { CabeceraDeFicha, MarcoDeFicha, ResumenDeFicha, VolverA } from '@/components/admin/ficha'
import {
  Badge,
  Button,
  Callout,
  Card,
  DataLabel,
  IconoDeArea,
  Seccion,
  SkeletonList,
  claseDeBoton,
  formatBcvRate,
  formatBcvRateDe,
  formatDateTime,
  formatDay,
  formatMoneda,
  formatUsd,
  formatVes,
} from '@/components/ui'
import { payoutReceiptUrl } from '@/features/admin/api'
import { MOTIVO_DE_LIQUIDACION, nombreDelMedio } from '@/features/admin/liquidaciones'
import { consultaTransferenciaCentro } from '@/features/admin/pagosCentros'
import type { LineaTransferenciaCentro, ResumenEspecialistaTransferencia } from '@/features/admin/pagosCentros'
import { csvDinero } from '@/lib/csv'
import { describeError } from '@/lib/supabase'

/**
 * Detalle de una transferencia consolidada a un centro médico (`center_payouts`).
 * Muestra el resumen del pago, el comprobante firmado, el desglose por
 * especialista y todas las liquidaciones saldadas.
 */
export function PaginaTransferenciaCentro({
  centerPayoutId,
  desdeElCentro,
}: {
  centerPayoutId: string
  desdeElCentro: boolean
}) {
  const navigate = useNavigate()
  const query = useQuery(consultaTransferenciaCentro(centerPayoutId))
  const payout = query.data

  return (
    <>
      {desdeElCentro && payout ? (
        <VolverA link={{ to: '/admin/pagos-clinicas/centro/$id', params: { id: payout.center.id }, search: {} }}>
          Pagos a {payout.center.name}
        </VolverA>
      ) : (
        <VolverA link={{ to: '/admin/pagos-clinicas', search: { vista: 'pagos' } }}>
          Transferencias a clínicas
        </VolverA>
      )}

      {query.isPending && <SkeletonList rows={3} />}

      {query.isError && (
        <SeccionSinLeer
          titulo="No se pudo abrir la transferencia consolidada"
          error={query.error}
          onReintentar={() => void query.refetch()}
        />
      )}

      {payout && (
        <MarcoDeFicha
          cabecera={
            <CabeceraDeFicha
              identidad={<IconoDeArea icon={Building2} tamano="md" />}
              nombre={
                <Link to="/admin/centros/$id" params={{ id: payout.center.id }} className="hover:underline">
                  {payout.center.name}
                </Link>
              }
              insignias={
                <>
                  <Badge tone="brand">
                    Centro · {payout.byDoctor.length}{' '}
                    {payout.byDoctor.length === 1 ? 'especialista' : 'especialistas'}
                  </Badge>
                  {payout.center.isTest && <Badge>Prueba</Badge>}
                </>
              }
              datos={[
                `Salió del banco el ${formatDay(payout.paidOn)}`,
                `por ${nombreDelMedio(payout.method)}`,
                payout.reference ? `referencia ${payout.reference}` : null,
              ]}
              acciones={
                <Link
                  to="/admin/pagos-clinicas/centro/$id"
                  params={{ id: payout.center.id }}
                  search={{}}
                  className={`whitespace-nowrap ${claseDeBoton('tonal', 'sm')}`}
                >
                  Ver pagos del centro
                </Link>
              }
            />
          }
          carril={
            <>
              <ResumenDeFicha
                cifras={[
                  {
                    label: 'Transferido (consolidado)',
                    value: formatUsd(payout.amountUsd),
                    info: 'Monto total transferido al centro médico: consultas de sus especialistas (sin la Comisión Helios, que paga el paciente) más las comisiones de su personal.',
                    hint:
                      [
                        payout.desglose
                          ? `Consultas ${formatUsd(payout.desglose.consultasUsd)} + Comisiones del personal ${formatUsd(payout.desglose.comisionesUsd)}`
                          : null,
                        payout.amountVes != null
                          ? `${formatVes(payout.amountVes)}${
                              payout.fxRate != null && tieneDolares(payout.items)
                                ? ` a ${formatBcvRate(payout.fxRate)}`
                                : ''
                            }`
                          : null,
                        payout.amountEur != null && payout.amountEur > 0
                          ? `${formatMoneda(payout.amountEur, 'EUR')} en euros${
                              payout.fxRateEur != null ? ` a ${formatBcvRateDe(payout.fxRateEur, 'EUR')}` : ''
                            }`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || undefined,
                  },
                ]}
              />

              <Card as="section" className="flex flex-col gap-4">
                <h2 className="type-panel-label text-on-surface-variant">El registro</h2>
                <Dato label="Registrada">
                  {formatDateTime(payout.createdAt)}
                  <span className="block type-panel-caption text-panel-muted">
                    Día operativo {formatDay(payout.businessDate)}
                  </span>
                </Dato>
                <Dato label="Quién la registró">{payout.actorName ?? '—'}</Dato>
                <Dato label="Comprobante">
                  <ComprobanteCentro path={payout.receiptPath} />
                </Dato>
              </Card>
            </>
          }
        >
          <div className="flex flex-col gap-6">
            {payout.note && (
              <Callout tone="info" titulo="Nota del registro">
                {payout.note}
              </Callout>
            )}

            {payout.saldoUsd > 0.005 && (
              <Callout tone="success" titulo={`Quedó ${formatUsd(payout.saldoUsd)} de saldo a favor`}>
                Se transfirió de más: el excedente queda asignado y se descuenta automáticamente en las próximas
                liquidaciones del centro.
              </Callout>
            )}

            {/* Resumen por especialista */}
            <Seccion
              titulo="Resumen por especialista"
              info="Distribución de esta transferencia consolidada entre los especialistas incluidos. Cada fila abre el asiento hijo de ese especialista."
            >
              {payout.byDoctor.length === 0 ? (
                <p className="type-panel-body text-on-surface-variant">
                  No hay especialistas detallados en esta transferencia.
                </p>
              ) : (
                <DataTable
                  rows={payout.byDoctor}
                  rowKey={(d) => d.payoutId}
                  columns={COLUMNAS_POR_ESPECIALISTA}
                  noun={['especialista', 'especialistas']}
                  summary={`${formatUsd(payout.amountUsd)} entre ${payout.byDoctor.length} ${
                    payout.byDoctor.length === 1 ? 'especialista' : 'especialistas'
                  }`}
                  exportar={{ archivo: `transferencia-centro-especialistas-${payout.id}` }}
                  onRowClick={(d) =>
                    void navigate({ to: '/admin/pagos-clinicas/pago/$id', params: { id: d.payoutId }, search: {} })
                  }
                />
              )}
            </Seccion>

            {/* Liquidaciones saldadas */}
            <Seccion
              titulo="Liquidaciones saldadas"
              info="Cada liquidación cubierta por esta transferencia consolidada, con el especialista, la orden, la moneda y el importe aplicado."
            >
              {payout.items.length === 0 ? (
                <p className="type-panel-body text-on-surface-variant">
                  Esta transferencia no tiene liquidaciones asociadas.
                </p>
              ) : (
                <DataTable
                  rows={payout.items}
                  rowKey={(i) => `${i.payoutId}:${i.settlementId}`}
                  columns={COLUMNAS_LIQUIDACIONES}
                  noun={['liquidación', 'liquidaciones']}
                  summary={`${formatUsd(payout.items.reduce((s, i) => s + i.appliedUsd, 0))} aplicados`}
                  exportar={{ archivo: `transferencia-centro-${payout.id}` }}
                  onRowClick={(item) => {
                    if (item.chargeId) {
                      void navigate({ to: '/admin/financiamientos/$id', params: { id: item.chargeId } })
                    }
                  }}
                />
              )}
            </Seccion>
          </div>
        </MarcoDeFicha>
      )}
    </>
  )
}

function Dato({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <DataLabel>{label}</DataLabel>
      <div className="mt-shell-gap-stack type-panel-body text-on-surface">{children}</div>
    </div>
  )
}

function esImagen(path: string): boolean {
  return /\.(png|jpe?g|webp|gif)$/i.test(path)
}

function ComprobanteCentro({ path }: { path: string | null }) {
  const [abriendo, setAbriendo] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const previewUrl = useQuery({
    queryKey: ['payout-receipt-preview', path],
    queryFn: () => payoutReceiptUrl(path!),
    enabled: Boolean(path && esImagen(path)),
    staleTime: 5 * 60_000,
  })

  if (!path) return <span className="text-on-surface-variant">Sin comprobante</span>

  return (
    <div className="flex flex-col gap-2">
      {previewUrl.data && (
        <a
          href={previewUrl.data}
          target="_blank"
          rel="noopener noreferrer"
          className="block overflow-hidden rounded-panel-control border border-panel-hairline"
        >
          <img
            src={previewUrl.data}
            alt="Comprobante de transferencia consolidada"
            className="max-h-48 w-full object-contain bg-panel-raised"
          />
        </a>
      )}
      <div>
        <Button
          variant="tonal"
          size="sm"
          disabled={abriendo}
          onClick={async () => {
            setAbriendo(true)
            setError(null)
            try {
              const url = await payoutReceiptUrl(path)
              window.open(url, '_blank', 'noopener,noreferrer')
            } catch (e) {
              setError(describeError(e) ?? 'No se pudo abrir el comprobante')
            } finally {
              setAbriendo(false)
            }
          }}
        >
          <FileText size={16} aria-hidden />
          {abriendo ? 'Abriendo…' : 'Abrir comprobante'}
        </Button>
      </div>
      {error && <span className="block type-panel-caption text-error">{error}</span>}
    </div>
  )
}

function tieneDolares(items: LineaTransferenciaCentro[]): boolean {
  return items.length === 0 || items.some((i) => i.currency === 'USD')
}

const COLUMNAS_POR_ESPECIALISTA: Array<Column<ResumenEspecialistaTransferencia>> = [
  {
    key: 'especialista',
    header: 'Especialista',
    identity: true,
    sort: (d) => d.doctorName,
    csv: (d) => d.doctorName,
    cell: (d) => (
      <span className="block">
        <Link to="/admin/clinicas/$id" params={{ id: d.merchantId }} className={ENLACE_EN_CELDA}>
          {d.doctorName}
        </Link>
        {d.specialty && <span className="block type-panel-caption text-on-surface-variant">{d.specialty}</span>}
      </span>
    ),
  },
  {
    key: 'lineas',
    header: 'Liquidaciones',
    type: 'number',
    sort: (d) => d.lineas,
    csv: (d) => d.lineas,
    cell: (d) => <span className="text-on-surface-variant">{d.lineas}</span>,
  },
  {
    key: 'consultas',
    header: 'Consultas',
    type: 'number',
    sort: (d) => d.consultasUsd,
    csv: (d) => csvDinero(d.consultasUsd),
    cell: (d) => formatUsd(d.consultasUsd),
  },
  {
    key: 'comisiones',
    header: 'Comisiones',
    type: 'number',
    sort: (d) => d.comisionesUsd,
    csv: (d) => csvDinero(d.comisionesUsd),
    cell: (d) =>
      d.comisionesUsd > 0.005 ? formatUsd(d.comisionesUsd) : <span className="text-on-surface-variant">—</span>,
  },
  {
    key: 'total',
    header: 'Transferido',
    type: 'number',
    sort: (d) => d.amountUsd,
    sortDir: 'desc',
    csv: (d) => csvDinero(d.amountUsd),
    cell: (d) => (
      <span className="block text-right">
        <span className="font-semibold">{formatUsd(d.amountUsd)}</span>
        {d.amountVes !== null && (
          <span className="block type-panel-caption text-on-surface-variant">{formatVes(d.amountVes)}</span>
        )}
        {d.amountEur !== null && d.amountEur > 0 && (
          <span className="block type-panel-caption text-on-surface-variant">
            con {formatMoneda(d.amountEur, 'EUR')}
          </span>
        )}
        {d.saldoUsd > 0.005 && (
          <span className="block type-panel-caption text-success">{formatUsd(d.saldoUsd)} saldo a favor</span>
        )}
      </span>
    ),
  },
]

const COLUMNAS_LIQUIDACIONES: Array<Column<LineaTransferenciaCentro>> = [
  {
    key: 'especialista',
    header: 'Especialista',
    identity: true,
    sort: (i) => i.doctorName,
    csv: (i) => i.doctorName,
    cell: (i) => <span className="font-medium text-on-surface">{i.doctorName}</span>,
  },
  {
    key: 'orden',
    header: 'Orden',
    sort: (i) => i.orderNumber,
    csv: (i) => i.orderNumber,
    cell: (i) => (
      <span className="block font-medium">
        {i.orderNumber != null ? `#${i.orderNumber}` : '—'}
        {i.chargeDate && (
          <span className="block type-panel-caption font-normal text-on-surface-variant">
            {formatDay(i.chargeDate)}
          </span>
        )}
      </span>
    ),
  },
  {
    key: 'origen',
    header: 'Origen',
    sort: (i) => i.reason,
    csv: (i) => `${MOTIVO_DE_LIQUIDACION[i.reason]}${i.delSaldo ? ' (del saldo a favor)' : ''}`,
    cell: (i) => (
      <span className="text-on-surface-variant">
        {MOTIVO_DE_LIQUIDACION[i.reason]}
        {i.staffName && <span className="block type-panel-caption">{i.staffName}</span>}
        {i.delSaldo && (
          <span className="mt-0.5 block">
            <Badge tone="success">Del saldo a favor</Badge>
          </span>
        )}
      </span>
    ),
  },
  {
    key: 'devengo',
    header: 'Se devengó',
    sort: (i) => i.dueDate,
    csv: (i) => i.dueDate,
    cell: (i) => <span className="whitespace-nowrap">{formatDay(i.dueDate)}</span>,
  },
  {
    key: 'cierre',
    header: 'Día de pago',
    sort: (i) => i.runDate,
    csv: (i) => i.runDate,
    cell: (i) => <span className="whitespace-nowrap text-on-surface-variant">{formatDay(i.runDate)}</span>,
  },
  {
    key: 'aplicado',
    header: 'Aplicado',
    type: 'number',
    sort: (i) => i.appliedUsd,
    csv: (i) => csvDinero(i.appliedUsd),
    cell: (i) => (
      <span className="font-semibold">
        {formatUsd(i.appliedUsd)}
        {i.currency === 'EUR' && (
          <span className="block type-panel-caption font-normal text-on-surface-variant">
            {formatMoneda(i.appliedCur, 'EUR')} en euros
          </span>
        )}
      </span>
    ),
  },
  {
    key: 'liquidacion',
    header: 'La liquidación',
    type: 'number',
    sort: (i) => i.settlementUsd,
    csv: (i) => csvDinero(i.settlementUsd),
    cell: (i) => (
      <span className="text-on-surface-variant">
        {formatUsd(i.settlementUsd)}
        {i.pendingUsd > 0.005 && (
          <span className="block type-panel-caption text-warning">quedan {formatUsd(i.pendingUsd)}</span>
        )}
      </span>
    ),
  },
]
