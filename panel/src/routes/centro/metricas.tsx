import { useMemo, useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Lock } from 'lucide-react'

import { BarChart } from '@/components/charts'
import {
  Button,
  EmptyState,
  ErrorBox,
  FilterBar,
  Filtro,
  SectionTitle,
  Segmented,
  Select,
  SkeletonStats,
  SkeletonTable,
  Stat,
  StatGrid,
  Table,
  Td,
  Tr,
  formatDay,
  formatPorcentaje,
  formatUsd,
  formatUsdShort,
} from '@/components/ui'
import {
  fetchCenterDailySeries,
  fetchCenterDoctors,
  fetchCenterOverview,
  fetchCenterRecurrence,
} from '@/features/centro/api'
import type {
  CenterDailyPoint,
  CenterOverviewDoctor,
  CenterRecurrence,
} from '@/features/centro/api'
import { canSeeCenter, useCenter } from '@/features/centro/session'
import type { CenterContext } from '@/features/centro/session'
import { EQUIVALENTE_EN_DOLARES } from '@/features/merchant/financiamientos'
import { comoId } from '@/lib/busqueda'
import { describeError } from '@/lib/supabase'

type MetricasCentroSearch = { medico?: string }

export const Route = createFileRoute('/centro/metricas')({
  staticData: { title: 'Métricas', width: 'wide' },
  validateSearch: (s: Record<string, unknown>): MetricasCentroSearch => ({
    medico: comoId(s.medico),
  }),
  component: MetricasCentroRoute,
})

const RANGES = [
  { value: '7', label: '7 días' },
  { value: '30', label: '30 días' },
  { value: '90', label: '90 días' },
]

const RECURRENCE_DAYS = 30

function MetricasCentroRoute() {
  const center = useCenter()
  if (!center) return null

  if (!canSeeCenter(center, 'metricas')) {
    return (
      <EmptyState
        icon={<Lock size={48} />}
        title="Esto lo ve el administrador"
        description="Las métricas consolidadas del centro médico son información de la administración. Tu cuenta registra pagos en cuotas y consulta sus comisiones."
      />
    )
  }

  return <MetricasCentro center={center} />
}

function MetricasCentro({ center }: { center: CenterContext }) {
  const navigate = useNavigate({ from: '/centro/metricas' })
  const search = Route.useSearch()
  const [range, setRange] = useState('30')
  const days = Number(range)
  const medicoId = search.medico ?? null

  function cambiarMedico(id: string) {
    void navigate({
      search: { medico: id === '' ? undefined : id },
      replace: true,
    })
  }

  const medicosQuery = useQuery({
    queryKey: ['center-doctors', center.medicalCenterId],
    queryFn: () => fetchCenterDoctors(center.medicalCenterId),
  })

  const overview = useQuery({
    queryKey: ['center-overview', center.medicalCenterId, days, medicoId],
    queryFn: () =>
      fetchCenterOverview({
        centerId: center.medicalCenterId,
        days,
        merchantId: medicoId,
      }),
    placeholderData: keepPreviousData,
  })

  const daily = useQuery({
    queryKey: ['center-daily', center.medicalCenterId, days, medicoId],
    queryFn: () =>
      fetchCenterDailySeries({
        centerId: center.medicalCenterId,
        days,
        merchantId: medicoId,
      }),
    placeholderData: keepPreviousData,
  })

  const recurrence = useQuery({
    queryKey: ['center-recurrence', center.medicalCenterId, RECURRENCE_DAYS, medicoId],
    queryFn: () =>
      fetchCenterRecurrence({
        centerId: center.medicalCenterId,
        days: RECURRENCE_DAYS,
        merchantId: medicoId,
      }),
    placeholderData: keepPreviousData,
  })

  const opcionesMedicos = useMemo(
    () => [
      { value: '', label: 'Todos los especialistas' },
      ...(medicosQuery.data ?? []).map((m) => ({
        value: m.merchantId,
        label: m.specialty ? `${m.name} · ${m.specialty}` : m.name,
      })),
    ],
    [medicosQuery.data],
  )

  const error = overview.error ?? daily.error ?? recurrence.error
  const diasConOrdenes = (daily.data ?? []).filter((d) => d.count > 0).length

  return (
    <>
      <FilterBar className="mb-6">
        <Filtro label="Ventana">
          <Segmented options={RANGES} value={range} onChange={setRange} />
        </Filtro>
        <Filtro label="Especialista" className="min-w-60 max-w-sm flex-1">
          <Select
            id="metricas-centro-medico"
            value={medicoId ?? ''}
            options={opcionesMedicos}
            onChange={cambiarMedico}
          />
        </Filtro>
        {medicoId && (
          <div className="self-end">
            <Button size="md" variant="text" onClick={() => cambiarMedico('')}>
              Ver todo el centro
            </Button>
          </div>
        )}
      </FilterBar>

      {error && (
        <div className="mb-6">
          <ErrorBox title="No pudimos cargar las métricas" detail={describeError(error)} />
        </div>
      )}

      {overview.isLoading && <SkeletonStats count={4} />}

      {overview.data && !overview.isError && (
        <>
          <StatGrid
            className={`transition-opacity duration-(--duration-medium1) ${
              overview.isPlaceholderData ? 'opacity-60' : 'opacity-100'
            }`}
          >
            <Stat
              label="Registrado"
              value={formatUsd(overview.data.grossUsd)}
              info={EQUIVALENTE_EN_DOLARES}
              tone="success"
              hint="Monto de consultas sin Comisión Helios"
            />
            <Stat
              label="Neto para el centro"
              value={formatUsd(overview.data.netUsd)}
              info={EQUIVALENTE_EN_DOLARES}
              hint="El monto completo de las consultas"
            />
            <Stat
              label="Órdenes confirmadas"
              value={String(overview.data.count)}
              hint={
                medicoId
                  ? `En los últimos ${overview.data.days} días`
                  : `${overview.data.activeDoctors} ${overview.data.activeDoctors === 1 ? 'especialista activo' : 'especialistas activos'} en el periodo`
              }
            />
            <Stat
              label="Consulta promedio"
              value={formatUsd(overview.data.avgTicketUsd)}
              hint="Registrado ÷ órdenes"
            />
          </StatGrid>

          {overview.data.count > 0 && (
            <p className="mt-3 type-label-medium text-on-surface-variant">
              {diasConOrdenes > 0 &&
                `${diasConOrdenes} ${diasConOrdenes === 1 ? 'día' : 'días'} con pagos en cuotas en el periodo.`}
              {overview.data.bestDay &&
                ` El mejor día fue el ${formatDay(overview.data.bestDay)}, con ${formatUsd(
                  overview.data.bestDayUsd,
                )}.`}
            </p>
          )}
        </>
      )}

      {daily.data && !daily.isError && daily.data.some((p) => p.count > 0) && (
        <div
          className={`mt-6 transition-opacity duration-(--duration-medium1) ${
            daily.isPlaceholderData ? 'opacity-60' : 'opacity-100'
          }`}
        >
          <DailyChart points={daily.data} />
        </div>
      )}

      {recurrence.isLoading && <SkeletonStats className="mt-8" count={4} />}

      {recurrence.data && !recurrence.isError && recurrence.data.uniquePatients > 0 && (
        <Recurrencia data={recurrence.data} />
      )}

      {overview.isLoading ? (
        <div className="mt-8">
          <SkeletonTable rows={4} columns={5} />
        </div>
      ) : (
        overview.data &&
        !overview.isError &&
        overview.data.porMedico.length > 0 && (
          <ComparativaPorEspecialista
            filas={overview.data.porMedico}
            seleccionado={medicoId}
            onElegir={(id) => cambiarMedico(id === medicoId ? '' : id)}
          />
        )
      )}

      {!overview.isError && overview.data?.count === 0 && (
        <div className="mt-6">
          <EmptyState
            title="Todavía no hay pagos en cuotas en este periodo"
            description="En cuanto se confirmen órdenes en este centro médico, aquí verás la evolución diaria y la comparativa por especialista."
          />
        </div>
      )}
    </>
  )
}

function DailyChart({ points }: { points: CenterDailyPoint[] }) {
  const total = points.reduce((s, p) => s + p.grossUsd, 0)
  const media = points.length > 0 ? total / points.length : 0

  return (
    <BarChart
      title="Registrado por día"
      series={[{ key: 'sold', label: 'Registrado' }]}
      points={points.map((p) => ({
        key: p.businessDate,
        label: formatDay(p.businessDate),
        values: [p.grossUsd],
        note: `${p.count} ${p.count === 1 ? 'orden' : 'órdenes'}`,
      }))}
      format={formatUsd}
      formatShort={formatUsdShort}
      ejeLabel="Día"
      unidadLabel="Órdenes"
      reference={{ value: media, label: `Media ${formatUsdShort(media)} al día` }}
      summary={
        <>
          <span className="type-body-medium-emphasized tabular-nums text-on-surface">
            {formatUsd(total)}
          </span>{' '}
          en {points.length} días · media {formatUsd(media)} al día
        </>
      }
      footnote="Cada día va de medianoche a medianoche, hora de Caracas."
    />
  )
}

function Recurrencia({ data }: { data: CenterRecurrence }) {
  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <SectionTitle>Pacientes que vuelven</SectionTitle>
        <span className="type-label-medium text-on-surface-variant">
          Siempre {data.days} días, no sigue a la ventana de arriba
        </span>
      </div>

      <StatGrid className="mt-4">
        <Stat
          label="Recurrencia"
          value={formatPorcentaje(data.returningPct)}
          hint={`${data.returningPatients} de ${data.uniquePatients} ${
            data.uniquePatients === 1 ? 'paciente volvió' : 'pacientes volvieron'
          } al menos una vez más`}
        />
        <Stat
          label="Pacientes únicos"
          value={String(data.uniquePatients)}
          hint={`${data.buckets.once} con 1 visita`}
        />
        <Stat
          label="2 a 3 visitas"
          value={String(data.buckets.twice + data.buckets.three)}
          hint={`${data.buckets.twice} dos veces · ${data.buckets.three} tres veces`}
        />
        <Stat
          label="4 o más visitas"
          value={String(data.buckets.fourPlus)}
          hint="Pacientes en control o tratamiento"
        />
      </StatGrid>
    </section>
  )
}

function ComparativaPorEspecialista({
  filas,
  seleccionado,
  onElegir,
}: {
  filas: CenterOverviewDoctor[]
  seleccionado: string | null
  onElegir: (merchantId: string) => void
}) {
  return (
    <section className="mt-8">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <SectionTitle>Comparativa por especialista</SectionTitle>
        <span className="type-panel-caption text-panel-muted">
          {seleccionado
            ? 'Pulsa de nuevo para volver a ver todo el centro'
            : 'Pulsa un especialista para filtrar sus métricas'}
        </span>
      </div>

      <Table
        apilada
        headers={[
          'Especialista',
          'Especialidad',
          'Órdenes',
          { label: 'Registrado', info: EQUIVALENTE_EN_DOLARES },
          'Consulta promedio',
        ]}
      >
        {filas.map((m) => (
          <Tr key={m.merchantId} onClick={() => onElegir(m.merchantId)}>
            <Td className="font-semibold text-on-surface">{m.doctorName}</Td>
            <Td className="text-on-surface-variant">{m.specialty ?? '—'}</Td>
            <Td className="tabular-nums">{m.count}</Td>
            <Td className="font-semibold tabular-nums">{formatUsd(m.grossUsd)}</Td>
            <Td className="tabular-nums text-on-surface-variant">
              {formatUsd(m.avgTicketUsd)}
            </Td>
          </Tr>
        ))}
      </Table>
    </section>
  )
}
