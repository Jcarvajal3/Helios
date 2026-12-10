import { useMemo } from 'react'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, HandCoins } from 'lucide-react'

import {
  Badge,
  EmptyState,
  ErrorBox,
  FilterBar,
  Filtro,
  Periodo,
  SectionTitle,
  Segmented,
  Select,
  SkeletonTable,
  Stat,
  StatGrid,
  Table,
  Td,
  Tr,
  diaOperativo,
  estadoDeConsulta,
  formatDay,
  formatDayShort,
  formatUsd,
  sumarDias,
} from '@/components/ui'
import {
  fetchCenterCommissionItems,
  fetchCenterCommissions,
  fetchCenterDoctors,
} from '@/features/centro/api'
import type {
  CenterCommissionByDoctor,
  CenterCommissionByStaff,
  CenterCommissionByWeek,
} from '@/features/centro/api'
import { CENTER_ROLE_LABEL, canSeeCenter, useCenter } from '@/features/centro/session'
import type { CenterContext } from '@/features/centro/session'
import {
  ESTADO_DE_COMISION,
  atajosDeComisiones,
  rangoPorDefecto,
} from '@/features/merchant/comisiones'
import { comoDia, comoId, unoDe } from '@/lib/busqueda'
import { describeError } from '@/lib/supabase'

type VistaComisiones = 'persona' | 'semana' | 'especialista'

const VISTAS: Array<{ value: VistaComisiones; label: string }> = [
  { value: 'persona', label: 'Por persona' },
  { value: 'semana', label: 'Por semana' },
  { value: 'especialista', label: 'Por especialista' },
]

type CentroComisionesSearch = {
  desde?: string
  hasta?: string
  vista?: VistaComisiones
  persona?: string
  medico?: string
}

export const Route = createFileRoute('/centro/comisiones')({
  staticData: { title: 'Comisiones', width: 'wide' },
  validateSearch: (s: Record<string, unknown>): CentroComisionesSearch => ({
    desde: comoDia(s.desde),
    hasta: comoDia(s.hasta),
    vista: unoDe(
      VISTAS.map((v) => v.value),
      s.vista,
    ),
    persona: comoId(s.persona),
    medico: comoId(s.medico),
  }),
  component: CentroComisionesRoute,
})

function CentroComisionesRoute() {
  const center = useCenter()
  if (!center) return null
  if (!canSeeCenter(center, 'comisiones')) return null
  return <ComisionesDelCentro center={center} />
}

function ComisionesDelCentro({ center }: { center: CenterContext }) {
  const navigate = useNavigate({ from: '/centro/comisiones' })
  const search = Route.useSearch()
  const hoy = diaOperativo()

  const porDefecto = rangoPorDefecto(hoy)
  const rango = { from: search.desde ?? porDefecto.from, to: search.hasta ?? porDefecto.to }
  const medicoId = search.medico ?? null
  const deTodos = canSeeCenter(center, 'comisiones-de-todos')
  const vista: VistaComisiones = deTodos ? (search.vista ?? 'persona') : 'persona'

  const medicosQuery = useQuery({
    queryKey: ['center-doctors', center.medicalCenterId],
    queryFn: () => fetchCenterDoctors(center.medicalCenterId),
  })

  const resumen = useQuery({
    queryKey: ['center-commissions', center.medicalCenterId, rango.from, rango.to, medicoId],
    queryFn: () =>
      fetchCenterCommissions({
        centerId: center.medicalCenterId,
        from: rango.from,
        to: rango.to,
        merchantId: medicoId,
      }),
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

  const t = resumen.data?.summary ?? null
  const estado = estadoDeConsulta(resumen)
  const reintentar = () => void resumen.refetch()

  const personaElegida = deTodos
    ? (resumen.data?.byStaff.find((r) => r.userId === search.persona) ?? null)
    : null

  return (
    <>
      <FilterBar className="mb-6">
        <Filtro label="Periodo">
          <Periodo
            rango={rango}
            hoy={hoy}
            atajos={atajosDeComisiones(hoy)}
            onChange={(r) =>
              void navigate({
                search: (s) => ({ ...s, desde: r.from, hasta: r.to }),
                replace: true,
              })
            }
          />
        </Filtro>

        <Filtro label="Especialista" className="min-w-60 max-w-sm flex-1">
          <Select
            id="comisiones-centro-medico"
            value={medicoId ?? ''}
            options={opcionesMedicos}
            onChange={(v) =>
              void navigate({
                search: (s) => ({ ...s, medico: v === '' ? undefined : v }),
                replace: true,
              })
            }
          />
        </Filtro>

        {deTodos && !search.persona && (
          <Filtro label="Ver">
            <Segmented
              options={VISTAS}
              value={vista}
              onChange={(v) =>
                void navigate({
                  search: (s) => ({ ...s, vista: v === 'persona' ? undefined : v }),
                  replace: true,
                })
              }
            />
          </Filtro>
        )}
      </FilterBar>

      <StatGrid className="mb-3">
        <Stat
          label={deTodos ? 'Comisiones del personal' : 'Lo que ganaste'}
          value={formatUsd(t?.totalUsd ?? 0)}
          info="Lo devengado en el rango: una comisión por cada pago en cuotas confirmado."
          estado={estado}
          onReintentar={reintentar}
        />
        <Stat
          label="Ya pagado"
          value={formatUsd(t?.paidUsd ?? 0)}
          hint="Incluido en una transferencia al centro"
          estado={estado}
          onReintentar={reintentar}
        />
        <Stat
          label="Por pagar"
          value={formatUsd(t?.pendingUsd ?? 0)}
          hint="Se paga con la primera mitad de cada consulta"
          estado={estado}
          onReintentar={reintentar}
        />
        <Stat
          label="Órdenes"
          value={String(t?.count ?? 0)}
          estado={estado}
          onReintentar={reintentar}
        />
      </StatGrid>

      <p className="mb-6 type-panel-caption leading-5 text-panel-muted">
        {deTodos
          ? 'Helios paga cada comisión al centro médico junto con la primera mitad de la consulta (8 días después de la orden). El centro se las entrega a su personal.'
          : 'Ves solo tus comisiones. Helios le paga cada una al centro médico junto con la primera mitad de la consulta (8 días después de la orden), y el centro te las entrega.'}
        {canSeeCenter(center, 'pagos') && (
          <>
            {' '}
            <Link to="/centro/pagos" className="underline underline-offset-2 hover:text-on-surface">
              Ver los pagos al centro
            </Link>
          </>
        )}
      </p>

      {resumen.isError && (
        <ErrorBox title="No pudimos cargar las comisiones" detail={describeError(resumen.error)} />
      )}

      {!deTodos && resumen.isSuccess && (
        <DetalleItemsComision
          centerId={center.medicalCenterId}
          rango={rango}
          medicoId={medicoId}
          persona={null}
          conFicha={canSeeCenter(center, 'financiamientos')}
        />
      )}

      {deTodos && search.persona && (
        <>
          <Link
            from="/centro/comisiones"
            to="/centro/comisiones"
            search={(s) => ({ ...s, persona: undefined })}
            className="mb-4 inline-flex items-center gap-1 type-panel-control text-on-surface-variant hover:text-on-surface max-sm:mb-2 max-sm:min-h-11"
          >
            <ArrowLeft size={14} aria-hidden /> Todo el personal
          </Link>
          <DetalleItemsComision
            centerId={center.medicalCenterId}
            rango={rango}
            medicoId={medicoId}
            persona={{ id: search.persona, nombre: personaElegida?.name ?? null }}
            conFicha
          />
        </>
      )}

      {deTodos && !search.persona && vista === 'persona' && (
        <>
          {resumen.isLoading && <SkeletonTable rows={4} columns={5} />}
          {resumen.data && resumen.data.byStaff.length === 0 && <SinComisiones />}
          {resumen.data && resumen.data.byStaff.length > 0 && (
            <TablaPorPersona
              rows={resumen.data.byStaff}
              onElegir={(id) => void navigate({ search: (s) => ({ ...s, persona: id }) })}
            />
          )}
        </>
      )}

      {deTodos && !search.persona && vista === 'semana' && (
        <>
          {resumen.isLoading && <SkeletonTable rows={4} columns={5} />}
          {resumen.data && resumen.data.byWeek.length === 0 && <SinComisiones />}
          {resumen.data && resumen.data.byWeek.length > 0 && (
            <TablaPorSemana rows={resumen.data.byWeek} />
          )}
        </>
      )}

      {deTodos && !search.persona && vista === 'especialista' && (
        <>
          {resumen.isLoading && <SkeletonTable rows={4} columns={5} />}
          {resumen.data && resumen.data.byDoctor.length === 0 && <SinComisiones />}
          {resumen.data && resumen.data.byDoctor.length > 0 && (
            <TablaPorEspecialista
              rows={resumen.data.byDoctor}
              onElegir={(id) =>
                void navigate({
                  search: (s) => ({ ...s, medico: id }),
                  replace: true,
                })
              }
            />
          )}
        </>
      )}
    </>
  )
}

function SinComisiones() {
  return (
    <EmptyState
      icon={<HandCoins size={40} />}
      title="Sin comisiones en estas fechas"
      description="Cada pago en cuotas confirmado le da una comisión a quien lo registró. Prueba a ampliar el periodo."
    />
  )
}

function TablaPorPersona({
  rows,
  onElegir,
}: {
  rows: CenterCommissionByStaff[]
  onElegir: (userId: string) => void
}) {
  return (
    <>
      <Table apilada headers={['Persona', 'Órdenes', 'Ganado', 'Ya pagado', 'Por pagar']}>
        {rows.map((r) => (
          <Tr key={r.userId} onClick={() => onElegir(r.userId)}>
            <Td>
              <span className="font-semibold text-on-surface">{r.name}</span>
              {r.role && (
                <Badge tone="neutral" className="ml-2 align-middle">
                  {CENTER_ROLE_LABEL[r.role]}
                </Badge>
              )}
            </Td>
            <Td className="tabular-nums">{r.count}</Td>
            <Td className="font-semibold tabular-nums">{formatUsd(r.totalUsd)}</Td>
            <Td className="tabular-nums text-on-surface-variant">{formatUsd(r.paidUsd)}</Td>
            <Td className="tabular-nums">
              {r.pendingUsd > 0 ? (
                formatUsd(r.pendingUsd)
              ) : (
                <span className="text-on-surface-variant">—</span>
              )}
            </Td>
          </Tr>
        ))}
      </Table>
      <p className="mt-3 type-panel-caption text-panel-muted">
        Pulsa una persona para ver sus comisiones orden a orden.
      </p>
    </>
  )
}

function TablaPorSemana({ rows }: { rows: CenterCommissionByWeek[] }) {
  return (
    <Table apilada headers={['Semana', 'Órdenes', 'Ganado', 'Ya pagado', 'Por pagar']}>
      {rows.map((w) => (
        <Tr key={w.weekStart}>
          <Td className="font-semibold text-on-surface">
            Semana del {formatDayShort(w.weekStart)} al {formatDayShort(sumarDias(w.weekStart, 6))}
          </Td>
          <Td className="tabular-nums">{w.count}</Td>
          <Td className="font-semibold tabular-nums">{formatUsd(w.totalUsd)}</Td>
          <Td className="tabular-nums text-on-surface-variant">{formatUsd(w.paidUsd)}</Td>
          <Td className="tabular-nums">
            {w.pendingUsd > 0 ? (
              <Badge tone="warning" icono>
                Por pagar {formatUsd(w.pendingUsd)}
              </Badge>
            ) : (
              <Badge tone="success" icono>
                Pagada
              </Badge>
            )}
          </Td>
        </Tr>
      ))}
    </Table>
  )
}

function TablaPorEspecialista({
  rows,
  onElegir,
}: {
  rows: CenterCommissionByDoctor[]
  onElegir: (merchantId: string) => void
}) {
  return (
    <>
      <Table apilada headers={['Especialista', 'Órdenes', 'Ganado', 'Ya pagado', 'Por pagar']}>
        {rows.map((m) => (
          <Tr key={m.merchantId} onClick={() => onElegir(m.merchantId)}>
            <Td className="font-semibold text-on-surface">{m.doctorName}</Td>
            <Td className="tabular-nums">{m.count}</Td>
            <Td className="font-semibold tabular-nums">{formatUsd(m.totalUsd)}</Td>
            <Td className="tabular-nums text-on-surface-variant">{formatUsd(m.paidUsd)}</Td>
            <Td className="tabular-nums">
              {m.pendingUsd > 0 ? (
                formatUsd(m.pendingUsd)
              ) : (
                <span className="text-on-surface-variant">—</span>
              )}
            </Td>
          </Tr>
        ))}
      </Table>
      <p className="mt-3 type-panel-caption text-panel-muted">
        Pulsa un especialista para filtrar las comisiones de sus órdenes.
      </p>
    </>
  )
}

function DetalleItemsComision({
  centerId,
  rango,
  medicoId,
  persona,
  conFicha,
}: {
  centerId: string
  rango: { from: string; to: string }
  medicoId: string | null
  persona: { id: string; nombre: string | null } | null
  conFicha: boolean
}) {
  const items = useQuery({
    queryKey: [
      'center-commission-items',
      centerId,
      rango.from,
      rango.to,
      persona?.id ?? 'yo',
      medicoId,
    ],
    queryFn: () =>
      fetchCenterCommissionItems({
        centerId,
        from: rango.from,
        to: rango.to,
        staffUserId: persona?.id ?? null,
        merchantId: medicoId,
      }),
  })

  return (
    <section className="flex flex-col gap-4">
      {persona && (
        <SectionTitle>Comisiones de {persona.nombre ?? 'esta persona'}</SectionTitle>
      )}

      {items.isLoading && <SkeletonTable rows={5} columns={6} />}

      {items.isError && (
        <ErrorBox title="No pudimos cargar el detalle" detail={describeError(items.error)} />
      )}

      {items.data && items.data.length === 0 && <SinComisiones />}

      {items.data && items.data.length > 0 && (
        <Table
          apilada
          headers={[
            'Fecha',
            '# Orden',
            'Especialista',
            'Concepto',
            'Comisión',
            'Estado',
            {
              label: 'Día de pago',
              info: 'El de la primera mitad de la consulta, 8 días después de la orden. Si ya se pagó, el día de la transferencia.',
            },
          ]}
        >
          {items.data.map((i) => {
            const e = i.status ? ESTADO_DE_COMISION[i.status] : null
            return (
              <Tr key={i.id}>
                <Td className="whitespace-nowrap text-on-surface-variant">
                  {formatDay(i.businessDate)}
                </Td>
                <Td>
                  {conFicha ? (
                    <Link
                      to="/centro/financiamientos/$id"
                      params={{ id: i.chargeId }}
                      className="font-semibold underline-offset-2 hover:underline"
                    >
                      #{i.orderNumber}
                    </Link>
                  ) : (
                    <span className="font-semibold">#{i.orderNumber}</span>
                  )}
                </Td>
                <Td className="font-semibold text-on-surface">{i.doctorName}</Td>
                <Td className="max-w-44 truncate text-on-surface-variant">
                  {i.concept ?? '—'}
                </Td>
                <Td
                  className={`tabular-nums ${
                    i.status === 'revertida'
                      ? 'text-on-surface-variant line-through'
                      : 'font-semibold'
                  }`}
                >
                  {formatUsd(i.amountUsd)}
                </Td>
                <Td>
                  {e ? (
                    <Badge tone={e.tone} icono>
                      {e.texto}
                    </Badge>
                  ) : (
                    <span className="text-on-surface-variant">—</span>
                  )}
                </Td>
                <Td className="whitespace-nowrap text-on-surface-variant">
                  {i.paidOn
                    ? formatDay(i.paidOn)
                    : i.status === 'devengada' && i.payDate
                      ? formatDay(i.payDate)
                      : '—'}
                </Td>
              </Tr>
            )
          })}
        </Table>
      )}
    </section>
  )
}
