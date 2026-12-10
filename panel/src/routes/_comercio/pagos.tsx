import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Building2, ChevronRight, Landmark, Lock } from 'lucide-react'

import {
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
  estadoDeConsultas,
  formatDateTime,
  formatDay,
  formatUsd,
} from '@/components/ui'
import { canSee } from '@/features/auth/permissions'
import { useStaff } from '@/features/auth/session'
import type { StaffContext } from '@/features/auth/session'
import { sumarDias } from '@/components/kit/rango'
import { EQUIVALENTE_EN_DOLARES } from '@/features/merchant/financiamientos'
import { CONCEPTO, MEDIO_DE_PAGO, agruparLineas, repartir } from '@/features/merchant/pagos'
import type { Reparto, Transferencia } from '@/features/merchant/pagos'
import { diaDeLaSemana } from '@/features/merchant/registro'
import {
  fetchLineasDeTransferencia,
  fetchPorTransferir,
  fetchPrevision,
  fetchTransferencias,
} from '@/features/merchant/settlements'
import { describeError } from '@/lib/supabase'

export const Route = createFileRoute('/_comercio/pagos')({
  // `wide`: la tabla de transferencias lleva la referencia bancaria, que no
  // se puede recortar sin dejar de servir para cotejarla contra el banco.
  staticData: { title: 'Lo que recibo', width: 'wide' },
  component: PagosRoute,
})

function PagosRoute() {
  const staff = useStaff()
  if (!staff) return null

  // Sin este corte, una secretaria vería CERO y no un error: la RLS de
  // `settlements` le devuelve lista vacía. Es el fallo que parece respuesta.
  if (!canSee(staff, 'pagos')) {
    return (
      <EmptyState
        icon={<Lock size={48} />}
        title="Esto lo ve el administrador"
        description="Lo que Helios le transfiere a la clínica es información del administrador. Tus comisiones están en Comisiones."
        action={
          <Link to="/comisiones" className="type-panel-control underline underline-offset-2">
            Ir a Comisiones
          </Link>
        }
      />
    )
  }

  return <Pagos staff={staff} />
}

/**
 * PAGOS: lo que Helios le paga a la clínica (el `/liquidaciones` de Ronda).
 *
 * Helios paga todos los días (no hay cierre semanal) y cada día transfiere,
 * en UNA transferencia, dos cosas distintas que aquí se enseñan siempre
 * partidas:
 *
 *   · Consultas: la mitad de cada pago en cuotas a los 8 días de la consulta
 *     y la otra a los 15, haya pagado o no el paciente. No depende del
 *     vencimiento de sus cuotas, que puede caer después.
 *   · Comisiones del personal: la de quien registró cada pago en cuotas, junto
 *     con la primera mitad (día 8). La clínica se las entrega.
 *
 * Si el especialista pertenece a un centro médico, Helios consolida los pagos
 * y los avisos de transferencia directamente con el centro médico; el médico
 * conserva aquí el resumen informativo de sus propias consultas.
 */
function Pagos({ staff }: { staff: StaffContext }) {
  const prevision = useQuery({
    queryKey: ['settlement-outlook', staff.merchantId],
    queryFn: fetchPrevision,
  })

  const porTransferir = useQuery({
    queryKey: ['settlements-pending', staff.merchantId],
    queryFn: () => fetchPorTransferir(staff.merchantId),
  })

  const transferencias = useQuery({
    queryKey: ['payouts', staff.merchantId],
    queryFn: () => fetchTransferencias(staff.merchantId),
  })

  const esDeCentro = Boolean(staff.medicalCenterId)
  const nombreCentro = staff.medicalCenterName ?? 'tu centro médico'
  const p = prevision.data
  const esHoy = p !== undefined && p.nextRunDate === p.todayDate
  const esManana = p !== undefined && p.nextRunDate === sumarDias(p.todayDate, 1)
  const recibido = (transferencias.data ?? []).reduce((s, t) => s + t.amountUsd, 0)
  const devengado: Reparto | null = porTransferir.data ? repartir(porTransferir.data) : null

  return (
    <>
      {esDeCentro && (
        <Card className="mb-6 flex items-start gap-4 border-primary/25 bg-primary/5">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
            <Building2 size={20} aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="type-panel-section text-on-surface">
              Los pagos de tus consultas los gestiona y recibe {nombreCentro}
            </h2>
            <p className="mt-1 type-panel-body text-on-surface-variant">
              Helios realiza transferencias consolidadas y envía los avisos de pago directamente a{' '}
              <strong className="text-on-surface">{nombreCentro}</strong>. Debajo puedes consultar de forma informativa
              el resumen de lo generado por tus pagos en cuotas.
            </p>
          </div>
        </Card>
      )}

      <StatGrid>
        <Stat
          label={
            esDeCentro
              ? esHoy
                ? 'Sale hoy al centro'
                : esManana
                  ? 'Sale mañana al centro'
                  : 'Próximo pago al centro'
              : esHoy
                ? 'Te llega hoy'
                : esManana
                  ? 'Te llega mañana'
                  : 'Próximo pago'
          }
          value={formatUsd(p?.nextRunUsd ?? 0)}
          hint={
            p
              ? p.nextRun
                ? `${CONCEPTO.consultas} ${formatUsd(p.nextRun.consultasUsd)} · comisiones ${formatUsd(p.nextRun.comisionesUsd)}`
                : `El ${diaDeLaSemana(p.nextRunDate)} ${formatDay(p.nextRunDate)}`
              : undefined
          }
          estado={estadoDeConsulta(prevision)}
          onReintentar={() => void prevision.refetch()}
        />
        <Stat
          label={esDeCentro ? 'Total pendiente por tus consultas' : 'Total por cobrar'}
          value={formatUsd(p?.totalPendingUsd ?? 0)}
          info={EQUIVALENTE_EN_DOLARES}
          hint={
            p && p.upcomingUsd > 0
              ? esDeCentro
                ? `${formatUsd(p.upcomingUsd)} en mitades que aún no toca liquidar al centro`
                : `${formatUsd(p.upcomingUsd)} en mitades que aún no toca pagarte`
              : 'Todo a la espera del próximo pago'
          }
          estado={estadoDeConsulta(prevision)}
          onReintentar={() => void prevision.refetch()}
        />
        <Stat
          label={esDeCentro ? 'Liquidado al centro hasta hoy' : 'Recibido hasta hoy'}
          value={formatUsd(recibido)}
          hint={
            transferencias.data
              ? esDeCentro
                ? `${transferencias.data.length} ${transferencias.data.length === 1 ? 'liquidación enviada' : 'liquidaciones enviadas'}`
                : `${transferencias.data.length} ${transferencias.data.length === 1 ? 'transferencia' : 'transferencias'}`
              : undefined
          }
          estado={estadoDeConsultas([transferencias])}
          onReintentar={() => void transferencias.refetch()}
        />
      </StatGrid>

      {/* Lo devengado y sin transferir, partido. Son filas reales de
          `settlements`: se suman, no se estima nada. */}
      <Card className="mt-4 flex flex-col gap-3">
        <DataLabel>
          {esDeCentro ? 'Devengado por tus consultas (pendiente de liquidar al centro)' : 'Devengado y sin transferir todavía'}
        </DataLabel>
        {porTransferir.isPending && <SkeletonList rows={2} />}
        {porTransferir.isError && <NoSePudoLeer onReintentar={() => void porTransferir.refetch()} />}
        {devengado && (
          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-panel-card bg-panel-raised px-4 py-3">
              <dt className="type-panel-caption text-panel-muted">{CONCEPTO.consultas}</dt>
              <dd className="type-panel-section tabular-nums text-on-surface">
                {formatUsd(devengado.consultasUsd)}
              </dd>
            </div>
            <div className="rounded-panel-card bg-panel-raised px-4 py-3">
              <dt className="type-panel-caption text-panel-muted">
                {CONCEPTO.comisiones} ·{' '}
                <Link to="/comisiones" className="underline underline-offset-2 hover:text-on-surface">
                  ver por persona
                </Link>
              </dt>
              <dd className="type-panel-section tabular-nums text-on-surface">
                {formatUsd(devengado.comisionesUsd)}
              </dd>
            </div>
          </dl>
        )}
      </Card>

      {esDeCentro ? (
        <p className="mt-6 max-w-3xl type-panel-body leading-6 text-on-surface-variant">
          Helios le paga a <strong>{nombreCentro}</strong> <strong>todos los días</strong> de forma consolidada.
          Cada pago en cuotas se liquida en dos mitades: la primera <strong>a los 8 días</strong> de la consulta y la
          segunda <strong>a los 15 días</strong>, <strong>haya pagado o no tu paciente</strong>. Las cifras de esta
          pantalla van en dólares como referencia de tus consultas: los montos en euros se suman convertidos a dólares.
        </p>
      ) : (
        <p className="mt-6 max-w-3xl type-panel-body leading-6 text-on-surface-variant">
          Helios te paga <strong>todos los días</strong>. Cada pago en cuotas te llega en dos mitades: la primera{' '}
          <strong>a los 8 días</strong> de la consulta y la segunda <strong>a los 15 días</strong>,{' '}
          <strong>haya pagado o no tu paciente</strong>: cobrarle es cosa de Helios. Con la primera mitad van las{' '}
          <strong>comisiones de tu personal</strong>, para que se las entregues. Las cifras de esta pantalla van en
          dólares: las consultas que cobraste en euros se suman pasadas a dólares.
        </p>
      )}

      {/* ── Historial ─────────────────────────────────────────────────── */}
      <div className="mt-8">
        <SectionTitle>
          {esDeCentro ? `Consultas liquidadas a ${nombreCentro}` : 'Transferencias recibidas'}
        </SectionTitle>

        {transferencias.isLoading && (
          <div className="mt-3">
            <SkeletonTable rows={4} columns={esDeCentro ? 4 : 6} />
          </div>
        )}

        {transferencias.isError && (
          <div className="mt-3">
            <ErrorBox
              title="No pudimos cargar el historial de pagos"
              detail={describeError(transferencias.error)}
            />
          </div>
        )}

        {transferencias.data?.length === 0 && (
          <div className="mt-3">
            <EmptyState
              icon={<Landmark size={48} />}
              title={esDeCentro ? 'Todavía no hay consultas liquidadas' : 'Todavía no te hemos transferido nada'}
              description={
                esDeCentro
                  ? `Cuando Helios liquide tus consultas a ${nombreCentro}, aquí verás el resumen informativo por fecha.`
                  : 'Cuando Helios te pague, aquí verás cada transferencia con su referencia, partida en consultas y comisiones del personal.'
              }
            />
          </div>
        )}

        {transferencias.data && transferencias.data.length > 0 && (
          <>
            <Table
              apilada
              headers={
                esDeCentro
                  ? ['Fecha', CONCEPTO.consultas, CONCEPTO.comisiones, 'Total de tus consultas']
                  : ['Fecha', 'Método', 'Referencia', CONCEPTO.consultas, CONCEPTO.comisiones, 'Monto']
              }
              className="mt-3"
            >
              {transferencias.data.map((t) => (
                <FilaDeTransferencia key={t.id} t={t} esDeCentro={esDeCentro} />
              ))}
            </Table>
            <p className="mt-3 type-panel-caption text-panel-muted">
              {esDeCentro
                ? 'Pulsa una fila para ver qué consultas incluyó esa liquidación.'
                : 'Pulsa una transferencia para ver qué cubrió.'}
            </p>
          </>
        )}
      </div>
    </>
  )
}

/** Una transferencia (o liquidación consolidada), y al pulsarla lo que cubrió. */
function FilaDeTransferencia({ t, esDeCentro }: { t: Transferencia; esDeCentro: boolean }) {
  const [abierta, setAbierta] = useState(false)

  const lineas = useQuery({
    queryKey: ['payout-detail', t.id],
    queryFn: () => fetchLineasDeTransferencia(t.id),
    enabled: abierta,
  })

  return (
    <>
      <Tr onClick={() => setAbierta(!abierta)}>
        <Td className="whitespace-nowrap">
          <ChevronRight
            size={14}
            aria-hidden
            className={`mr-1 inline align-[-2px] text-panel-muted transition-transform ${abierta ? 'rotate-90' : ''}`}
          />
          {formatDateTime(t.createdAt)}
        </Td>
        {!esDeCentro && <Td className="font-semibold">{MEDIO_DE_PAGO[t.method] ?? t.method}</Td>}
        {!esDeCentro && <Td className="text-on-surface-variant">{t.reference ?? '—'}</Td>}
        <Td className="tabular-nums">
          {t.reparto ? formatUsd(t.reparto.consultasUsd) : <span className="text-on-surface-variant">—</span>}
        </Td>
        <Td className="tabular-nums">
          {t.reparto ? formatUsd(t.reparto.comisionesUsd) : <span className="text-on-surface-variant">—</span>}
        </Td>
        <Td className="font-semibold tabular-nums">{formatUsd(t.amountUsd)}</Td>
      </Tr>

      {abierta && (
        <tr>
          <Td
            colSpan={esDeCentro ? 4 : 6}
            className="border-b border-panel-hairline bg-panel-raised/50 px-6 pt-2 pb-4"
          >
            {lineas.isLoading && <SkeletonList rows={3} />}
            {lineas.isError && (
              <ErrorBox title="No pudimos abrir este detalle" detail={describeError(lineas.error)} />
            )}
            {lineas.data?.length === 0 && (
              <p className="py-2 type-panel-body text-on-surface-variant">
                No hay líneas asociadas a este registro.
              </p>
            )}
            {lineas.data &&
              agruparLineas(lineas.data).map((g) => (
                <div
                  key={`${g.concepto}-${g.businessDate ?? ''}`}
                  className="flex items-center justify-between gap-4 py-1.5 type-panel-body"
                >
                  <span className="text-on-surface-variant">
                    {g.concepto === 'consultas' ? (
                      <>
                        {CONCEPTO.consultas} · pagos en cuotas del {formatDay(g.businessDate)} · {g.count}{' '}
                        {g.count === 1 ? 'mitad' : 'mitades'}
                      </>
                    ) : (
                      <>
                        {CONCEPTO.comisiones} · {g.count} {g.count === 1 ? 'orden' : 'órdenes'} ·{' '}
                        <Link to="/comisiones" className="underline underline-offset-2 hover:text-on-surface">
                          ver por persona
                        </Link>
                      </>
                    )}
                  </span>
                  <span className="tabular-nums">{formatUsd(g.amountUsd)}</span>
                </div>
              ))}
            {!esDeCentro && t.note && <p className="mt-2 type-panel-caption text-panel-muted">Nota: {t.note}</p>}
          </Td>
        </tr>
      )}
    </>
  )
}
