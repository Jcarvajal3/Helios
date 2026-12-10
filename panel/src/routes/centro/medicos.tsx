import { useMemo, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  BarChart3,
  FilePlus2,
  FileText,
  Lock,
  MessageCircle,
  Monitor,
  Stethoscope,
} from 'lucide-react'

import {
  Badge,
  Callout,
  EmptyState,
  ErrorBox,
  FilterBar,
  Filtro,
  SearchInput,
  Segmented,
  SkeletonStats,
  SkeletonTable,
  Stat,
  StatGrid,
  Table,
  Td,
  Tr,
  claseDeBoton,
  estadoDeConsulta,
  formatUsd,
} from '@/components/ui'
import { ESTADO_ESPECIALISTA, fetchCenterDoctors } from '@/features/centro/api'
import type { CenterDoctor } from '@/features/centro/api'
import { canSeeCenter, useCenter } from '@/features/centro/session'
import type { CenterContext } from '@/features/centro/session'
import { EQUIVALENTE_EN_DOLARES } from '@/features/merchant/financiamientos'
import { describeError } from '@/lib/supabase'

export const Route = createFileRoute('/centro/medicos')({
  staticData: { title: 'Especialistas', width: 'wide' },
  component: MedicosRoute,
})

type FiltroEstado = 'todos' | 'activos' | 'pausados'

const OPCIONES_ESTADO: Array<{ value: FiltroEstado; label: string }> = [
  { value: 'todos', label: 'Todos' },
  { value: 'activos', label: 'Activos' },
  { value: 'pausados', label: 'Pausados' },
]

function MedicosRoute() {
  const center = useCenter()
  if (!center) return null

  if (!canSeeCenter(center, 'medicos')) {
    return (
      <EmptyState
        icon={<Lock size={48} />}
        title="Tu cuenta es solo para registrar"
        description="Puedes registrar pagos en cuotas para los especialistas del centro. La vista de especialistas la consultan la administración y las secretarias con historial."
        action={
          <Link to="/centro/registrar" className={claseDeBoton('tonal', 'md')}>
            Ir a Nuevo pago en cuotas
          </Link>
        }
      />
    )
  }

  return <EspecialistasDelCentro center={center} />
}

function EspecialistasDelCentro({ center }: { center: CenterContext }) {
  const [busqueda, setBusqueda] = useState('')
  const [estado, setEstado] = useState<FiltroEstado>('todos')

  const esGerente = center.role === 'gerente'

  const consulta = useQuery({
    queryKey: ['center-doctors', center.medicalCenterId],
    queryFn: () => fetchCenterDoctors(center.medicalCenterId),
  })

  const todos = consulta.data ?? []
  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLocaleLowerCase('es')
    return todos.filter((m) => {
      if (estado === 'activos' && m.status !== 'active') return false
      if (estado === 'pausados' && m.status !== 'paused') return false
      if (q === '') return true
      return `${m.name} ${m.specialty ?? ''} ${m.ownerName ?? ''} ${m.email ?? ''}`
        .toLocaleLowerCase('es')
        .includes(q)
    })
  }, [todos, busqueda, estado])

  const totales = useMemo(() => {
    const activos = todos.filter((m) => m.status === 'active').length
    const ordenes30d = todos.reduce((s, m) => s + m.sales30d, 0)
    const volumen30d = todos.reduce((s, m) => s + m.volume30dUsd, 0)
    const porCobrar = todos.reduce((s, m) => s + (m.pendingPayoutUsd ?? 0), 0)
    return { activos, ordenes30d, volumen30d, porCobrar }
  }, [todos])

  const estadoCifras = estadoDeConsulta(consulta)

  return (
    <>
      {consulta.isLoading ? (
        <SkeletonStats count={esGerente ? 4 : 3} className="mb-6" />
      ) : (
        <StatGrid cols={esGerente ? 4 : 3} className="mb-6">
          <Stat
            label="Especialistas"
            value={String(todos.length)}
            hint={`${totales.activos} ${totales.activos === 1 ? 'activo' : 'activos'}`}
            estado={estadoCifras}
            onReintentar={() => void consulta.refetch()}
          />
          <Stat
            label="Órdenes (30 días)"
            value={String(totales.ordenes30d)}
            hint="Confirmadas en el centro"
            estado={estadoCifras}
            onReintentar={() => void consulta.refetch()}
          />
          <Stat
            label="Registrado (30 días)"
            value={formatUsd(totales.volumen30d)}
            info={EQUIVALENTE_EN_DOLARES}
            hint="Monto de consultas sin Comisión Helios"
            estado={estadoCifras}
            onReintentar={() => void consulta.refetch()}
          />
          {esGerente && (
            <Stat
              label="Por cobrar"
              value={formatUsd(totales.porCobrar)}
              info={EQUIVALENTE_EN_DOLARES}
              hint="Saldo pendiente consolidado"
              estado={estadoCifras}
              onReintentar={() => void consulta.refetch()}
            />
          )}
        </StatGrid>
      )}

      <FilterBar className="mb-5">
        <Filtro label="Buscar" className="min-w-60 flex-1 max-w-sm">
          <SearchInput
            id="buscar-especialistas"
            value={busqueda}
            onChange={setBusqueda}
            placeholder="Nombre o especialidad…"
          />
        </Filtro>
        <Filtro label="Estado">
          <Segmented options={OPCIONES_ESTADO} value={estado} onChange={setEstado} />
        </Filtro>
      </FilterBar>

      {consulta.isLoading && <SkeletonTable rows={5} columns={esGerente ? 7 : 6} />}

      {consulta.isError && (
        <ErrorBox
          title="No pudimos cargar los especialistas"
          detail={describeError(consulta.error)}
        />
      )}

      {consulta.data && todos.length === 0 && (
        <EmptyState
          icon={<Stethoscope size={44} />}
          title="Aún no hay especialistas asignados"
          description="Para sumar un nuevo especialista a este centro médico, solicítalo al equipo de Helios."
        />
      )}

      {consulta.data && todos.length > 0 && filtrados.length === 0 && (
        <EmptyState
          icon={<Stethoscope size={40} />}
          title="Sin resultados para ese filtro"
          description="Prueba limpiando la búsqueda o cambiando el filtro de estado."
        />
      )}

      {filtrados.length > 0 && (
        <Table
          apilada
          headers={[
            'Especialista',
            'Estado',
            'Accesos',
            'Órdenes 30d',
            {
              label: 'Volumen 30d',
              info: `Consultas confirmadas en los últimos 30 días. ${EQUIVALENTE_EN_DOLARES}`,
            },
            ...(esGerente ? ['Por cobrar'] : []),
            'Acciones',
          ]}
        >
          {filtrados.map((m) => (
            <FilaEspecialista
              key={m.merchantId}
              medico={m}
              esGerente={esGerente}
              centroActivo={center.status === 'active'}
            />
          ))}
        </Table>
      )}

      <Callout tone="info" titulo="¿Quieres incorporar un especialista?" className="mt-6">
        Para sumar un nuevo especialista a este centro médico, solicítalo al equipo de Helios.
      </Callout>
    </>
  )
}

function FilaEspecialista({
  medico,
  esGerente,
  centroActivo,
}: {
  medico: CenterDoctor
  esGerente: boolean
  centroActivo: boolean
}) {
  const estado = ESTADO_ESPECIALISTA[medico.status]
  const puedeRegistrar = centroActivo && medico.status === 'active'

  return (
    <Tr>
      <Td>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-on-surface">{medico.name}</span>
          {medico.isTest && <Badge tone="neutral">Prueba</Badge>}
        </div>
        <span className="block type-panel-caption text-panel-muted">
          {medico.specialty ?? 'Especialidad no indicada'}
        </span>
      </Td>

      <Td>
        <Badge tone={estado.tone} icono>
          {estado.texto}
        </Badge>
      </Td>

      <Td>
        <div className="flex flex-wrap gap-1.5">
          <Badge tone={medico.hasPanelAccess ? 'success' : 'neutral'} icono={Monitor}>
            {medico.hasPanelAccess ? 'Panel activo' : 'Sin panel'}
          </Badge>
          <Badge tone={medico.hasWhatsappBot ? 'success' : 'neutral'} icono={MessageCircle}>
            {medico.hasWhatsappBot ? 'Bot activo' : 'Sin bot'}
          </Badge>
        </div>
      </Td>

      <Td className="tabular-nums">{medico.sales30d}</Td>

      <Td className="font-semibold tabular-nums">{formatUsd(medico.volume30dUsd)}</Td>

      {esGerente && (
        <Td className="tabular-nums">
          {medico.pendingPayoutUsd !== null ? formatUsd(medico.pendingPayoutUsd) : '—'}
        </Td>
      )}

      <Td>
        <div className="flex flex-wrap items-center gap-1.5">
          {puedeRegistrar && (
            <Link
              to="/centro/registrar"
              search={{ medico: medico.merchantId }}
              className={claseDeBoton('tonal', 'sm')}
            >
              <FilePlus2 size={14} aria-hidden />
              Registrar orden
            </Link>
          )}
          <Link
            to="/centro/financiamientos"
            search={{ medico: medico.merchantId }}
            className={claseDeBoton('text', 'sm')}
          >
            <FileText size={14} aria-hidden />
            Ver órdenes
          </Link>
          {esGerente && (
            <Link
              to="/centro/metricas"
              search={{ medico: medico.merchantId }}
              className={claseDeBoton('text', 'sm')}
            >
              <BarChart3 size={14} aria-hidden />
              Ver métricas
            </Link>
          )}
        </div>
      </Td>
    </Tr>
  )
}
