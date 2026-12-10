import { useMemo } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Stethoscope } from 'lucide-react'

import type { Column } from '@/components/DataTable'
import { DataTable } from '@/components/DataTable'
import { LogoLocal } from '@/components/admin/directorio/LogoLocal'
import { SeccionSinLeer } from '@/components/admin/directorio/SeccionSinLeer'
import {
  AccionesDeFicha,
  CabeceraDeFicha,
  MarcoDeFicha,
  ResumenDeFicha,
  VolverA,
} from '@/components/admin/ficha'
import type { CifraDeFicha } from '@/components/admin/ficha'
import { LogoWhatsApp } from '@/components/directorio/TarjetaDeMedico'
import { usePageTitle } from '@/components/layouts/PageAction'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Seccion,
  SkeletonList,
  Stat,
  StatGrid,
  Tabs,
  claseDeBoton,
  formatDateTime,
  formatPhone,
  formatUsd,
  whatsappNumber,
} from '@/components/ui'
import {
  CLAVE_CENTROS,
  claveDetalleCentro,
  consultaDetalleCentro,
} from '@/features/admin/centros/api'
import type { DetalleDeCentroMedico, EspecialistaDelCentro } from '@/features/admin/centros/centros'
import { ESTADOS_LOCAL } from '@/features/admin/estados'
import { SOLO_QUIEN_AFILIA, useEsCapacitador, usePuedeAfiliar } from '@/features/admin/role'
import { csvDinero } from '@/lib/csv'
import { CuentaDePagoCentro } from './CuentaDePagoCentro'
import { useEstadoDelCentro } from './EstadoCentro'
import { PerfilCentro } from './PerfilCentro'
import { GestionPersonalCentro } from './PersonalDelCentro'

export type PestanaCentro = 'resumen' | 'especialistas' | 'perfil' | 'cuenta' | 'personal'

export const PESTANAS_CENTRO: ReadonlyArray<PestanaCentro> = [
  'resumen',
  'especialistas',
  'perfil',
  'cuenta',
  'personal',
]

const ROTULO: Record<PestanaCentro, string> = {
  resumen: 'Resumen',
  especialistas: 'Especialistas',
  perfil: 'Perfil',
  cuenta: 'Cuenta de pago',
  personal: 'Personal',
}

/**
 * Ficha de un centro médico (`/admin/centros/$id`): cabecera, carril con
 * cifras/acciones y pestañas `resumen | especialistas | perfil | cuenta | personal`.
 */
export function PaginaCentro({
  centerId,
  tab,
  onTab,
}: {
  centerId: string
  tab: PestanaCentro
  onTab: (siguiente: PestanaCentro) => void
}) {
  const queryClient = useQueryClient()
  const sinDinero = useEsCapacitador()

  const detalle = useQuery(consultaDetalleCentro(centerId))
  usePageTitle(detalle.data?.center.name ?? null)

  function refrescar() {
    void queryClient.invalidateQueries({ queryKey: claveDetalleCentro(centerId) })
    void queryClient.invalidateQueries({ queryKey: CLAVE_CENTROS })
    void queryClient.invalidateQueries({ queryKey: ['merchants'] })
  }

  return (
    <>
      <VolverA link={{ to: '/admin/centros' }}>Centros médicos</VolverA>

      {detalle.isPending && <SkeletonList rows={4} />}

      {detalle.isError && (
        <SeccionSinLeer
          titulo="No se pudo abrir la ficha del centro médico"
          error={detalle.error}
          onReintentar={() => void detalle.refetch()}
        />
      )}

      {detalle.data && (
        <FichaCentro
          detalle={detalle.data}
          tab={sinDinero && tab !== 'resumen' && tab !== 'especialistas' ? 'resumen' : tab}
          onTab={onTab}
          sinDinero={sinDinero}
          onDone={refrescar}
        />
      )}
    </>
  )
}

function FichaCentro({
  detalle,
  tab,
  onTab,
  sinDinero,
  onDone,
}: {
  detalle: DetalleDeCentroMedico
  tab: PestanaCentro
  onTab: (siguiente: PestanaCentro) => void
  sinDinero: boolean
  onDone: () => void
}) {
  const { center } = detalle
  const puedeAfiliar = usePuedeAfiliar()
  const activeDoctorsCount = detalle.doctors.filter((d) => d.status === 'active').length
  const estadoVisual = ESTADOS_LOCAL[center.status]

  const estado = useEstadoDelCentro({
    center,
    activeDoctorsCount,
    pendingUsd: detalle.pendingUsd ?? 0,
    onDone,
  })

  const pestanasVisibles = useMemo(
    () =>
      (sinDinero ? (['resumen', 'especialistas'] as const) : PESTANAS_CENTRO).map((value) => ({
        value,
        label: value === 'especialistas' ? `Especialistas (${detalle.doctors.length})` : ROTULO[value],
      })),
    [sinDinero, detalle.doctors.length],
  )

  const cifrasCarril: CifraDeFicha[] = [
    {
      label: 'Especialistas activos',
      value: String(activeDoctorsCount),
      hint: `de ${detalle.doctors.length} ${detalle.doctors.length === 1 ? 'especialista' : 'especialistas'}`,
    },
    ...(!sinDinero
      ? [
          {
            label: 'Pendiente de transferir',
            value: formatUsd(detalle.pendingUsd ?? 0),
          },
          {
            label: 'Financiado (30 días)',
            value: formatUsd(detalle.stats?.financed30d ?? 0),
            hint: `${detalle.stats?.sales30d ?? 0} ${detalle.stats?.sales30d === 1 ? 'orden' : 'órdenes'}`,
          },
        ]
      : []),
    {
      label: 'Personal del centro',
      value: String(detalle.staff.length),
      hint: detalle.staff.length === 1 ? 'cuenta activa' : 'cuentas activas',
    },
  ]

  const puerta = `whitespace-nowrap ${claseDeBoton('tonal', 'sm')}`

  return (
    <>
      <MarcoDeFicha
        cabecera={
          <CabeceraDeFicha
            identidad={<LogoLocal name={center.name} logoUrl={center.logoUrl} size="lg" />}
            nombre={center.name}
            insignias={
              <>
                <Badge tone={estadoVisual.tone} icono>
                  {estadoVisual.label}
                </Badge>
                {center.isTest && <Badge>Centro de prueba</Badge>}
              </>
            }
            datos={[
              center.taxId ?? 'Sin RIF',
              center.legalName && center.legalName !== center.name ? center.legalName : null,
              center.city,
              formatPhone(center.phone),
              `Alta el ${formatDateTime(center.createdAt)}`,
            ]}
            acciones={
              <>
                {!sinDinero && (
                  <Link to="/admin/pagos-clinicas/centro/$id" params={{ id: center.id }} className={puerta}>
                    Sus pagos
                  </Link>
                )}
                {puedeAfiliar && center.status === 'active' && (
                  <Link
                    to="/admin/clinicas/alta"
                    search={{ centro: center.id }}
                    className={`whitespace-nowrap ${claseDeBoton('filled', 'sm')}`}
                  >
                    <Plus size={14} aria-hidden /> Afiliar especialista
                  </Link>
                )}
              </>
            }
            menu={sinDinero ? [] : estado.menu}
          />
        }
        carril={
          <>
            <ResumenDeFicha cifras={cifrasCarril} />
            {!sinDinero && (
              <AccionesDeFicha
                info="Pausar impide registrar órdenes nuevas y oculta a los especialistas del directorio. Terminar exige no tener especialistas activos ni saldo pendiente."
                aviso={estado.sinPermiso ? 'Son del super admin: desde tu cuenta se consultan, pero no se aplican.' : undefined}
              >
                {center.status !== 'active' ? (
                  <Button
                    size="sm"
                    variant="tonal"
                    disabled={!!estado.sinPermiso}
                    title={estado.sinPermiso}
                    onClick={() => estado.abrir('active')}
                  >
                    Reactivar
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="tonal"
                    disabled={!!estado.sinPermiso}
                    title={estado.sinPermiso}
                    onClick={() => estado.abrir('paused')}
                  >
                    Pausar
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="tonal"
                  disabled={!!estado.sinPermiso}
                  title={estado.sinPermiso}
                  onClick={estado.marcarPrueba}
                >
                  {center.isTest ? 'Ya no es de prueba' : 'Marcar como prueba'}
                </Button>
              </AccionesDeFicha>
            )}
          </>
        }
      >
        <Tabs options={pestanasVisibles} value={tab} onChange={onTab} className="mb-0" />

        {tab === 'resumen' && <ResumenCentro detalle={detalle} sinDinero={sinDinero} />}

        {tab === 'especialistas' && (
          <EspecialistasDelCentro
            centerId={center.id}
            centerActive={center.status === 'active'}
            doctors={detalle.doctors}
            sinDinero={sinDinero}
          />
        )}

        {tab === 'perfil' && !sinDinero && <PerfilCentro center={center} estado={estado} onDone={onDone} />}

        {tab === 'cuenta' && !sinDinero && (
          <CuentaDePagoCentro centerId={center.id} centerName={center.name} cuenta={detalle.payoutAccount} />
        )}

        {tab === 'personal' && !sinDinero && <GestionPersonalCentro centerId={center.id} />}
      </MarcoDeFicha>

      {estado.dialogo}
    </>
  )
}

function ResumenCentro({
  detalle,
  sinDinero,
}: {
  detalle: DetalleDeCentroMedico
  sinDinero: boolean
}) {
  const { center, stats } = detalle
  const wa = whatsappNumber(center.phone)

  return (
    <div className="flex flex-col gap-shell-gap-block">
      {!sinDinero && stats && (
        <StatGrid cols={3}>
          <Stat
            label="Últimos 7 días"
            value={formatUsd(stats.financed7d)}
            hint={`${stats.sales7d} ${stats.sales7d === 1 ? 'orden' : 'órdenes'}`}
          />
          <Stat
            label="Últimos 30 días"
            value={formatUsd(stats.financed30d)}
            hint={`${stats.sales30d} ${stats.sales30d === 1 ? 'orden' : 'órdenes'}`}
          />
          <Stat
            label="Últimos 90 días"
            value={formatUsd(stats.financed90d)}
            hint={`${stats.sales90d} ${stats.sales90d === 1 ? 'orden' : 'órdenes'}`}
          />
        </StatGrid>
      )}

      <Seccion titulo="Información de contacto y directorio">
        <Card>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <dt className="type-panel-caption text-on-surface-variant">Teléfono / WhatsApp del directorio</dt>
              <dd className="mt-1 flex flex-wrap items-center gap-2 type-panel-body text-on-surface">
                <span className="tabular-nums">{formatPhone(center.phone)}</span>
                {wa && (
                  <a
                    href={`https://wa.me/${wa}`}
                    target="_blank"
                    rel="noreferrer"
                    className={claseDeBoton('outlined', 'sm')}
                  >
                    <LogoWhatsApp className="size-3.5 text-[#25D366]" />
                    Abrir WhatsApp
                  </a>
                )}
              </dd>
            </div>
            <div>
              <dt className="type-panel-caption text-on-surface-variant">Correo</dt>
              <dd className="mt-1 type-panel-body text-on-surface">{center.email ?? '—'}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="type-panel-caption text-on-surface-variant">Dirección</dt>
              <dd className="mt-1 type-panel-body text-on-surface">
                {[center.address, center.city].filter(Boolean).join(' · ')}
              </dd>
            </div>
            <div>
              <dt className="type-panel-caption text-on-surface-variant">Razón social</dt>
              <dd className="mt-1 type-panel-body text-on-surface">{center.legalName ?? '—'}</dd>
            </div>
            <div>
              <dt className="type-panel-caption text-on-surface-variant">RIF</dt>
              <dd className="mt-1 font-mono type-panel-body text-on-surface">{center.taxId ?? 'Sin RIF'}</dd>
            </div>
            {center.socialUser && (
              <div className="sm:col-span-2">
                <dt className="type-panel-caption text-on-surface-variant">Red social</dt>
                <dd className="mt-1 type-panel-body text-on-surface">
                  {center.socialUser}
                  {center.socialNetwork ? ` (${center.socialNetwork})` : ''}
                </dd>
              </div>
            )}
          </dl>
        </Card>
      </Seccion>
    </div>
  )
}

function EspecialistasDelCentro({
  centerId,
  centerActive,
  doctors,
  sinDinero,
}: {
  centerId: string
  centerActive: boolean
  doctors: EspecialistaDelCentro[]
  sinDinero: boolean
}) {
  const navigate = useNavigate()
  const puedeAfiliar = usePuedeAfiliar()

  const columnas = useMemo<Array<Column<EspecialistaDelCentro>>>(
    () =>
      [
        {
          key: 'medico',
          header: 'Especialista',
          identity: true,
          sort: (d) => d.name,
          csv: (d) => d.name,
          cell: (d) => (
            <div className="min-w-0">
              <p className="font-medium text-on-surface">{d.name}</p>
              <p className="truncate type-panel-caption text-on-surface-variant">{d.specialty ?? 'Sin especialidad'}</p>
            </div>
          ),
        },
        {
          key: 'estado',
          header: 'Estado',
          sort: (d) => ESTADOS_LOCAL[d.status].label,
          csv: (d) => ESTADOS_LOCAL[d.status].label,
          cell: (d) => (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={ESTADOS_LOCAL[d.status].tone} icono>
                {ESTADOS_LOCAL[d.status].label}
              </Badge>
              {d.isTest && <Badge tone="neutral">Prueba</Badge>}
            </div>
          ),
        },
        {
          key: 'acceso',
          header: 'Acceso',
          csv: (d) => [d.hasAccess ? 'Panel' : null, d.hasBot ? 'Bot' : null].filter(Boolean).join(' + ') || 'Sin acceso',
          cell: (d) => (
            <div className="flex flex-wrap items-center gap-1.5">
              {d.hasAccess && <Badge tone="success">Panel</Badge>}
              {d.hasBot && <Badge tone="brand">Bot</Badge>}
              {!d.hasAccess && !d.hasBot && <span className="type-panel-caption text-on-surface-variant">Sin acceso</span>}
            </div>
          ),
        },
        {
          key: 'telefono',
          header: 'Teléfono personal',
          csv: (d) => d.phone,
          cell: (d) => (
            <span className="tabular-nums text-on-surface-variant">{d.phone ? formatPhone(d.phone) : '—'}</span>
          ),
        },
        ...(!sinDinero
          ? ([
              {
                key: 'ventas',
                header: 'Financiado (30 días)',
                type: 'number',
                sortDir: 'desc',
                sort: (d) => d.financed30d ?? 0,
                csv: (d) => (d.financed30d === null ? null : csvDinero(d.financed30d)),
                cell: (d) =>
                  d.sales30d === 0 ? (
                    <span className="text-on-surface-variant">—</span>
                  ) : (
                    <>
                      {formatUsd(d.financed30d ?? 0)}
                      <span className="mt-0.5 block type-panel-caption text-on-surface-variant">
                        {d.sales30d} {d.sales30d === 1 ? 'orden' : 'órdenes'}
                      </span>
                    </>
                  ),
              },
              {
                key: 'pendiente',
                header: 'Por pagar',
                type: 'number',
                sortDir: 'desc',
                sort: (d) => d.pendingUsd ?? 0,
                csv: (d) => (d.pendingUsd === null ? null : csvDinero(d.pendingUsd)),
                cell: (d) =>
                  (d.pendingUsd ?? 0) > 0 ? (
                    <span className="tabular-nums text-on-surface">{formatUsd(d.pendingUsd ?? 0)}</span>
                  ) : (
                    <span className="text-on-surface-variant">—</span>
                  ),
              },
            ] as Array<Column<EspecialistaDelCentro>>)
          : []),
      ],
    [sinDinero],
  )

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="type-panel-body text-on-surface-variant">
          Médicos especialistas afiliados bajo este centro médico. Sus consultas se liquidan de forma consolidada en la
          cuenta del centro.
        </p>
        {puedeAfiliar && centerActive ? (
          <Link
            to="/admin/clinicas/alta"
            search={{ centro: centerId }}
            className={claseDeBoton('filled', 'sm')}
          >
            <Plus size={14} aria-hidden /> Afiliar especialista en este centro
          </Link>
        ) : (
          <Button
            size="sm"
            disabled
            title={!puedeAfiliar ? SOLO_QUIEN_AFILIA : 'El centro médico debe estar activo para afiliar especialistas'}
          >
            <Plus size={14} aria-hidden /> Afiliar especialista en este centro
          </Button>
        )}
      </div>

      {doctors.length === 0 ? (
        <EmptyState
          icon={<Stethoscope size={44} />}
          title="Todavía no hay especialistas en este centro"
          description="Afilia un especialista nuevo con el botón de arriba o asigna un médico existente desde la pestaña Perfil de su ficha."
        />
      ) : (
        <DataTable
          rows={doctors}
          rowKey={(d) => d.id}
          columns={columnas}
          noun={['especialista', 'especialistas']}
          exportar={{ archivo: 'especialistas-del-centro' }}
          onRowClick={(d) =>
            void navigate({
              to: '/admin/clinicas/$id',
              params: { id: d.id },
            })
          }
        />
      )}
    </div>
  )
}
