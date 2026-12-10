import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Landmark, Lock } from 'lucide-react'

import {
  Badge,
  Card,
  DataLabel,
  EmptyState,
  ErrorBox,
  NoSePudoLeer,
  SectionTitle,
  SkeletonList,
  SkeletonTable,
  Stat,
  StatGrid,
  Table,
  Td,
  Tr,
  estadoDeConsulta,
  formatDay,
  formatMoneda,
  formatUsd,
  formatVes,
  sumarDias,
} from '@/components/ui'
import {
  fetchCenterPayoutHistory,
  fetchCenterSettlementOutlook,
} from '@/features/centro/api'
import type { CenterPayout } from '@/features/centro/api'
import { canSeeCenter, useCenter } from '@/features/centro/session'
import type { CenterContext } from '@/features/centro/session'
import { EQUIVALENTE_EN_DOLARES } from '@/features/merchant/financiamientos'
import { CONCEPTO, MEDIO_DE_PAGO, conceptoDe } from '@/features/merchant/pagos'
import { diaDeLaSemana } from '@/features/merchant/registro'
import { describeError } from '@/lib/supabase'

export const Route = createFileRoute('/centro/pagos')({
  staticData: { title: 'Lo que recibo', width: 'wide' },
  component: CentroPagosRoute,
})

function CentroPagosRoute() {
  const center = useCenter()
  if (!center) return null

  if (!canSeeCenter(center, 'pagos')) {
    return (
      <EmptyState
        icon={<Lock size={48} />}
        title="Esto lo ve el administrador"
        description="Lo que Helios le transfiere al centro médico es información de la administración. Tus comisiones están en Comisiones."
        action={
          <Link to="/centro/comisiones" className="type-panel-control underline underline-offset-2">
            Ir a Comisiones
          </Link>
        }
      />
    )
  }

  return <PagosDelCentro center={center} />
}

function PagosDelCentro({ center }: { center: CenterContext }) {
  const prevision = useQuery({
    queryKey: ['center-settlement-outlook', center.medicalCenterId],
    queryFn: () => fetchCenterSettlementOutlook(center.medicalCenterId),
  })

  const historial = useQuery({
    queryKey: ['center-payout-history', center.medicalCenterId],
    queryFn: () => fetchCenterPayoutHistory(center.medicalCenterId),
  })

  const p = prevision.data
  const esHoy = p !== undefined && p.nextRunDate === p.todayDate
  const esManana = p !== undefined && p.nextRunDate === sumarDias(p.todayDate, 1)

  const transferencias = historial.data?.payouts ?? []
  const pendientes = historial.data?.pendingSettlements ?? []

  return (
    <>
      <StatGrid>
        <Stat
          label={esHoy ? 'Te llega hoy' : esManana ? 'Te llega mañana' : 'Próximo pago'}
          value={formatUsd(p?.nextRunUsd ?? 0)}
          hint={
            p
              ? `${CONCEPTO.consultas} ${formatUsd(p.nextRunConsultasUsd)} · comisiones ${formatUsd(p.nextRunComisionesUsd)} · ${diaDeLaSemana(p.nextRunDate)} ${formatDay(p.nextRunDate)}`
              : undefined
          }
          estado={estadoDeConsulta(prevision)}
          onReintentar={() => void prevision.refetch()}
        />
        <Stat
          label="Total por cobrar"
          value={formatUsd(p?.totalPendingUsd ?? 0)}
          info={EQUIVALENTE_EN_DOLARES}
          hint={
            p && p.upcomingUsd > 0
              ? `${formatUsd(p.upcomingUsd)} en mitades que aún no toca pagarte`
              : 'Todo a la espera del próximo pago'
          }
          estado={estadoDeConsulta(prevision)}
          onReintentar={() => void prevision.refetch()}
        />
        <Stat
          label="Recibido hasta hoy"
          value={formatUsd(p?.paidTotalUsd ?? 0)}
          hint={
            p?.lastPayoutOn && p.lastPayoutUsd !== null
              ? `Última transferencia: ${formatUsd(p.lastPayoutUsd)} el ${formatDay(p.lastPayoutOn)}`
              : 'Sin transferencias registradas aún'
          }
          estado={estadoDeConsulta(prevision)}
          onReintentar={() => void prevision.refetch()}
        />
      </StatGrid>

      <Card className="mt-4 flex flex-col gap-3">
        <DataLabel>Devengado y sin transferir todavía</DataLabel>
        {prevision.isPending && <SkeletonList rows={2} />}
        {prevision.isError && (
          <NoSePudoLeer onReintentar={() => void prevision.refetch()} />
        )}
        {p && (
          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-panel-card bg-panel-raised px-4 py-3">
              <dt className="type-panel-caption text-panel-muted">{CONCEPTO.consultas}</dt>
              <dd className="type-panel-section tabular-nums text-on-surface">
                {formatUsd(p.accruedConsultasUsd)}
              </dd>
            </div>
            <div className="rounded-panel-card bg-panel-raised px-4 py-3">
              <dt className="type-panel-caption text-panel-muted">
                {CONCEPTO.comisiones} ·{' '}
                <Link
                  to="/centro/comisiones"
                  className="underline underline-offset-2 hover:text-on-surface"
                >
                  ver por persona
                </Link>
              </dt>
              <dd className="type-panel-section tabular-nums text-on-surface">
                {formatUsd(p.accruedComisionesUsd)}
              </dd>
            </div>
          </dl>
        )}
      </Card>

      <p className="mt-6 max-w-3xl type-panel-body leading-6 text-on-surface-variant">
        Helios le transfiere al centro médico <strong>todos los días</strong> en un solo pago
        consolidado por todos sus especialistas. Cada orden llega en dos mitades: la primera{' '}
        <strong>a los 8 días</strong> de la consulta y la segunda <strong>a los 15 días</strong>,{' '}
        <strong>haya pagado o no el paciente</strong>. Con la primera mitad van las comisiones de
        quien registró cada orden.
      </p>

      {/* ── Por especialista ──────────────────────────────────────────── */}
      {p && p.porMedico.length > 0 && (
        <section className="mt-8">
          <SectionTitle className="mb-3">Por especialista</SectionTitle>
          <Table
            apilada
            headers={[
              'Especialista',
              'Especialidad',
              'Devengado',
              'Próximas mitades',
              'Total por cobrar',
              'Pendientes',
            ]}
          >
            {p.porMedico.map((m) => (
              <Tr key={m.merchantId}>
                <Td className="font-semibold text-on-surface">{m.doctorName}</Td>
                <Td className="text-on-surface-variant">{m.specialty ?? '—'}</Td>
                <Td className="tabular-nums">{formatUsd(m.accruedUsd)}</Td>
                <Td className="tabular-nums text-on-surface-variant">
                  {formatUsd(m.upcomingUsd)}
                </Td>
                <Td className="font-semibold tabular-nums">{formatUsd(m.totalPendingUsd)}</Td>
                <Td className="tabular-nums text-on-surface-variant">{m.pendingCount}</Td>
              </Tr>
            ))}
          </Table>
        </section>
      )}

      {/* ── Liquidaciones pendientes ─────────────────────────────────── */}
      {pendientes.length > 0 && (
        <section className="mt-8">
          <SectionTitle className="mb-3">
            Liquidaciones devengadas pendientes ({pendientes.length})
          </SectionTitle>
          <Table
            apilada
            headers={[
              'Especialista',
              '# Orden',
              'Concepto',
              'Día de pago',
              'Monto pendiente',
              'Estado',
            ]}
          >
            {pendientes.map((s) => (
              <Tr key={s.id}>
                <Td className="font-semibold text-on-surface">{s.doctorName}</Td>
                <Td className="tabular-nums">
                  {s.orderNumber !== null ? `#${s.orderNumber}` : '—'}
                </Td>
                <Td className="text-on-surface-variant">
                  {CONCEPTO[conceptoDe(s.reason)]}
                </Td>
                <Td className="whitespace-nowrap">
                  {formatDay(s.runDate ?? s.dueDate)}
                </Td>
                <Td className="font-semibold tabular-nums">
                  {formatUsd(s.pendingUsd)}
                  {s.currency === 'EUR' && (
                    <span className="block type-panel-caption font-normal text-panel-muted">
                      {formatMoneda(Math.max(0, s.amountCur - s.paidCur), 'EUR')}
                    </span>
                  )}
                </Td>
                <Td>
                  <Badge tone="warning" icono>
                    {s.status === 'partial' ? 'Transferida en parte' : 'Por transferir'}
                  </Badge>
                </Td>
              </Tr>
            ))}
          </Table>
        </section>
      )}

      {/* ── Historial de transferencias ───────────────────────────────── */}
      <section className="mt-8">
        <SectionTitle>Historial de transferencias</SectionTitle>

        {historial.isLoading && (
          <div className="mt-3">
            <SkeletonTable rows={4} columns={7} />
          </div>
        )}

        {historial.isError && (
          <div className="mt-3">
            <ErrorBox
              title="No pudimos cargar las transferencias"
              detail={describeError(historial.error)}
            />
          </div>
        )}

        {historial.data && transferencias.length === 0 && (
          <div className="mt-3">
            <EmptyState
              icon={<Landmark size={48} />}
              title="Todavía no te hemos transferido nada"
              description="Cuando Helios realice una transferencia al centro médico, la verás aquí con su referencia y el desglose por especialista."
            />
          </div>
        )}

        {transferencias.length > 0 && (
          <>
            <Table
              apilada
              className="mt-3"
              headers={[
                'Fecha',
                'Especialistas',
                'Método',
                'Referencia',
                CONCEPTO.consultas,
                CONCEPTO.comisiones,
                'Total',
              ]}
            >
              {transferencias.map((t) => (
                <FilaDeTransferenciaCentro key={t.id} t={t} />
              ))}
            </Table>
            <p className="mt-3 type-panel-caption text-panel-muted">
              Pulsa una transferencia para ver el desglose orden por orden y por especialista.
            </p>
          </>
        )}
      </section>
    </>
  )
}

function FilaDeTransferenciaCentro({ t }: { t: CenterPayout }) {
  const [abierta, setAbierta] = useState(false)

  return (
    <>
      <Tr onClick={() => setAbierta((prev) => !prev)}>
        <Td className="whitespace-nowrap">
          <ChevronRight
            size={14}
            aria-hidden
            className={`mr-1 inline align-[-2px] text-panel-muted transition-transform ${abierta ? 'rotate-90' : ''}`}
          />
          {formatDay(t.paidOn ?? t.businessDate)}
        </Td>
        <Td>
          <Badge tone={t.kind === 'center' ? 'brand' : 'neutral'}>
            {t.kind === 'center'
              ? `${t.doctorsCount} ${t.doctorsCount === 1 ? 'especialista' : 'especialistas'}`
              : 'Individual'}
          </Badge>
        </Td>
        <Td className="font-semibold">{MEDIO_DE_PAGO[t.method] ?? t.method}</Td>
        <Td className="text-on-surface-variant">{t.reference ?? '—'}</Td>
        <Td className="tabular-nums">{formatUsd(t.consultasUsd)}</Td>
        <Td className="tabular-nums">{formatUsd(t.comisionesUsd)}</Td>
        <Td className="font-semibold tabular-nums">
          {formatUsd(t.amountUsd)}
          {t.amountEur !== null && t.amountEur > 0 && (
            <span className="block type-panel-caption font-normal text-panel-muted">
              Incluye {formatMoneda(t.amountEur, 'EUR')}
            </span>
          )}
          {t.amountVes !== null && t.amountVes > 0 && (
            <span className="block type-panel-caption font-normal text-panel-muted">
              {formatVes(t.amountVes)}
            </span>
          )}
        </Td>
      </Tr>

      {abierta && (
        <tr>
          <Td
            colSpan={7}
            className="border-b border-panel-hairline bg-panel-raised/50 px-6 pt-3 pb-4"
          >
            {t.items.length === 0 ? (
              <p className="py-1 type-panel-body text-on-surface-variant">
                Esta transferencia no tiene liquidaciones detalladas asociadas.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {t.items.map((it) => (
                  <div
                    key={`${it.settlementId}-${it.merchantId}`}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-panel-hairline/60 py-1.5 type-panel-body last:border-0"
                  >
                    <span className="text-on-surface-variant">
                      <strong className="font-semibold text-on-surface">{it.doctorName}</strong>
                      {it.orderNumber !== null && ` · Orden #${it.orderNumber}`}
                      {' · '}
                      {CONCEPTO[conceptoDe(it.reason)]}
                      {it.dueDate && ` · vence ${formatDay(it.dueDate)}`}
                    </span>
                    <span className="tabular-nums text-on-surface">
                      {formatUsd(it.appliedUsd)}
                      {it.currency === 'EUR' && (
                        <span className="ml-1.5 type-panel-caption text-panel-muted">
                          ({formatMoneda(it.appliedCur, 'EUR')})
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {t.saldoUsd > 0 && (
              <p className="mt-2 type-panel-caption text-panel-muted">
                Saldo a favor aplicado: {formatUsd(t.saldoUsd)}
              </p>
            )}
            {t.note && (
              <p className="mt-2 type-panel-caption text-panel-muted">Nota: {t.note}</p>
            )}
          </Td>
        </tr>
      )}
    </>
  )
}
