import { useMemo, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, ChevronDown, ChevronRight, Landmark } from 'lucide-react'

import { DataTable, ENLACE_EN_CELDA } from '@/components/DataTable'
import type { Column } from '@/components/DataTable'
import { EstadoBadge } from '@/components/admin/EstadoBadge'
import { AdjuntarComprobante } from '@/components/admin/caja/AdjuntarComprobante'
import { columnasDeTransferencias, totalTransferido } from '@/components/admin/caja/columnasTransferencias'
import { SeccionSinLeer } from '@/components/admin/directorio/SeccionSinLeer'
import { CabeceraDeFicha, MarcoDeFicha, ResumenDeFicha, VolverA } from '@/components/admin/ficha'
import { DatosParaCopiar } from '@/components/admin/ficha-local/CuentaDePago'
import { Modal } from '@/components/overlays'
import { useToast } from '@/components/Toast'
import {
  Badge,
  Button,
  Callout,
  Card,
  ConfirmDialog,
  EmptyState,
  IconoDeArea,
  InfoDot,
  Input,
  Seccion,
  Select,
  SkeletonList,
  claseDeBoton,
  formatDay,
  formatMoneda,
  formatUsd,
  formatVes,
  hoyCaracas,
} from '@/components/ui'
import type { Moneda } from '@/components/ui'
import { formatTasa } from '@/features/admin/ajustesReglas'
import { fetchMerchantPayouts } from '@/features/admin/api'
import type { AdelantoDeMitad } from '@/features/admin/api'
import { partirPorMotivo } from '@/features/admin/clinicas/clinicas'
import type { ConsultasYComisiones, CuentaDePagoDeClinica } from '@/features/admin/clinicas/clinicas'
import { fetchFxHistory } from '@/features/admin/fx'
import {
  METODOS_DE_PAGO,
  MOTIVO_DE_LIQUIDACION,
  bolivaresDelPago,
  medioConReferencia,
  monedasDe,
  montoDelPago,
  nombreDelMedio,
  partesPorMoneda,
  tasaDelDia,
} from '@/features/admin/liquidaciones'
import type { LineaAPagar, PayoutMethod } from '@/features/admin/liquidaciones'
import {
  consultaPagosCentro,
  reportCenterPayout,
  uploadCenterPayoutReceipt,
} from '@/features/admin/pagosCentros'
import type {
  DetallePagosCentro,
  EspecialistaDelCentroEnPagos,
  LiquidacionDelCentro,
} from '@/features/admin/pagosCentros'
import { SOLO_SUPER_ADMIN, useIsSuperAdmin } from '@/features/admin/role'
import { csvDinero } from '@/lib/csv'
import { formatoMontoEditable, leerMonto } from '@/lib/montos'
import { describeError } from '@/lib/supabase'

const SALDADA = 0.005
const LINEAS_VISIBLES = 12
const EN_BOLIVARES: readonly PayoutMethod[] = ['pago_movil', 'transferencia']
const DIAS_DE_TASAS = 60
const DE_LA_MONEDA: Record<Moneda, string> = { USD: 'del dólar', EUR: 'del euro' }
const TASA_DE: Record<Moneda, string> = { USD: 'tasa del dólar', EUR: 'tasa del euro' }

type Grupo = {
  runDate: string
  lineas: LiquidacionDelCentro[]
  pendienteUsd: number
  atrasado: boolean
  esteCierre: boolean
}

/**
 * Página de pagos consolidados de un centro médico.
 * ══════════════════════════════════════════════════════════════════════════
 *
 * Muestra la deuda agrupada de todos los especialistas del centro, su cuenta
 * bancaria compartida, el desglose por especialista, las liquidaciones
 * pendientes seleccionables, las mitades por vencer (adelantos) y el modal
 * para registrar una única transferencia consolidada.
 */
export function PaginaPagosCentro({
  centerId,
  cierre,
}: {
  centerId: string
  cierre: string | null
}) {
  const navigate = useNavigate()
  const detalle = useQuery(consultaPagosCentro(centerId))

  const d = detalle.data
  const outlook = d?.outlook
  const futuro = outlook ? Math.max(0, outlook.totalPendingUsd - outlook.nextRunUsd) : 0
  const atrasado = outlook?.overdueUsd ?? 0
  const proximo = outlook?.proximoPago ?? null

  return (
    <>
      <VolverA link={{ to: '/admin/pagos-clinicas', search: cierre ? { cierre } : {} }}>
        Pagos a clínicas
      </VolverA>

      {detalle.isPending && <SkeletonList rows={4} />}

      {detalle.isError && (
        <SeccionSinLeer
          titulo="No se pudieron cargar los pagos del centro médico"
          error={detalle.error}
          onReintentar={() => void detalle.refetch()}
        />
      )}

      {d && outlook && (
        <MarcoDeFicha
          cabecera={
            <CabeceraDeFicha
              identidad={<IconoDeArea icon={Building2} tamano="md" />}
              nombre={
                <Link to="/admin/centros/$id" params={{ id: d.center.id }} className="hover:underline">
                  {d.center.name}
                </Link>
              }
              insignias={
                <>
                  <Badge tone="brand">
                    Centro · {d.doctors.length} {d.doctors.length === 1 ? 'especialista' : 'especialistas'}
                  </Badge>
                  {d.center.status !== 'active' && <EstadoBadge tipo="local" valor={d.center.status} />}
                  {d.center.isTest && <Badge>Prueba</Badge>}
                </>
              }
              datos={[d.center.taxId ?? 'Sin RIF', d.center.city]}
              acciones={
                <Link
                  to="/admin/centros/$id"
                  params={{ id: d.center.id }}
                  className={`whitespace-nowrap ${claseDeBoton('tonal', 'sm')}`}
                >
                  Ver ficha del centro
                </Link>
              }
            >
              {d.center.isTest && (
                <p className="type-panel-caption text-panel-muted">
                  Es un centro médico de prueba: su deuda es real, pero no suma en las cifras globales.
                </p>
              )}
            </CabeceraDeFicha>
          }
          carril={
            <>
              <ResumenDeFicha
                titulo="Lo que se le debe"
                cifras={[
                  {
                    label: 'Sale hoy (con lo atrasado)',
                    info: 'Suma de las liquidaciones que toca pagar hoy a los especialistas del centro, más lo atrasado de días anteriores.',
                    value: formatUsd(outlook.nextRunUsd),
                    hint:
                      outlook.desgloseHoy && outlook.desgloseHoy.comisionesUsd > 0.005
                        ? `Consultas ${formatUsd(outlook.desgloseHoy.consultasUsd)} + Comisiones ${formatUsd(outlook.desgloseHoy.comisionesUsd)}`
                        : undefined,
                  },
                  {
                    label: 'De eso, de días anteriores',
                    info: 'Liquidaciones vencidas ayer o antes que siguen sin transferirse. Ya va dentro de «Sale hoy».',
                    value: formatUsd(atrasado),
                    senal: atrasado > 0.005 ? { tone: 'error', texto: 'Atrasado' } : undefined,
                    hint: outlook.oldestDueDate ? `Desde el ${formatDay(outlook.oldestDueDate)}` : undefined,
                  },
                  {
                    label: proximo ? `Próximo pago (${formatDay(proximo.fecha)})` : 'Próximo pago',
                    info: 'Siguiente día después de hoy con pagos previstos para el centro.',
                    value: proximo ? formatUsd(proximo.usd) : '—',
                    hint: proximo
                      ? proximo.comisionesUsd > 0.005
                        ? `Consultas ${formatUsd(proximo.consultasUsd)} + Comisiones ${formatUsd(proximo.comisionesUsd)}`
                        : `Consultas ${formatUsd(proximo.consultasUsd)}`
                      : 'No hay nada más adelante',
                  },
                  {
                    label: 'Por pagar en los próximos días',
                    info: 'Lo pendiente después del pago de hoy, incluyendo mitades por vencer.',
                    value: formatUsd(futuro),
                  },
                ]}
              />

              <Card as="section" className="flex flex-col gap-3">
                <h2 className="type-panel-label text-on-surface-variant">Cuenta de pago del centro</h2>
                {d.payoutAccount ? (
                  <DatosParaCopiar cuenta={d.payoutAccount} />
                ) : (
                  <Callout
                    tone="warning"
                    titulo="Sin cuenta de pago"
                    accion={
                      <Link
                        to="/admin/centros/$id"
                        params={{ id: d.center.id }}
                        className={`whitespace-nowrap ${claseDeBoton('tonal', 'sm')}`}
                      >
                        Cargar cuenta
                      </Link>
                    }
                  >
                    Configura la cuenta compartida en la ficha del centro antes de transferir.
                  </Callout>
                )}
              </Card>
            </>
          }
        >
          <ContenidoPagosCentro
            detalle={d}
            cierre={cierre}
            onVerTodos={() =>
              void navigate({ to: '/admin/pagos-clinicas/centro/$id', params: { id: centerId }, search: {} })
            }
          />
          <TransferenciasDelCentro centerId={centerId} centerName={d.center.name} />
        </MarcoDeFicha>
      )}
    </>
  )
}

function ContenidoPagosCentro({
  detalle,
  cierre,
  onVerTodos,
}: {
  detalle: DetallePagosCentro
  cierre: string | null
  onVerTodos: () => void
}) {
  const [abiertos, setAbiertos] = useState<Set<string> | null>(null)
  const [completos, setCompletos] = useState<Set<string>>(new Set())
  const [tocado, setTocado] = useState<Set<string> | null>(null)
  const [modalAbierto, setModalAbierto] = useState(false)

  const pendientesFiltradas = useMemo(
    () =>
      detalle.settlements.filter((s) => (cierre ? s.runDate === cierre : s.pendingUsd > SALDADA)),
    [detalle.settlements, cierre],
  )

  const porVencerFiltradas = useMemo(
    () => detalle.upcoming.filter((u) => (cierre ? u.runDate === cierre : true)),
    [detalle.upcoming, cierre],
  )

  const todasMarcables = useMemo(
    () => [
      ...pendientesFiltradas.filter((s) => s.pendingUsd > SALDADA),
      ...porVencerFiltradas.filter((u) => Boolean(u.chargeId)),
    ],
    [pendientesFiltradas, porVencerFiltradas],
  )

  const nextRunDate = detalle.outlook.nextRunDate || null

  const gruposPendientes = useMemo<Grupo[]>(() => {
    const porDia = new Map<string, LiquidacionDelCentro[]>()
    for (const s of pendientesFiltradas) {
      porDia.set(s.runDate, [...(porDia.get(s.runDate) ?? []), s])
    }
    return [...porDia.entries()]
      .map(([runDate, delDia]) => ({
        runDate,
        lineas: delDia,
        pendienteUsd: delDia.reduce((sum, s) => sum + s.pendingUsd, 0),
        atrasado: nextRunDate ? runDate < nextRunDate : false,
        esteCierre: nextRunDate ? runDate === nextRunDate : delDia.every((s) => s.inNextRun),
      }))
      .sort((a, b) => a.runDate.localeCompare(b.runDate))
  }, [pendientesFiltradas, nextRunDate])

  // Por defecto se marcan las liquidaciones atrasadas y las de hoy (nunca los adelantos).
  const porDefecto = useMemo(
    () =>
      new Set(
        gruposPendientes
          .filter((g) => g.atrasado || g.esteCierre)
          .flatMap((g) => g.lineas.filter((s) => s.pendingUsd > SALDADA).map((s) => s.id)),
      ),
    [gruposPendientes],
  )

  const marcadas = tocado ?? porDefecto

  const lineasMarcadas = todasMarcables.filter((s) => marcadas.has(s.id))
  const totalMarcado = lineasMarcadas.reduce((sum, s) => sum + s.pendingUsd, 0)
  const totalVesHoyMarcado =
    lineasMarcadas.length > 0 && lineasMarcadas.every((s) => s.pendingVesHoy !== null)
      ? Math.round(lineasMarcadas.reduce((sum, s) => sum + (s.pendingVesHoy ?? 0), 0) * 100) / 100
      : null
  const desgloseMarcado = partirPorMotivo(
    lineasMarcadas.map((s) => ({ reason: s.reason, amountUsd: s.pendingUsd })),
  )
  const idsMarcados = lineasMarcadas.filter((s) => !s.porVencer).map((s) => s.id)
  const adelantos: AdelantoDeMitad[] = lineasMarcadas.flatMap((s) =>
    s.porVencer && s.chargeId ? [{ chargeId: s.chargeId, dueDate: s.dueDate }] : [],
  )
  const especialistasMarcados = new Set(lineasMarcadas.map((s) => s.merchantId)).size

  function alternar(ids: string[], marcar: boolean) {
    const siguiente = new Set(marcadas)
    for (const id of ids) {
      if (marcar) siguiente.add(id)
      else siguiente.delete(id)
    }
    setTocado(siguiente)
  }

  function alternarAbierto(runDate: string, abiertoAhora: boolean) {
    setAbiertos((prev) => {
      const siguiente = new Set(prev ?? (abiertoAhora ? [runDate] : []))
      if (siguiente.has(runDate)) siguiente.delete(runDate)
      else siguiente.add(runDate)
      return siguiente
    })
  }

  return (
    <div className="flex flex-col gap-6">
      {detalle.saldoAFavorTotalUsd > SALDADA && (
        <Callout tone="success" titulo={`Saldo a favor acumulado: ${formatUsd(detalle.saldoAFavorTotalUsd)}`}>
          Hay excedentes de transferencias anteriores asignados a especialistas del centro; la base los descuenta
          automáticamente de sus próximas liquidaciones.
        </Callout>
      )}

      {cierre && (
        <Callout
          tone="info"
          titulo={`Solo el pago del ${formatDay(cierre)}`}
          accion={
            <Button variant="tonal" size="sm" onClick={onVerTodos}>
              Ver todo lo que se le debe
            </Button>
          }
        >
          Se muestran únicamente las liquidaciones y próximas mitades correspondientes a ese día de pago.
        </Callout>
      )}

      {/* 1. Desglose por especialista */}
      <Seccion
        titulo="Desglose por especialista"
        info="Saldo devengado, mitades por vencer y saldo a favor de cada especialista del centro médico."
      >
        {detalle.doctors.length === 0 ? (
          <p className="type-panel-body text-on-surface-variant">
            Este centro médico todavía no tiene especialistas asignados.
          </p>
        ) : (
          <DataTable
            rows={detalle.doctors}
            rowKey={(d) => d.merchantId}
            columns={COLUMNAS_ESPECIALISTAS}
            noun={['especialista', 'especialistas']}
            summary={`${formatUsd(detalle.outlook.totalPendingUsd)} pendientes entre ${detalle.doctors.length} ${
              detalle.doctors.length === 1 ? 'especialista' : 'especialistas'
            }`}
            exportar={{ archivo: `desglose-pagos-${detalle.center.name}` }}
          />
        )}
      </Seccion>

      {/* 2. Liquidaciones pendientes */}
      <Seccion
        titulo="Liquidaciones pendientes"
        info="Agrupadas por día de pago. Vienen marcadas las atrasadas y las de hoy; cada fila indica el especialista, el número de orden y sus montos en USD, EUR y Bs."
        controles={
          <span className="type-panel-caption text-panel-muted">
            {gruposPendientes.length} {gruposPendientes.length === 1 ? 'día' : 'días'} · {pendientesFiltradas.length}{' '}
            {pendientesFiltradas.length === 1 ? 'liquidación' : 'liquidaciones'}
          </span>
        }
      >
        {gruposPendientes.length === 0 ? (
          <EmptyState
            icon={<Landmark size={36} />}
            title={cierre ? 'Sin liquidaciones pendientes en este cierre' : 'No hay liquidaciones devengadas pendientes'}
            description={
              porVencerFiltradas.length > 0
                ? 'Abajo aparecen las próximas mitades por vencer, por si necesitas adelantar alguna.'
                : 'No queda ninguna liquidación abierta para los especialistas de este centro.'
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            {gruposPendientes.map((grupo) => {
              const idsGrupo = grupo.lineas.filter((s) => s.pendingUsd > SALDADA).map((s) => s.id)
              const marcadasGrupo = idsGrupo.filter((id) => marcadas.has(id)).length
              const todas = idsGrupo.length > 0 && marcadasGrupo === idsGrupo.length
              const algunas = marcadasGrupo > 0 && !todas
              const abierto =
                abiertos === null
                  ? grupo.runDate === cierre || gruposPendientes.length <= 2
                  : abiertos.has(grupo.runDate)
              const completo = completos.has(grupo.runDate)
              const visibles = completo ? grupo.lineas : grupo.lineas.slice(0, LINEAS_VISIBLES)
              const ocultas = grupo.lineas.length - visibles.length

              return (
                <div
                  key={grupo.runDate}
                  className="overflow-hidden rounded-panel-card border border-panel-hairline bg-panel-card"
                >
                  <div className="flex items-center gap-3 p-3">
                    <input
                      type="checkbox"
                      checked={todas}
                      disabled={idsGrupo.length === 0}
                      ref={(el) => {
                        if (el) el.indeterminate = algunas
                      }}
                      onChange={() => alternar(idsGrupo, !todas)}
                      aria-label={`Marcar el pago del ${formatDay(grupo.runDate)}`}
                      className="size-4 shrink-0 accent-on-surface disabled:opacity-30"
                    />
                    <button
                      type="button"
                      onClick={() => alternarAbierto(grupo.runDate, abierto)}
                      aria-expanded={abierto}
                      className="flex flex-1 items-center gap-3 text-left"
                    >
                      {abierto ? (
                        <ChevronDown size={16} className="shrink-0 text-on-surface-variant" aria-hidden />
                      ) : (
                        <ChevronRight size={16} className="shrink-0 text-on-surface-variant" aria-hidden />
                      )}
                      <span className="flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="type-panel-body font-semibold text-on-surface">
                            Pago del {formatDay(grupo.runDate)}
                          </span>
                          <EstadoDelGrupo grupo={grupo} />
                        </span>
                        <span className="block type-panel-caption text-on-surface-variant">
                          {grupo.lineas.length} {grupo.lineas.length === 1 ? 'liquidación' : 'liquidaciones'}
                          {algunas && ` · ${marcadasGrupo} marcadas`}
                        </span>
                      </span>
                      <span className="shrink-0 type-panel-section tabular-nums text-on-surface">
                        {formatUsd(grupo.pendienteUsd)}
                      </span>
                    </button>
                  </div>

                  {abierto && (
                    <div className="flex flex-col gap-1 border-t border-panel-hairline px-3 pb-3 pt-2">
                      {visibles.map((s) => (
                        <FilaLiquidacionCentro
                          key={s.id}
                          item={s}
                          checked={marcadas.has(s.id)}
                          onToggle={() => alternar([s.id], !marcadas.has(s.id))}
                        />
                      ))}
                      {ocultas > 0 && (
                        <Button
                          variant="text"
                          size="sm"
                          onClick={() => setCompletos((prev) => new Set(prev).add(grupo.runDate))}
                        >
                          Ver las {ocultas} restantes
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </Seccion>

      {/* 3. Próximas mitades por vencer (adelantos) */}
      {porVencerFiltradas.length > 0 && (
        <Seccion
          titulo="Próximas mitades por vencer (adelantos)"
          info="Mitades de consultas cuya fecha de pago aún no llega. Nunca vienen marcadas por defecto; si marcas alguna, se crea y se paga por adelantado dentro de esta misma transferencia consolidada."
          controles={
            <span className="type-panel-caption text-panel-muted">
              {porVencerFiltradas.length} {porVencerFiltradas.length === 1 ? 'mitad' : 'mitades'} ·{' '}
              {formatUsd(porVencerFiltradas.reduce((s, u) => s + u.pendingUsd, 0))}
            </span>
          }
        >
          <div className="flex flex-col gap-1 rounded-panel-card border border-panel-hairline bg-panel-card p-3">
            {porVencerFiltradas.map((u) => (
              <FilaLiquidacionCentro
                key={u.id}
                item={u}
                checked={marcadas.has(u.id)}
                onToggle={() => alternar([u.id], !marcadas.has(u.id))}
              />
            ))}
          </div>
        </Seccion>
      )}

      {/* 4. Barra de acción para abrir el modal de transferencia consolidada */}
      {todasMarcables.length > 0 && (
        <Card as="section" className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="type-panel-body font-semibold text-on-surface">
              {lineasMarcadas.length}{' '}
              {lineasMarcadas.length === 1 ? 'liquidación marcada' : 'liquidaciones marcadas'}
              {adelantos.length > 0 && ` (${adelantos.length} por adelantado)`}
              {especialistasMarcados > 0 &&
                ` · ${especialistasMarcados} ${especialistasMarcados === 1 ? 'especialista' : 'especialistas'}`}
            </p>
            <p className="type-panel-caption text-on-surface-variant">
              Total seleccionado: <strong className="text-on-surface">{formatUsd(totalMarcado)}</strong>
              {totalVesHoyMarcado !== null && ` (${formatVes(totalVesHoyMarcado)} a BCV de hoy)`}
              {desgloseMarcado.comisionesUsd > 0.005 &&
                ` · Consultas ${formatUsd(desgloseMarcado.consultasUsd)} + Comisiones ${formatUsd(desgloseMarcado.comisionesUsd)}`}
            </p>
          </div>
          <Button
            size="md"
            disabled={lineasMarcadas.length === 0}
            motivoApagado={lineasMarcadas.length === 0 ? 'Marca al menos una liquidación o adelanto.' : undefined}
            onClick={() => setModalAbierto(true)}
          >
            Registrar transferencia consolidada
          </Button>
        </Card>
      )}

      {modalAbierto && (
        <ModalRegistrarTransferenciaCentro
          centerId={detalle.center.id}
          centerName={detalle.center.name}
          payoutAccount={detalle.payoutAccount}
          settlementIds={idsMarcados}
          adelantos={adelantos}
          lineas={lineasMarcadas}
          especialistasCount={especialistasMarcados}
          totalUsd={totalMarcado}
          desglose={desgloseMarcado}
          onClose={() => setModalAbierto(false)}
          onRegistrado={() => {
            setTocado(null)
            setModalAbierto(false)
          }}
        />
      )}
    </div>
  )
}

function EstadoDelGrupo({ grupo }: { grupo: Grupo }) {
  if (grupo.pendienteUsd <= SALDADA) {
    return (
      <Badge tone="success" icono>
        Saldado
      </Badge>
    )
  }
  if (grupo.atrasado) {
    return (
      <Badge tone="error" icono>
        Atrasado
      </Badge>
    )
  }
  if (grupo.esteCierre) {
    return (
      <Badge tone="warning" icono>
        Toca pagar
      </Badge>
    )
  }
  return <Badge>Por llegar</Badge>
}

function FilaLiquidacionCentro({
  item,
  checked,
  onToggle,
}: {
  item: LiquidacionDelCentro
  checked: boolean
  onToggle: () => void
}) {
  const aMedias = !item.porVencer && item.paidUsd > SALDADA
  const bloqueada = item.porVencer ? !item.chargeId : item.pendingUsd <= SALDADA

  return (
    <label
      className={`flex items-start gap-3 rounded-panel-control px-2 py-2 ${
        bloqueada ? '' : 'cursor-pointer hover:bg-panel-raised'
      }`}
    >
      <input
        type="checkbox"
        checked={!bloqueada && checked}
        disabled={bloqueada}
        onChange={onToggle}
        className="mt-1 size-4 shrink-0 accent-on-surface disabled:opacity-30"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 type-panel-body text-on-surface">
          <span className="font-semibold">{item.doctorName}</span>
          <span className="text-on-surface-variant">·</span>
          <span>{MOTIVO_DE_LIQUIDACION[item.reason]}</span>
          {item.orderNumber != null && (
            <span className="text-on-surface-variant">· orden #{item.orderNumber}</span>
          )}
          {item.staffName && (
            <span className="type-panel-caption text-on-surface-variant">({item.staffName})</span>
          )}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 type-panel-caption text-on-surface-variant">
          <Badge tone={item.currency === 'EUR' ? 'brand' : 'neutral'}>
            {item.currency === 'EUR' ? 'Tasa euro' : 'Tasa dólar'}
          </Badge>
          <span>se devenga el {formatDay(item.dueDate)}</span>
          {item.tasaHoy !== null && (
            <>
              <span aria-hidden>·</span>
              <span>
                {TASA_DE[item.currency]} hoy {formatTasa(item.tasaHoy, item.currency)}
              </span>
            </>
          )}
          {item.cuotaDelPaciente && (
            <>
              <span aria-hidden>·</span>
              <span>
                {item.cuotaDelPaciente.pagadas === 0
                  ? 'Paciente: aún no paga su cuota'
                  : `Paciente: pagó${item.cuotaDelPaciente.pagoEl ? ` el ${formatDay(item.cuotaDelPaciente.pagoEl)}` : ''}`}
              </span>
            </>
          )}
        </span>
      </span>

      <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {aMedias && <Badge>A medias</Badge>}
        {item.porVencer && <Badge>Toca el {formatDay(item.runDate)}</Badge>}
        {item.porVencer && checked && <Badge tone="warning">Por adelantado</Badge>}
        <span className="text-right">
          <span className="block font-semibold tabular-nums text-on-surface">
            {formatUsd(item.pendingUsd)}
          </span>
          {aMedias && (
            <span className="block type-panel-caption tabular-nums text-on-surface-variant">
              de {formatUsd(item.amountUsd)}
            </span>
          )}
          {item.currency === 'EUR' && (
            <span className="block type-panel-caption tabular-nums text-on-surface-variant">
              {formatMoneda(item.pendingCur, 'EUR')}
            </span>
          )}
          {item.pendingVesHoy !== null && (
            <span className="block type-panel-caption tabular-nums text-on-surface-variant">
              {formatVes(item.pendingVesHoy)}
            </span>
          )}
        </span>
      </span>
    </label>
  )
}

function ModalRegistrarTransferenciaCentro({
  centerId,
  centerName,
  payoutAccount,
  settlementIds,
  adelantos,
  lineas,
  especialistasCount,
  totalUsd,
  desglose,
  onClose,
  onRegistrado,
}: {
  centerId: string
  centerName: string
  payoutAccount: CuentaDePagoDeClinica | null
  settlementIds: string[]
  adelantos: AdelantoDeMitad[]
  lineas: LineaAPagar[]
  especialistasCount: number
  totalUsd: number
  desglose: ConsultasYComisiones
  onClose: () => void
  onRegistrado: () => void
}) {
  const queryClient = useQueryClient()
  const isSuperAdmin = useIsSuperAdmin()
  const avisar = useToast()

  const [metodo, setMetodo] = useState<PayoutMethod>('transferencia')
  const [referencia, setReferencia] = useState('')
  const [importe, setImporte] = useState('')
  const [fecha, setFecha] = useState(hoyCaracas())
  const [tasa, setTasa] = useState('')
  const [bolivares, setBolivares] = useState('')
  const [comprobante, setComprobante] = useState<File | null>(null)
  const [confirmando, setConfirmando] = useState(false)

  const conBolivares = EN_BOLIVARES.includes(metodo)
  const monedas = monedasDe(lineas)
  const mezcla = monedas.length > 1
  const unica: Moneda | null = monedas.length === 1 ? (monedas[0] ?? null) : null
  const hayEuros = monedas.includes('EUR')

  const tasasDolar = useQuery({
    queryKey: ['fx-history', 'USD', DIAS_DE_TASAS],
    queryFn: () => fetchFxHistory(DIAS_DE_TASAS, 'USD'),
    enabled: conBolivares,
    staleTime: 5 * 60_000,
  })
  const tasasEuro = useQuery({
    queryKey: ['fx-history', 'EUR', DIAS_DE_TASAS],
    queryFn: () => fetchFxHistory(DIAS_DE_TASAS, 'EUR'),
    enabled: conBolivares && hayEuros,
    staleTime: 5 * 60_000,
  })

  const tasaBcv: Record<Moneda, number | null> = {
    USD: tasasDolar.data ? tasaDelDia(tasasDolar.data, fecha) : null,
    EUR: tasasEuro.data ? tasaDelDia(tasasEuro.data, fecha) : null,
  }
  const tasaBcvDeLaUnica = unica === null ? null : tasaBcv[unica]
  const tasaEscrita = mezcla || tasa.trim() === '' ? null : leerMonto(tasa)
  const tasaIlegible = !mezcla && tasa.trim() !== '' && tasaEscrita === null
  const tasasUsadas: Record<Moneda, number | null> =
    unica !== null && tasaEscrita !== null ? { ...tasaBcv, [unica]: tasaEscrita } : tasaBcv
  const bolivaresEscritos = bolivares.trim() === '' ? null : leerMonto(bolivares)
  const bolivaresIlegibles = bolivares.trim() !== '' && bolivaresEscritos === null

  const vesDeHoy =
    fecha === hoyCaracas() && tasaEscrita === null && lineas.every((l) => l.pendingVesHoy != null)
      ? Math.round(lineas.reduce((s, l) => s + (l.pendingVesHoy ?? 0), 0) * 100) / 100
      : null
  const bolivaresDelTotal = bolivaresDelPago(lineas, totalUsd, tasasUsadas) ?? vesDeHoy
  const tasaDolar = unica === 'USD' && tasaEscrita !== null ? tasaEscrita : tasaBcv.USD

  const dolaresEscritos = importe.trim() === '' ? null : (leerMonto(importe) ?? NaN)
  const monto = montoDelPago({
    totalUsd,
    dolaresEscritos,
    bolivaresEscritos: conBolivares && !bolivaresIlegibles ? bolivaresEscritos : null,
    bolivaresDelTotal,
    tasaDolar,
  })
  const importeValido = Number.isFinite(monto.dolares) && monto.dolares > 0
  const dolares = importeValido ? monto.dolares : totalUsd
  const parcial = importeValido && monto.diferencia === 'de_menos'
  const deMas = importeValido && monto.diferencia === 'de_mas'
  const partes = partesPorMoneda(lineas, dolares)
  if (deMas) partes.USD = Math.round((partes.USD + monto.diferenciaUsd) * 100) / 100
  const bolivaresPorDefecto =
    bolivaresDelPago(lineas, dolares, tasasUsadas) ?? (monto.diferencia === 'exacto' ? vesDeHoy : null)
  const cuantas = settlementIds.length + adelantos.length

  const referenciaOk = !medioConReferencia(metodo) || referencia.trim().length > 0
  const fechaOk = fecha !== '' && fecha <= hoyCaracas()

  const bloqueo = !isSuperAdmin
    ? SOLO_SUPER_ADMIN
    : cuantas === 0
      ? 'Marca al menos una liquidación.'
      : !referenciaOk
        ? 'Falta la referencia de la transferencia.'
        : !importeValido
          ? 'El monto tiene que ser una cifra mayor que cero.'
          : !fechaOk
            ? 'La fecha de salida no puede ser futura.'
            : conBolivares && (tasaIlegible || bolivaresIlegibles)
              ? `${tasaIlegible ? 'La tasa' : 'El monto en bolívares'} no es una cifra válida. Escríbela como 1.250,50.`
              : undefined

  const mutation = useMutation({
    mutationFn: async (motivo: string) => {
      const receiptPath = comprobante
        ? await uploadCenterPayoutReceipt({ centerId, file: comprobante })
        : undefined

      return reportCenterPayout({
        centerId,
        settlementIds,
        adelantos,
        method: metodo,
        reference: referencia.trim() || undefined,
        note: motivo,
        amountUsd: monto.amountUsd,
        paidOn: fecha || undefined,
        amountVes: conBolivares ? (bolivaresEscritos ?? undefined) : undefined,
        fxRate: conBolivares && !mezcla ? (tasaEscrita ?? undefined) : undefined,
        receiptPath,
      })
    },
    onSuccess: (r) => {
      setConfirmando(false)
      const saldo = r.saldoUsd ?? (deMas ? monto.diferenciaUsd : 0)
      avisar(
        `Transferencia consolidada registrada: ${formatUsd(r.amountUsd)} a ${centerName} (${r.doctorsCount} ${
          r.doctorsCount === 1 ? 'especialista' : 'especialistas'
        })${saldo > 0.005 ? `. Saldo a favor restante: ${formatUsd(saldo)}` : ''}`,
      )
      for (const clave of [
        'center-payables-detail',
        'center-payout',
        'merchant-payables',
        'settlements',
        'merchant-payouts',
        'settlement-runs',
        'run-payables',
        'admin-overview',
        'admin-cash',
        'admin-forecast',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [clave] })
      }
      onRegistrado()
    },
  })

  const errorDeTasas = tasasDolar.isError || tasasEuro.isError
  const lasPartes = hayEuros
    ? monedas
        .filter((m) => partes[m] > 0)
        .map((m) => `${formatMoneda(partes[m], m)} a la tasa ${DE_LA_MONEDA[m]}`)
        .join(' y ')
    : null

  return (
    <Modal title="Registrar transferencia consolidada" onClose={onClose} width="lg">
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-1.5">
          <p className="type-panel-body text-on-surface-variant">
            Registra una sola transferencia a <strong className="text-on-surface">{centerName}</strong>; la base
            genera los asientos contables y pagos hijos por cada especialista incluido.
          </p>
          <InfoDot
            title="Transferencia consolidada"
            what="Crea una fila en center_payouts y sus pagos hijos por especialista en merchant_payouts, repartiendo FIFO de la liquidación más antigua a la más nueva y enviando un único correo consolidado a los administradores del centro."
          />
        </div>

        {payoutAccount && (
          <div className="rounded-panel-control border border-panel-hairline p-4">
            <p className="mb-2 type-panel-label text-on-surface-variant">Cuenta de pago del centro</p>
            <DatosParaCopiar cuenta={payoutAccount} />
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-3">
          <Select
            id={`centro-medio-${centerId}`}
            label="Medio"
            value={metodo}
            options={METODOS_DE_PAGO}
            onChange={setMetodo}
          />
          <Input
            id={`centro-ref-${centerId}`}
            label={medioConReferencia(metodo) ? 'Referencia' : 'Referencia (opcional)'}
            value={referencia}
            onChange={setReferencia}
            placeholder="Últimos dígitos o identificador"
          />
          <Input
            id={`centro-fecha-${centerId}`}
            label="Salió del banco el"
            type="date"
            value={fecha}
            max={hoyCaracas()}
            onChange={setFecha}
            error={!fechaOk}
          />
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <Input
            id={`centro-importe-${centerId}`}
            label="Monto transferido en dólares"
            value={importe}
            onChange={setImporte}
            inputMode="decimal"
            placeholder={formatoMontoEditable(totalUsd)}
            error={!importeValido}
            hint={
              monto.origen === 'de_los_bolivares' && importeValido
                ? `Equivale a ${formatUsd(monto.dolares)} por los bolívares escritos${
                    tasaDolar !== null ? `, a ${formatTasa(tasaDolar)}` : ''
                  }.`
                : monto.sinTasaParaDerivar
                  ? 'Sin tasa del dólar de ese día: si difiere de lo marcado, escribe los dólares.'
                  : 'Vacío, es lo marcado. Puede ser más o menos.'
            }
          />
          {conBolivares && (
            <>
              {unica !== null ? (
                <Input
                  id={`centro-tasa-${centerId}`}
                  label={`Tasa ${DE_LA_MONEDA[unica]} (Bs/${unica === 'EUR' ? '€' : '$'})`}
                  value={tasa}
                  onChange={setTasa}
                  inputMode="decimal"
                  placeholder={
                    tasaBcvDeLaUnica === null
                      ? `Tasa BCV ${DE_LA_MONEDA[unica]}`
                      : formatoMontoEditable(tasaBcvDeLaUnica)
                  }
                  error={tasaIlegible}
                  hint={
                    errorDeTasas
                      ? 'No se pudo leer la BCV; la pondrá el servidor.'
                      : `Vacía, va la BCV ${DE_LA_MONEDA[unica]} del ${formatDay(fecha)}.`
                  }
                />
              ) : (
                <p className="self-center type-panel-caption text-on-surface-variant">
                  Hay dólares y euros: cada parte va a su tasa BCV del {formatDay(fecha)}. Si el banco usó otra,
                  escribe solo el total en bolívares.
                </p>
              )}
              <Input
                id={`centro-ves-${centerId}`}
                label="Monto en bolívares"
                value={bolivares}
                onChange={setBolivares}
                inputMode="decimal"
                placeholder={
                  bolivaresPorDefecto === null ? 'Según la tasa' : formatoMontoEditable(bolivaresPorDefecto)
                }
                error={bolivaresIlegibles}
                hint={lasPartes ? `${lasPartes}.` : undefined}
              />
            </>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <AdjuntarComprobante id={`centro-comp-${centerId}`} file={comprobante} onChange={setComprobante} />
        </div>

        {adelantos.length > 0 && (
          <Callout
            tone="info"
            titulo={adelantos.length === 1 ? 'Lleva un adelanto' : `Lleva ${adelantos.length} adelantos`}
          >
            Las mitades por vencer marcadas se crearán y saldarán dentro de esta transferencia consolidada.
          </Callout>
        )}

        {parcial && (
          <Callout tone="warning" titulo={`Pagas ${formatUsd(monto.diferenciaUsd)} de menos`}>
            Se reparte FIFO entre las liquidaciones marcadas; lo que falte seguirá abierto para el próximo pago.
          </Callout>
        )}

        {deMas && (
          <Callout tone="warning" titulo={`Pagas ${formatUsd(monto.diferenciaUsd)} de más`}>
            El excedente se asigna como saldo a favor dentro del centro médico y se descuenta automáticamente en las
            próximas liquidaciones.
          </Callout>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4 rounded-panel-control bg-panel-raised p-4">
          <span className="type-panel-body text-on-surface-variant">
            {cuantas} {cuantas === 1 ? 'liquidación' : 'liquidaciones'} · {especialistasCount}{' '}
            {especialistasCount === 1 ? 'especialista' : 'especialistas'}
            {adelantos.length > 0 && ` (${adelantos.length} por adelantado)`}
            {desglose.comisionesUsd > 0.005 && (
              <span className="block type-panel-caption">
                Consultas {formatUsd(desglose.consultasUsd)} + Comisiones {formatUsd(desglose.comisionesUsd)}
              </span>
            )}
          </span>
          <span className="text-right">
            <span className="block type-panel-figure text-on-surface">{formatUsd(dolares)}</span>
            {conBolivares && (bolivaresEscritos ?? bolivaresPorDefecto) !== null && (
              <span className="block type-panel-caption tabular-nums text-on-surface-variant">
                {formatVes(bolivaresEscritos ?? bolivaresPorDefecto ?? 0)}
              </span>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button size="md" variant="text" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            size="md"
            disabled={bloqueo !== undefined}
            motivoApagado={bloqueo}
            onClick={() => setConfirmando(true)}
          >
            Registrar pago consolidado de {formatUsd(dolares)}
          </Button>
        </div>

        {confirmando && (
          <ConfirmDialog
            title="Registrar transferencia consolidada"
            summary={`Vas a registrar una transferencia consolidada de ${formatUsd(dolares)} a ${centerName} por ${nombreDelMedio(metodo)}${
              referencia.trim() ? `, referencia ${referencia.trim()}` : ''
            }, salida del banco el ${formatDay(fecha)}.`}
            detail={
              <p className="type-panel-body text-on-surface-variant">
                Cubre {cuantas} {cuantas === 1 ? 'liquidación' : 'liquidaciones'} de {especialistasCount}{' '}
                {especialistasCount === 1 ? 'especialista' : 'especialistas'} y genera un asiento contable por cada
                especialista incluido. Se enviará un solo aviso consolidado a los administradores del centro.
              </p>
            }
            nivel="sensible"
            reasonLabel="Motivo"
            reasonPlaceholder="Pago consolidado del día al centro médico"
            confirmLabel={`Registrar ${formatUsd(dolares)}`}
            busy={mutation.isPending}
            error={mutation.isError ? describeError(mutation.error) : undefined}
            onConfirm={(motivo) => mutation.mutate(motivo)}
            onClose={() => {
              setConfirmando(false)
              mutation.reset()
            }}
          />
        )}
      </div>
    </Modal>
  )
}

const COLUMNAS_TRANSFERENCIAS_CENTRO = columnasDeTransferencias({ conLocal: false })

function TransferenciasDelCentro({ centerId, centerName }: { centerId: string; centerName: string }) {
  const navigate = useNavigate()
  const payouts = useQuery({
    queryKey: ['merchant-payouts', 'center-history', centerId],
    queryFn: () => fetchMerchantPayouts({ limit: 200 }),
  })

  const delCentro = useMemo(
    () => (payouts.data ?? []).filter((p) => p.entityType === 'center' && p.medicalCenterId === centerId),
    [payouts.data, centerId],
  )

  return (
    <Seccion
      titulo="Transferencias consolidadas hechas"
      info="Histórico de transferencias consolidadas registradas para este centro médico. Pulsa una fila para ver el desglose por especialista y el comprobante."
    >
      {payouts.isPending && <SkeletonList rows={3} />}
      {payouts.isError && (
        <SeccionSinLeer
          titulo="No se pudo cargar el histórico del centro"
          error={payouts.error}
          onReintentar={() => void payouts.refetch()}
        />
      )}
      {payouts.data && delCentro.length === 0 && (
        <EmptyState
          icon={<Landmark size={36} />}
          title="Todavía no hay transferencias consolidadas"
          description="Cada transferencia consolidada registrada para este centro aparece aquí."
        />
      )}
      {delCentro.length > 0 && (
        <DataTable
          rows={delCentro}
          rowKey={(p) => p.id}
          columns={COLUMNAS_TRANSFERENCIAS_CENTRO}
          noun={['transferencia', 'transferencias']}
          summary={`${formatUsd(totalTransferido(delCentro))} transferidos`}
          exportar={{ archivo: `transferencias-centro-${centerName}` }}
          onRowClick={(p) =>
            void navigate({
              to: '/admin/pagos-clinicas/pago-centro/$id',
              params: { id: p.centerPayoutId ?? p.id },
              search: { origen: 'centro' },
            })
          }
        />
      )}
    </Seccion>
  )
}

const COLUMNAS_ESPECIALISTAS: Array<Column<EspecialistaDelCentroEnPagos>> = [
  {
    key: 'especialista',
    header: 'Especialista',
    identity: true,
    sort: (d) => d.doctorName,
    csv: (d) => d.doctorName,
    cell: (d) => (
      <span className="block">
        <span className="flex flex-wrap items-center gap-2">
          <Link to="/admin/clinicas/$id" params={{ id: d.merchantId }} className={ENLACE_EN_CELDA}>
            {d.doctorName}
          </Link>
          {d.status !== 'active' && <EstadoBadge tipo="local" valor={d.status} />}
          {d.isTest && <Badge tone="neutral">Prueba</Badge>}
        </span>
        {d.specialty && <span className="type-panel-caption text-on-surface-variant">{d.specialty}</span>}
      </span>
    ),
  },
  {
    key: 'devengado',
    header: 'Devengado',
    type: 'number',
    sort: (d) => d.accruedUsd,
    sortDir: 'desc',
    csv: (d) => csvDinero(d.accruedUsd),
    cell: (d) => (
      <span className="block text-right">
        <span className={d.accruedUsd > SALDADA ? 'font-semibold' : 'text-on-surface-variant'}>
          {formatUsd(d.accruedUsd)}
        </span>
        {d.pendingCount > 0 && (
          <span className="block type-panel-caption text-on-surface-variant">
            {d.pendingCount} {d.pendingCount === 1 ? 'liquidación' : 'liquidaciones'}
          </span>
        )}
      </span>
    ),
  },
  {
    key: 'por-vencer',
    header: 'Por vencer',
    type: 'number',
    sort: (d) => d.upcomingUsd,
    sortDir: 'desc',
    csv: (d) => csvDinero(d.upcomingUsd),
    cell: (d) => <span className="text-on-surface-variant">{formatUsd(d.upcomingUsd)}</span>,
  },
  {
    key: 'total',
    header: 'Total pendiente',
    type: 'number',
    sort: (d) => d.totalPendingUsd,
    sortDir: 'desc',
    csv: (d) => csvDinero(d.totalPendingUsd),
    cell: (d) => (
      <span className={d.totalPendingUsd > SALDADA ? 'font-semibold' : 'text-on-surface-variant'}>
        {formatUsd(d.totalPendingUsd)}
      </span>
    ),
  },
  {
    key: 'saldo',
    header: 'Saldo a favor',
    type: 'number',
    sort: (d) => d.saldoAFavorUsd,
    sortDir: 'desc',
    csv: (d) => csvDinero(d.saldoAFavorUsd),
    cell: (d) =>
      d.saldoAFavorUsd > SALDADA ? (
        <span className="font-semibold text-success">{formatUsd(d.saldoAFavorUsd)}</span>
      ) : (
        <span className="text-on-surface-variant">—</span>
      ),
  },
]
