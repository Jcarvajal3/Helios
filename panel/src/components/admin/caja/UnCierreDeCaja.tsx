import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Landmark } from 'lucide-react'

import { DataTable, ENLACE_EN_CELDA } from '@/components/DataTable'
import type { Column } from '@/components/DataTable'
import {
  Badge,
  EmptyState,
  ErrorBox,
  InfoDot,
  SectionTitle,
  SkeletonTable,
  formatDay,
  formatUsd,
} from '@/components/ui'
import { fetchRunPayables } from '@/features/admin/api'
import type { RunPayable, SettlementRun } from '@/features/admin/api'
import { csvDinero } from '@/lib/csv'
import { describeError } from '@/lib/supabase'

/** Por debajo de medio céntimo, un pago está saldado. */
const SALDADO = 0.005

/**
 * Cómo se llama un día de pago en el desplegable, sin tener que abrirlo.
 *
 * El «cierre» de la base (`run_date`) es, desde el 2026-10-06, el pago de un
 * día: cada liquidación pertenece a un solo día de pago.
 */
export function estadoDelCierre(run: SettlementRun): string {
  if (run.isNext) return 'hoy'
  if (!run.isPast) return 'por llegar'
  return run.pendienteUsd > SALDADO ? `quedan ${formatUsd(run.pendienteUsd)}` : 'saldado'
}

/**
 * Un día de pago a las clínicas, local a local.
 *
 * Aquí no hay proyección: un pago es lo que fue. Las tres cifras son las de
 * ese día (se generó, se transfirió, quedó a deber) y cada fila abre el local
 * con ESE día de pago, incluidas sus líneas ya pagadas.
 */
export function UnCierreDeCaja({ run }: { run: SettlementRun }) {
  const navigate = useNavigate()

  const rows = useQuery({
    queryKey: ['run-payables', run.runDate],
    queryFn: () => fetchRunPayables(run.runDate),
  })

  const saldado = run.pendienteUsd <= SALDADO
  // Con el pago diario, lo de un día suele compartir vencimiento: un solo día.
  const unSoloDia = run.primerVencimiento === run.ultimoVencimiento

  return (
    <>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <SectionTitle>Pago del {formatDay(run.runDate)}</SectionTitle>
        <InfoDot
          title={`Pago del ${formatDay(run.runDate)}`}
          what="Lo que tocaba transferirles a las clínicas ese día: cada liquidación se paga en su día de pago (la consulta, a los 8 y a los 15 días de la orden; la comisión de la secretaria, junto con la primera mitad). Lo que quede sin transferir sigue contando como atrasado en «Lo que se debe hoy»."
        />
        {run.isNext ? (
          <Badge tone="neutral">Hoy</Badge>
        ) : !run.isPast ? (
          <Badge tone="neutral">Por llegar</Badge>
        ) : saldado ? (
          <Badge tone="success" icono>
            Saldado
          </Badge>
        ) : (
          <Badge tone="error" icono>
            Sin pagar
          </Badge>
        )}
      </div>

      <p className="mb-4 type-panel-caption text-on-surface-variant">
        {unSoloDia ? (
          <>Liquidaciones que vencieron el {formatDay(run.primerVencimiento)}.</>
        ) : (
          <>
            Liquidaciones con vencimiento del {formatDay(run.primerVencimiento)} al{' '}
            {formatDay(run.ultimoVencimiento)}.
          </>
        )}
      </p>

      {rows.isPending && <SkeletonTable rows={4} columns={4} />}

      {rows.isError && (
        <ErrorBox title="No se pudo cargar el pago" detail={describeError(rows.error)} />
      )}

      {rows.data?.length === 0 && (
        <EmptyState
          icon={<Landmark size={40} />}
          title="Ese día no hay nada que pagar"
          description="No hay ninguna liquidación que toque pagar ese día."
        />
      )}

      {rows.data && rows.data.length > 0 && (
        <DataTable
          rows={rows.data}
          rowKey={(m) =>
            m.entityType === 'center' ? `center:${m.medicalCenterId ?? ''}` : `merchant:${m.merchantId ?? ''}`
          }
          columns={COLUMNAS}
          noun={['clínica', 'clínicas']}
          summary={
            <>
              se generaron {formatUsd(run.generadoUsd)} · se transfirieron{' '}
              {formatUsd(run.transferidoUsd)} ·{' '}
              {formatUsd(run.pendienteUsd)} {run.isPast ? 'sin pagar' : 'por transferir'}
              {run.pendientePruebaUsd > 0 &&
                ` · ${formatUsd(run.pendientePruebaUsd)} en clínicas de prueba, aparte`}
            </>
          }
          exportar={{ archivo: `pago-a-clinicas-${run.runDate}` }}
          rowTone={(m) => (m.pendienteUsd > SALDADO && run.isPast && !m.isTest ? 'error' : undefined)}
          // El día de pago viaja con el enlace: quien entra desde el pago del
          // 14 quiere ver ese día, no todo lo que se le debe al local.
          onRowClick={(m) => {
            if (m.entityType === 'center' && m.medicalCenterId) {
              void navigate({
                to: '/admin/pagos-clinicas/centro/$id',
                params: { id: m.medicalCenterId },
                search: { cierre: run.runDate },
              })
              return
            }
            if (m.merchantId) {
              void navigate({
                to: '/admin/pagos-clinicas/$id',
                params: { id: m.merchantId },
                search: { cierre: run.runDate },
              })
            }
          }}
        />
      )}
    </>
  )
}

const COLUMNAS: Array<Column<RunPayable>> = [
  {
    key: 'local',
    header: 'Clínica / Centro',
    identity: true,
    sort: (m) => m.merchantName,
    csv: (m) => m.merchantName,
    cell: (m) => {
      const esCentro = m.entityType === 'center' && m.medicalCenterId !== null
      return (
        <span className="block">
          <span className="flex flex-wrap items-center gap-2">
            {esCentro && m.medicalCenterId ? (
              <Link
                to="/admin/centros/$id"
                params={{ id: m.medicalCenterId }}
                className={ENLACE_EN_CELDA}
              >
                {m.merchantName}
              </Link>
            ) : m.merchantId ? (
              <Link
                to="/admin/clinicas/$id"
                params={{ id: m.merchantId }}
                className={ENLACE_EN_CELDA}
              >
                {m.merchantName}
              </Link>
            ) : (
              <span className="font-medium text-on-surface">{m.merchantName}</span>
            )}
            {esCentro && (
              <Badge tone="brand">
                Centro · {m.doctorsCount} {m.doctorsCount === 1 ? 'especialista' : 'especialistas'}
              </Badge>
            )}
            {m.isTest && <Badge tone="neutral">Prueba</Badge>}
          </span>
          <span className="type-panel-caption text-on-surface-variant">
            {m.lineas} {m.lineas === 1 ? 'liquidación' : 'liquidaciones'}
          </span>
        </span>
      )
    },
  },
  {
    key: 'generado',
    header: 'Se generó',
    type: 'number',
    info: 'Lo que tocaba pagarle ese día (sus liquidaciones vencieron el día anterior): la parte de la clínica (financiado sin comisión) menos su comisión, más las comisiones de su personal.',
    sort: (m) => m.generadoUsd,
    sortDir: 'desc',
    csv: (m) => csvDinero(m.generadoUsd),
    cell: (m) => formatUsd(m.generadoUsd),
  },
  {
    key: 'transferido',
    header: 'Transferido',
    type: 'number',
    sort: (m) => m.transferidoUsd,
    sortDir: 'desc',
    csv: (m) => csvDinero(m.transferidoUsd),
    cell: (m) => <span className="text-on-surface-variant">{formatUsd(m.transferidoUsd)}</span>,
  },
  {
    key: 'pendiente',
    header: 'Por transferir',
    type: 'number',
    sort: (m) => m.pendienteUsd,
    sortDir: 'desc',
    csv: (m) => csvDinero(m.pendienteUsd),
    cell: (m) =>
      m.pendienteUsd > SALDADO ? (
        <span className="font-semibold">{formatUsd(m.pendienteUsd)}</span>
      ) : (
        <span className="text-on-surface-variant">—</span>
      ),
  },
]
