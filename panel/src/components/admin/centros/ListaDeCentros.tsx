import { useMemo } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Building2, Plus } from 'lucide-react'

import type { Column } from '@/components/DataTable'
import { DataTable } from '@/components/DataTable'
import { BuscadorEnUrl } from '@/components/FiltrosDeLista'
import { LogoLocal } from '@/components/admin/directorio/LogoLocal'
import { SeccionSinLeer } from '@/components/admin/directorio/SeccionSinLeer'
import { LogoWhatsApp } from '@/components/directorio/TarjetaDeMedico'
import {
  Badge,
  Button,
  EmptyState,
  FilterBar,
  Filtro,
  Segmented,
  SkeletonTable,
  Stat,
  StatGrid,
  claseDeBoton,
  estadoDeConsulta,
  formatDateTime,
  formatPhone,
  formatUsd,
  whatsappNumber,
} from '@/components/ui'
import { consultaCentrosMedicos } from '@/features/admin/centros/api'
import { filtrarCentros } from '@/features/admin/centros/centros'
import type { CentroMedicoRow, EstadoCentro } from '@/features/admin/centros/centros'
import { ESTADOS_LOCAL, VALORES_ESTADO_LOCAL, opcionesDeEstado } from '@/features/admin/estados'
import { SOLO_QUIEN_CREA_CENTROS, useEsCapacitador, usePuedeAfiliar } from '@/features/admin/role'
import { csvDinero, csvInstante } from '@/lib/csv'

export type CentrosSearch = {
  q?: string
  estado?: EstadoCentro
}

const COLUMNAS_CON_DINERO = new Set(['ventas', 'por-pagar', 'personal'])

const FILTROS_ESTADO = opcionesDeEstado(VALORES_ESTADO_LOCAL, ESTADOS_LOCAL)

/**
 * Listado de centros médicos aliados: búsqueda local, filtro por estado,
 * cifras de resumen y acceso a cada ficha o al alta de un centro nuevo.
 */
export function ListaDeCentros({
  search,
  onCambiar,
}: {
  search: CentrosSearch
  onCambiar: (patch: Partial<CentrosSearch>, replace?: boolean) => void
}) {
  const navigate = useNavigate()
  const puedeCrear = usePuedeAfiliar()
  const sinDinero = useEsCapacitador()

  const centros = useQuery(consultaCentrosMedicos())

  const filas = useMemo(
    () => filtrarCentros(centros.data ?? [], { texto: search.q, estado: search.estado }),
    [centros.data, search.q, search.estado],
  )

  const columnas = useMemo(
    () => COLUMNAS_CENTROS.filter((c) => !sinDinero || !COLUMNAS_CON_DINERO.has(c.key)),
    [sinDinero],
  )

  const reales = (centros.data ?? []).filter((c) => !c.isTest)
  const activos = reales.filter((c) => c.status === 'active').length
  const especialistasActivos = reales.reduce((s, c) => s + c.activeDoctorsCount, 0)
  const especialistasTotal = reales.reduce((s, c) => s + c.doctorsCount, 0)
  const financiado30d = reales.reduce((s, c) => s + (c.financed30d ?? 0), 0)
  const porPagar = reales.reduce((s, c) => s + (c.pendingUsd ?? 0), 0)

  const filasReales = filas.filter((c) => !c.isTest)
  const filasActivas = filasReales.filter((c) => c.status === 'active').length
  const filasPorPagar = filasReales.reduce((s, c) => s + (c.pendingUsd ?? 0), 0)

  return (
    <>
      <StatGrid cols={sinDinero ? 2 : 4} className="mb-shell-gap-block">
        <Stat
          label="Centros activos"
          value={String(activos)}
          hint={`de ${reales.length} ${reales.length === 1 ? 'centro' : 'centros'}`}
          estado={estadoDeConsulta(centros)}
          onReintentar={() => void centros.refetch()}
        />
        <Stat
          label="Especialistas en centros"
          value={String(especialistasActivos)}
          hint={`activos de ${especialistasTotal} ${especialistasTotal === 1 ? 'especialista' : 'especialistas'}`}
          estado={estadoDeConsulta(centros)}
          onReintentar={() => void centros.refetch()}
        />
        {!sinDinero && (
          <Stat
            label="Financiado sin comisión · 30 días"
            value={formatUsd(financiado30d)}
            estado={estadoDeConsulta(centros)}
            onReintentar={() => void centros.refetch()}
          />
        )}
        {!sinDinero && (
          <Stat
            label="Por pagar a centros"
            value={formatUsd(porPagar)}
            link={{ to: '/admin/pagos-clinicas' }}
            estado={estadoDeConsulta(centros)}
            onReintentar={() => void centros.refetch()}
          />
        )}
      </StatGrid>

      <FilterBar>
        <BuscadorEnUrl
          id="buscar-centro"
          valor={search.q}
          placeholder="Nombre, razón social, RIF, ciudad o teléfono"
          onBuscar={(q) => onCambiar({ q }, true)}
        />
        <Filtro label="Estado">
          <Segmented
            options={FILTROS_ESTADO}
            value={search.estado ?? ''}
            onChange={(value) => onCambiar({ estado: value || undefined })}
          />
        </Filtro>

        <div className="ml-auto">
          {puedeCrear ? (
            <Link to="/admin/centros/alta" className={claseDeBoton('filled', 'sm')}>
              <Plus size={14} aria-hidden /> Nuevo centro médico
            </Link>
          ) : (
            <Button size="sm" disabled title={SOLO_QUIEN_CREA_CENTROS}>
              <Plus size={14} aria-hidden /> Nuevo centro médico
            </Button>
          )}
        </div>
      </FilterBar>

      {centros.isPending && <SkeletonTable rows={5} columns={sinDinero ? 4 : 6} />}

      {centros.isError && (
        <SeccionSinLeer
          titulo="No se pudo leer la lista de centros médicos"
          error={centros.error}
          onReintentar={() => void centros.refetch()}
        />
      )}

      {centros.isSuccess && centros.data.length === 0 && (
        <EmptyState
          icon={<Building2 size={48} />}
          title="Todavía no hay centros médicos"
          description="Crea un centro médico para agrupar a sus especialistas bajo una cuenta de pago compartida, un contacto común en el directorio y su propio panel."
        />
      )}

      {centros.isSuccess && centros.data.length > 0 && filas.length === 0 && (
        <EmptyState
          icon={<Building2 size={40} />}
          title="Ningún centro médico coincide"
          description="Prueba con otro nombre, ciudad o RIF sin guiones, o quita el filtro de estado."
        />
      )}

      {filas.length > 0 && (
        <DataTable
          rows={filas}
          rowKey={(c) => c.id}
          columns={columnas}
          noun={['centro médico', 'centros médicos']}
          summary={
            sinDinero ? undefined : (
              <>
                {filasActivas} {filasActivas === 1 ? 'activo' : 'activos'} ·{' '}
                <Link
                  to="/admin/pagos-clinicas"
                  className="text-on-surface underline decoration-panel-muted underline-offset-2 hover:decoration-on-surface"
                >
                  {formatUsd(filasPorPagar)} por pagar a centros
                </Link>
              </>
            )
          }
          exportar={{ archivo: 'centros-medicos' }}
          onRowClick={(c) =>
            void navigate({
              to: '/admin/centros/$id',
              params: { id: c.id },
            })
          }
        />
      )}
    </>
  )
}

const COLUMNAS_CENTROS: Array<Column<CentroMedicoRow>> = [
  {
    key: 'centro',
    header: 'Centro médico',
    identity: true,
    sort: (c) => c.name,
    csv: (c) => c.name,
    cell: (c) => {
      const debajo = [c.taxId ?? 'Sin RIF', c.city].filter(Boolean).join(' · ')
      return (
        <div className="flex items-center gap-3 sm:w-80">
          <LogoLocal name={c.name} logoUrl={c.logoUrl} />
          <div className="min-w-0">
            <p className="font-medium text-on-surface">{c.name}</p>
            <p className="truncate type-panel-caption text-on-surface-variant" title={debajo}>
              {debajo}
            </p>
          </div>
        </div>
      )
    },
  },

  {
    key: 'whatsapp',
    header: 'WhatsApp',
    info: 'Teléfono de contacto del centro médico que heredan sus especialistas en el directorio público.',
    csv: (c) => c.phone,
    cell: (c) => {
      const numero = whatsappNumber(c.phone)
      if (!numero) return <span className="text-on-surface-variant">—</span>
      return (
        <a
          href={`https://wa.me/${numero}`}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={`Escribirle por WhatsApp al ${formatPhone(c.phone)}`}
          aria-label={`Escribirle por WhatsApp a ${c.name}`}
          className={`whitespace-nowrap ${claseDeBoton('outlined', 'sm')}`}
        >
          <LogoWhatsApp className="size-4 text-[#25D366]" />
          WhatsApp
        </a>
      )
    },
  },

  {
    key: 'estado',
    header: 'Estado',
    sort: (c) => ESTADOS_LOCAL[c.status].label,
    csv: (c) => `${ESTADOS_LOCAL[c.status].label}${c.isTest ? ' (prueba)' : ''}`,
    cell: (c) => (
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={ESTADOS_LOCAL[c.status].tone} icono>
          {ESTADOS_LOCAL[c.status].label}
        </Badge>
        {c.isTest && <Badge tone="neutral">Prueba</Badge>}
      </div>
    ),
  },

  {
    key: 'especialistas',
    header: 'Especialistas',
    type: 'number',
    sortDir: 'desc',
    sort: (c) => c.doctorsCount,
    csv: (c) => c.doctorsCount,
    cell: (c) => (
      <div>
        <span className="tabular-nums text-on-surface">{c.activeDoctorsCount}</span>
        <span className="mt-0.5 block type-panel-caption text-on-surface-variant">
          {c.activeDoctorsCount === 1 ? 'activo' : 'activos'} · {c.doctorsCount} total
        </span>
      </div>
    ),
  },

  {
    key: 'ventas',
    header: 'Financiado (sin comisión, 30 días)',
    info: 'Sin la Comisión Helios: lo financiado entre todos los especialistas del centro en órdenes confirmadas de los últimos 30 días operativos, sin las de prueba.',
    type: 'number',
    sortDir: 'desc',
    sort: (c) => c.financed30d ?? 0,
    csv: (c) => (c.financed30d === null ? null : csvDinero(c.financed30d)),
    cell: (c) =>
      c.sales30d === 0 ? (
        <span className="text-on-surface-variant">—</span>
      ) : (
        <>
          {formatUsd(c.financed30d ?? 0)}
          <span className="mt-0.5 block type-panel-caption text-on-surface-variant">
            {c.sales30d} {c.sales30d === 1 ? 'financiamiento' : 'financiamientos'}
          </span>
        </>
      ),
  },

  {
    key: 'por-pagar',
    header: 'Por pagar al centro',
    info: 'Liquidaciones devengadas sin transferir entre todos los especialistas del centro médico.',
    type: 'number',
    sortDir: 'desc',
    sort: (c) => c.pendingUsd ?? 0,
    csv: (c) => (c.pendingUsd === null ? null : csvDinero(c.pendingUsd)),
    cell: (c) => {
      const pendiente = c.pendingUsd ?? 0
      if (pendiente <= 0) return <span className="text-on-surface-variant">—</span>
      return (
        <Link
          to="/admin/pagos-clinicas/centro/$id"
          params={{ id: c.id }}
          onClick={(e) => e.stopPropagation()}
          className="text-on-surface decoration-panel-muted underline-offset-2 hover:underline"
        >
          {formatUsd(pendiente)}
        </Link>
      )
    },
  },

  {
    key: 'personal',
    header: 'Personal',
    hidden: true,
    type: 'number',
    sort: (c) => c.staffCount,
    csv: (c) => c.staffCount,
    cell: (c) => (
      <span className="text-on-surface-variant">
        {c.staffCount} {c.staffCount === 1 ? 'cuenta' : 'cuentas'}
      </span>
    ),
  },

  {
    key: 'razon',
    header: 'Razón social',
    hidden: true,
    sort: (c) => c.legalName,
    csv: (c) => c.legalName,
    cell: (c) => c.legalName ?? '—',
  },

  {
    key: 'alta',
    header: 'Alta',
    hidden: true,
    sortDir: 'desc',
    sort: (c) => c.createdAt,
    csv: (c) => csvInstante(c.createdAt),
    cell: (c) => (
      <span className="whitespace-nowrap type-panel-caption text-on-surface-variant">
        {formatDateTime(c.createdAt)}
      </span>
    ),
  },
]
