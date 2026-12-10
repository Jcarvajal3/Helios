import { useMemo, useState } from 'react'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { FileText, Lock } from 'lucide-react'

import { DescargarVentasCentro } from '@/components/centro/DescargarVentasCentro'
import {
  Badge,
  Button,
  CampoDeRango,
  EmptyState,
  ErrorBox,
  FilterBar,
  Filtro,
  SearchInput,
  SectionTitle,
  Select,
  SkeletonTable,
  Stat,
  StatGrid,
  Table,
  Td,
  Tr,
  claseDeBoton,
  diaOperativo,
  estadoDeConsulta,
  formatDay,
  formatMoneda,
  formatTime,
  formatUsd,
  sumarDias,
} from '@/components/ui'
import {
  LIMITE_ORDENES_CENTRO,
  fetchCenterDoctors,
  fetchCenterTransactions,
  fetchCenterTransactionsSummary,
} from '@/features/centro/api'
import type {
  CenterSummaryByDoctor,
  CenterSummaryByStaff,
  CenterTransaction,
} from '@/features/centro/api'
import { CENTER_ROLE_LABEL, canSeeCenter, useCenter } from '@/features/centro/session'
import type { CenterContext } from '@/features/centro/session'
import {
  EQUIVALENTE_EN_DOLARES,
  ESTADO_DEL_FINANCIAMIENTO,
  formatTotalesPorMoneda,
  hayOtraMoneda,
} from '@/features/merchant/financiamientos'
import type { CuotaDeLaClinica } from '@/features/merchant/financiamientos'
import { COMPROBANTE } from '@/features/merchant/registro'
import { comoDia, comoId } from '@/lib/busqueda'
import { describeError } from '@/lib/supabase'

type CentroOrdenesSearch = { desde?: string; hasta?: string; medico?: string }

export const Route = createFileRoute('/centro/financiamientos')({
  staticData: { title: 'Pagos en cuotas', width: 'wide' },
  validateSearch: (s: Record<string, unknown>): CentroOrdenesSearch => ({
    desde: comoDia(s.desde),
    hasta: comoDia(s.hasta),
    medico: comoId(s.medico),
  }),
  component: CentroFinanciamientosRoute,
})

function CentroFinanciamientosRoute() {
  const center = useCenter()
  if (!center) return null

  if (!canSeeCenter(center, 'financiamientos')) {
    return (
      <EmptyState
        icon={<Lock size={48} />}
        title="Tu cuenta es solo para registrar"
        description="Puedes registrar pagos en cuotas y consultar tus comisiones. El historial de órdenes lo consulta la administración del centro médico."
        action={
          <Link to="/centro/registrar" className={claseDeBoton('tonal', 'md')}>
            Ir a Nuevo pago en cuotas
          </Link>
        }
      />
    )
  }

  return <OrdenesDelCentro center={center} />
}

const ATAJOS: Array<{ label: string; dias: number }> = [
  { label: 'Hoy', dias: 0 },
  { label: '7 días', dias: 6 },
  { label: '30 días', dias: 29 },
]

function OrdenesDelCentro({ center }: { center: CenterContext }) {
  const navigate = useNavigate({ from: '/centro/financiamientos' })
  const search = Route.useSearch()
  const [busqueda, setBusqueda] = useState('')

  const hoy = diaOperativo()
  const rango = {
    from: search.desde ?? sumarDias(hoy, -6),
    to: search.hasta ?? hoy,
  }
  const medicoId = search.medico ?? null
  const alReves = rango.from > rango.to
  const incluyeHoy = rango.to >= hoy
  const esGerente = center.role === 'gerente'

  function cambiarRango(r: { from: string; to: string }) {
    void navigate({
      search: (prev) => ({ ...prev, desde: r.from, hasta: r.to }),
      replace: true,
    })
  }

  function cambiarMedico(id: string) {
    void navigate({
      search: (prev) => ({ ...prev, medico: id === '' ? undefined : id }),
      replace: true,
    })
  }

  const vivo = { refetchInterval: incluyeHoy ? 30_000 : (false as const) }

  const medicosQuery = useQuery({
    queryKey: ['center-doctors', center.medicalCenterId],
    queryFn: () => fetchCenterDoctors(center.medicalCenterId),
  })

  const lista = useQuery({
    queryKey: ['center-transactions', center.medicalCenterId, rango.from, rango.to, medicoId],
    queryFn: () =>
      fetchCenterTransactions({
        centerId: center.medicalCenterId,
        from: rango.from,
        to: rango.to,
        merchantId: medicoId,
      }),
    enabled: !alReves,
    ...vivo,
  })

  const resumen = useQuery({
    queryKey: [
      'center-transactions-summary',
      center.medicalCenterId,
      rango.from,
      rango.to,
      medicoId,
    ],
    queryFn: () =>
      fetchCenterTransactionsSummary({
        centerId: center.medicalCenterId,
        from: rango.from,
        to: rango.to,
        merchantId: medicoId,
      }),
    enabled: !alReves,
    ...vivo,
  })

  const medicos = medicosQuery.data ?? []
  const medicoSeleccionado = medicos.find((m) => m.merchantId === medicoId) ?? null
  const opcionesMedicos = useMemo(
    () => [
      { value: '', label: 'Todos los especialistas' },
      ...medicos.map((m) => ({
        value: m.merchantId,
        label: m.specialty ? `${m.name} · ${m.specialty}` : m.name,
      })),
    ],
    [medicos],
  )

  const filasTodas = lista.data?.rows ?? []
  const filas = useMemo(() => {
    const q = busqueda.trim().toLocaleLowerCase('es')
    if (q === '') return filasTodas
    return filasTodas.filter((f) =>
      `#${f.orderNumber} ${f.patientName ?? ''} ${f.beneficiaryName ?? ''} ${f.doctorName} ${f.concept ?? ''} ${f.registeredBy ?? ''}`
        .toLocaleLowerCase('es')
        .includes(q),
    )
  }, [filasTodas, busqueda])

  const conComision = filas.some((f) => f.staffCommissionUsd !== null)
  const conComprobante = filas.some((f) => f.receipt !== null || f.status !== 'confirmed')
  const estadoCifras = estadoDeConsulta(resumen)
  const conEuros = hayOtraMoneda(resumen.data?.porMoneda ?? [])
  const promedio =
    resumen.data && resumen.data.confirmedCount > 0
      ? resumen.data.totalSaleUsd / resumen.data.confirmedCount
      : 0

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {ATAJOS.map((a) => {
          const valor = { from: sumarDias(hoy, -a.dias), to: hoy }
          const activo = valor.from === rango.from && valor.to === rango.to
          return (
            <Button
              key={a.label}
              variant={activo ? 'tonal' : 'text'}
              size="sm"
              onClick={() => cambiarRango(valor)}
            >
              {a.label}
            </Button>
          )
        })}

        {canSeeCenter(center, 'contabilidad') && (
          <div className="ml-auto">
            <DescargarVentasCentro
              centerId={center.medicalCenterId}
              centerName={center.centerName}
              from={rango.from}
              to={rango.to}
              merchantId={medicoId}
              doctorName={medicoSeleccionado?.name ?? null}
              onRange={cambiarRango}
            />
          </div>
        )}
      </div>

      <FilterBar className="mb-6">
        <Filtro label="Fechas" className="w-full max-w-xs">
          <CampoDeRango
            id="centro-ordenes-fechas"
            rango={rango}
            onChange={cambiarRango}
            maximo={hoy}
            hoy={hoy}
            error={alReves}
          />
        </Filtro>

        <Filtro label="Especialista" className="min-w-60 max-w-sm flex-1">
          <Select
            id="centro-ordenes-medico"
            value={medicoId ?? ''}
            options={opcionesMedicos}
            onChange={cambiarMedico}
          />
        </Filtro>

        <Filtro label="Buscar" className="min-w-52 max-w-xs flex-1">
          <SearchInput
            id="centro-ordenes-buscar"
            value={busqueda}
            onChange={setBusqueda}
            placeholder="Paciente, # orden, concepto…"
          />
        </Filtro>
      </FilterBar>

      {alReves ? (
        <ErrorBox
          title="El rango está al revés"
          detail="La fecha de inicio es posterior a la final."
        />
      ) : (
        <>
          <StatGrid className="mb-3">
            <Stat
              label="Total confirmado"
              value={formatTotalesPorMoneda(
                resumen.data?.porMoneda ?? [],
                resumen.data?.totalSaleUsd ?? 0,
              )}
              hint={
                conEuros
                  ? `≈ ${formatUsd(resumen.data?.totalSaleUsd ?? 0)} en dólares`
                  : 'Monto de consultas sin Comisión Helios'
              }
              info={`La suma de las consultas confirmadas en las fechas elegidas, cada moneda por su lado.${conEuros ? ` ${EQUIVALENTE_EN_DOLARES}` : ''}`}
              estado={estadoCifras}
              onReintentar={() => void resumen.refetch()}
            />
            <Stat
              label="Órdenes confirmadas"
              value={String(resumen.data?.confirmedCount ?? 0)}
              hint={
                resumen.data &&
                (resumen.data.pendingCount > 0 || resumen.data.awaitingDownPaymentCount > 0)
                  ? `${resumen.data.pendingCount + resumen.data.awaitingDownPaymentCount} en espera del paciente`
                  : `${resumen.data?.totalCount ?? 0} en total en el rango`
              }
              estado={estadoCifras}
              onReintentar={() => void resumen.refetch()}
            />
            <Stat
              label="Consulta promedio"
              value={formatUsd(promedio)}
              hint="Total confirmado ÷ órdenes"
              info={conEuros ? EQUIVALENTE_EN_DOLARES : undefined}
              estado={estadoCifras}
              onReintentar={() => void resumen.refetch()}
            />
            <Stat
              label="Comisiones del personal"
              value={formatUsd(resumen.data?.totalCommissionsUsd ?? 0)}
              hint="Por las órdenes confirmadas del rango"
              estado={estadoCifras}
              onReintentar={() => void resumen.refetch()}
            />
          </StatGrid>

          <p className="mb-6 type-panel-caption text-panel-muted">
            {!esGerente && 'Ves solo los pagos en cuotas que registraste tú. '}
            El día de Helios va de medianoche a medianoche, hora de Caracas.
          </p>

          {esGerente && resumen.data && (
            <div className="mb-6 grid gap-6 lg:grid-cols-2">
              {!medicoId && resumen.data.porMedico.length > 0 && (
                <ResumenPorEspecialista
                  filas={resumen.data.porMedico}
                  onElegir={cambiarMedico}
                />
              )}
              {resumen.data.porPersonal.length > 0 && (
                <ResumenPorPersonal filas={resumen.data.porPersonal} />
              )}
            </div>
          )}

          {lista.isLoading && <SkeletonTable rows={8} columns={esGerente ? 9 : 8} />}

          {lista.isError && (
            <ErrorBox
              title="No pudimos cargar los pagos en cuotas"
              detail={describeError(lista.error)}
            />
          )}

          {lista.data?.truncated && (
            <ErrorBox
              title={`Se muestran los ${LIMITE_ORDENES_CENTRO} pagos en cuotas más recientes`}
              detail="El rango tiene más órdenes. Las cifras de arriba sí las cuentan todas; acorta las fechas o filtra por especialista."
            />
          )}

          {lista.data && filasTodas.length === 0 && (
            <EmptyState
              icon={<FileText size={40} />}
              title="Sin pagos en cuotas en estas fechas"
              description={
                esGerente
                  ? 'Prueba a ampliar el rango de fechas o cambiar el especialista.'
                  : 'Aquí aparecen los que registres tú. Prueba a ampliar el rango de fechas.'
              }
            />
          )}

          {lista.data && filasTodas.length > 0 && filas.length === 0 && (
            <EmptyState
              icon={<FileText size={40} />}
              title="Sin coincidencias para esa búsqueda"
              description="Prueba borrando la búsqueda para ver todas las órdenes del rango."
            />
          )}

          {filas.length > 0 && (
            <TarjetasDeOrdenes
              filas={filas}
              esGerente={esGerente}
              onAbrir={(id) =>
                void navigate({ to: '/centro/financiamientos/$id', params: { id } })
              }
            />
          )}

          {filas.length > 0 && (
            <Table
              className="max-sm:hidden"
              headers={[
                'Fecha',
                '# Orden',
                'Especialista',
                'Paciente',
                'Concepto',
                ...(esGerente
                  ? [
                      {
                        label: 'Registró',
                        info: 'La cuenta que registró la orden y gana su comisión.',
                      } as const,
                    ]
                  : []),
                {
                  label: 'Consulta',
                  info: 'Lo que cobra el centro por la consulta, en la moneda en que se registró (dólares o euros). Sin Comisión Helios.',
                },
                ...(conComision
                  ? [
                      {
                        label: 'Comisión',
                        info: 'Lo que gana quien registró la orden. Helios la transfiere junto con la primera mitad de la consulta, a los 8 días.',
                      } as const,
                    ]
                  : []),
                ...(conComprobante
                  ? [
                      {
                        label: 'Estado / Comprobante',
                        info: 'Si al paciente le llegó el correo con sus cuotas o si la orden espera su confirmación o inicial.',
                      } as const,
                    ]
                  : []),
                {
                  label: 'Te pagamos',
                  info: 'El día en que Helios transfiere al centro cada mitad: a los 8 y a los 15 días de la consulta, haya pagado o no el paciente.',
                },
              ]}
            >
              {filas.map((f) => (
                <Tr
                  key={f.id}
                  onClick={() =>
                    void navigate({ to: '/centro/financiamientos/$id', params: { id: f.id } })
                  }
                >
                  <Td className="whitespace-nowrap">
                    {formatDay(f.businessDate)}
                    <span className="block type-panel-caption text-panel-muted">
                      {formatTime(f.confirmedAt)}
                    </span>
                  </Td>
                  <Td className="font-semibold">#{f.orderNumber}</Td>
                  <Td className="font-semibold text-on-surface">{f.doctorName}</Td>
                  <Td>
                    {f.patientName ?? <span className="text-on-surface-variant">Sin nombre</span>}
                    {f.beneficiaryName && (
                      <span className="block type-panel-caption text-panel-muted">
                        Atendido: {f.beneficiaryName}
                      </span>
                    )}
                  </Td>
                  <Td className="max-w-48 truncate text-on-surface-variant">
                    {f.concept ?? '—'}
                  </Td>
                  {esGerente && (
                    <Td>{f.registeredBy ?? <span className="text-on-surface-variant">—</span>}</Td>
                  )}
                  <Td className="font-semibold tabular-nums">
                    {formatMoneda(f.merchantSaleCur, f.moneda)}
                  </Td>
                  {conComision && (
                    <Td className="tabular-nums text-on-surface-variant">
                      {f.staffCommissionUsd === null ? '—' : formatUsd(f.staffCommissionUsd)}
                    </Td>
                  )}
                  {conComprobante && (
                    <Td>
                      {f.status !== 'confirmed' ? (
                        <>
                          <Badge tone={ESTADO_DEL_FINANCIAMIENTO[f.status].tone} icono>
                            {ESTADO_DEL_FINANCIAMIENTO[f.status].texto}
                          </Badge>
                          {f.status === 'awaiting_down_payment' && f.downPaymentDueAt && (
                            <span className="block type-panel-caption text-panel-muted">
                              Hasta las {formatTime(f.downPaymentDueAt)}
                            </span>
                          )}
                        </>
                      ) : f.receipt ? (
                        <Badge tone={COMPROBANTE[f.receipt].tone} icono>
                          {COMPROBANTE[f.receipt].texto}
                        </Badge>
                      ) : (
                        <span className="text-on-surface-variant">—</span>
                      )}
                    </Td>
                  )}
                  <Td className="whitespace-nowrap tabular-nums">
                    <Mitades cuotas={f.cuotas} />
                  </Td>
                </Tr>
              ))}
            </Table>
          )}

          {filas.length > 0 && (
            <p className="mt-4 type-panel-caption leading-5 text-panel-muted">
              Pulsa cualquier orden para ver su detalle y reenviar la confirmación o el comprobante.
              Helios transfiere cada mitad a los 8 y a los 15 días de la consulta,{' '}
              <strong>haya pagado o no el paciente sus cuotas</strong>.
            </p>
          )}
        </>
      )}
    </>
  )
}

function ResumenPorEspecialista({
  filas,
  onElegir,
}: {
  filas: CenterSummaryByDoctor[]
  onElegir: (merchantId: string) => void
}) {
  return (
    <section>
      <SectionTitle className="mb-3">Por especialista</SectionTitle>
      <Table apilada headers={['Especialista', 'Órdenes', 'Total USD']}>
        {filas.map((m) => (
          <Tr key={m.merchantId} onClick={() => onElegir(m.merchantId)}>
            <Td className="font-semibold text-on-surface">{m.doctorName}</Td>
            <Td className="tabular-nums">{m.count}</Td>
            <Td className="font-semibold tabular-nums">
              {formatUsd(m.saleUsd)}
              {m.saleEur > 0 && (
                <span className="block type-panel-caption font-normal text-panel-muted">
                  Incluye {formatMoneda(m.saleEur, 'EUR')}
                </span>
              )}
            </Td>
          </Tr>
        ))}
      </Table>
      <p className="mt-2 type-panel-caption text-panel-muted">
        Pulsa un especialista para filtrar la tabla de abajo.
      </p>
    </section>
  )
}

function ResumenPorPersonal({ filas }: { filas: CenterSummaryByStaff[] }) {
  return (
    <section>
      <SectionTitle className="mb-3">Quién registró</SectionTitle>
      <Table apilada headers={['Persona', 'Órdenes', 'Total USD']}>
        {filas.map((p) => (
          <Tr key={p.userId}>
            <Td>
              <span className="font-semibold text-on-surface">{p.name}</span>
              {p.role && (
                <Badge tone="neutral" className="ml-2 align-middle">
                  {CENTER_ROLE_LABEL[p.role]}
                </Badge>
              )}
            </Td>
            <Td className="tabular-nums">{p.count}</Td>
            <Td className="font-semibold tabular-nums">{formatUsd(p.saleUsd)}</Td>
          </Tr>
        ))}
      </Table>
    </section>
  )
}

function TarjetasDeOrdenes({
  filas,
  esGerente,
  onAbrir,
}: {
  filas: CenterTransaction[]
  esGerente: boolean
  onAbrir: (id: string) => void
}) {
  return (
    <ul className="flex flex-col overflow-hidden rounded-panel-card border border-panel-hairline bg-panel-card sm:hidden">
      {filas.map((f) => (
        <li key={f.id} className="border-b border-panel-hairline last:border-0">
          <button
            type="button"
            onClick={() => onAbrir(f.id)}
            className="flex w-full flex-col gap-1.5 px-4 py-3 text-left transition-colors duration-(--transition-fast) active:bg-panel-raised"
          >
            <span className="flex w-full items-baseline justify-between gap-3">
              <span className="min-w-0 truncate type-panel-body font-semibold text-on-surface">
                {f.patientName ?? 'Sin nombre'}
              </span>
              <span className="shrink-0 type-panel-section tabular-nums text-on-surface">
                {formatMoneda(f.merchantSaleCur, f.moneda)}
              </span>
            </span>

            <span className="type-panel-caption font-semibold text-on-surface-variant">
              {f.doctorName}
            </span>

            <span className="type-panel-caption text-panel-muted">
              #{f.orderNumber} · {formatDay(f.businessDate)} {formatTime(f.confirmedAt)}
              {esGerente && f.registeredBy && ` · ${f.registeredBy}`}
              {f.beneficiaryName && (
                <span className="block">Atendido: {f.beneficiaryName}</span>
              )}
            </span>

            <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {f.status !== 'confirmed' ? (
                <Badge tone={ESTADO_DEL_FINANCIAMIENTO[f.status].tone} icono>
                  {ESTADO_DEL_FINANCIAMIENTO[f.status].texto}
                </Badge>
              ) : f.receipt ? (
                <Badge tone={COMPROBANTE[f.receipt].tone} icono>
                  {COMPROBANTE[f.receipt].texto}
                </Badge>
              ) : (
                <span />
              )}
              <span className="type-panel-caption tabular-nums text-on-surface-variant">
                Te pagamos{' '}
                {f.cuotas
                  .map((c, i) => (c ? `${i + 1}ª ${formatDay(c.paidToMerchantOn)}` : null))
                  .filter(Boolean)
                  .join(' · ') || '—'}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function Mitades({ cuotas }: { cuotas: [CuotaDeLaClinica, CuotaDeLaClinica] }) {
  return (
    <span className="flex flex-col">
      {cuotas.map((c, i) =>
        c ? (
          <span
            key={i}
            title={`La cuota ${i + 1} del paciente vence el ${formatDay(c.dueDate)}. El pago al centro no depende de esa fecha.`}
          >
            <span className="type-panel-caption text-panel-muted">{i + 1}ª </span>
            {formatDay(c.paidToMerchantOn)}
          </span>
        ) : (
          <span key={i} className="text-on-surface-variant">
            —
          </span>
        ),
      )}
    </span>
  )
}
