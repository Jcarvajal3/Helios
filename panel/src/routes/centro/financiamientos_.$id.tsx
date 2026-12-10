import { useEffect } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Lock, Mail, Stethoscope } from 'lucide-react'

import { usePageTitle } from '@/components/layouts/PageAction'
import { ConfirmacionDelPaciente } from '@/components/registrar/ConfirmacionDelPaciente'
import { DesgloseDelServicio } from '@/components/registrar/PlanDePagos'
import { useToast } from '@/components/Toast'
import {
  Badge,
  Button,
  Callout,
  Card,
  DataLabel,
  EmptyState,
  ErrorBox,
  SectionTitle,
  SkeletonList,
  Table,
  Td,
  Tr,
  claseDeBoton,
  formatDateTime,
  formatDay,
  formatMoneda,
  formatTime,
  formatUsd,
} from '@/components/ui'
import { fetchCenterChargeDetail } from '@/features/centro/api'
import type { CenterChargeDetail } from '@/features/centro/api'
import { canSeeCenter, useCenter } from '@/features/centro/session'
import {
  ESTADO_DEL_FINANCIAMIENTO,
  ESTADO_DEL_PAGO,
  llevaPagoALaClinica,
} from '@/features/merchant/financiamientos'
import {
  COMPROBANTE,
  DE_LA_MONEDA,
  diaDeLaSemana,
  esperaAlPaciente,
} from '@/features/merchant/registro'
import type { EstadoDelComprobante } from '@/features/merchant/registro'
import { fetchFinanciamiento, reenviarComprobante } from '@/features/merchant/registroApi'
import { describeError } from '@/lib/supabase'

export const Route = createFileRoute('/centro/financiamientos_/$id')({
  staticData: { title: 'Pago en cuotas' },
  component: CentroOrdenDetalleRoute,
})

function CentroOrdenDetalleRoute() {
  const { id } = Route.useParams()
  const center = useCenter()
  if (!center) return null

  if (!canSeeCenter(center, 'financiamientos')) {
    return (
      <EmptyState
        icon={<Lock size={48} />}
        title="Tu cuenta es solo para registrar"
        description="El detalle de cada orden lo consultan la administración y las secretarias con historial."
        action={
          <Link to="/centro/registrar" className={claseDeBoton('tonal', 'md')}>
            Ir a Nuevo pago en cuotas
          </Link>
        }
      />
    )
  }

  return <FichaOrdenCentro centerId={center.medicalCenterId} chargeId={id} />
}

const CON_RESPUESTA_DEL_PACIENTE: readonly CenterChargeDetail['status'][] = [
  'pending',
  'awaiting_down_payment',
  'declined',
  'expired',
  'anulada_sin_inicial',
]

function FichaOrdenCentro({ centerId, chargeId }: { centerId: string; chargeId: string }) {
  const query = useQuery({
    queryKey: ['center-order', centerId, chargeId],
    queryFn: () => fetchCenterChargeDetail({ centerId, chargeId }),
  })

  usePageTitle(query.data ? `Orden #${query.data.orderNumber}` : null)

  return (
    <>
      <Link
        to="/centro/financiamientos"
        className="mb-4 inline-flex items-center gap-1 type-panel-control text-on-surface-variant hover:text-on-surface max-sm:mb-2 max-sm:min-h-11"
      >
        <ArrowLeft size={14} aria-hidden /> Pagos en cuotas
      </Link>

      {query.isLoading && <SkeletonList rows={3} />}

      {query.isError && (
        <ErrorBox
          title="No pudimos abrir este pago en cuotas"
          detail={describeError(query.error)}
        />
      )}

      {query.data && (
        <div className="flex flex-col gap-6">
          <Resumen f={query.data} />

          {query.data.status === 'confirmed' || query.data.status === 'reverted' ? (
            <Comprobante centerId={centerId} f={query.data} />
          ) : CON_RESPUESTA_DEL_PACIENTE.includes(query.data.status) ? (
            <RespuestaDelPaciente
              centerId={centerId}
              chargeId={query.data.id}
              statusDeLaFicha={query.data.status}
            />
          ) : null}

          {query.data.isGerente &&
            query.data.pagos.length > 0 &&
            llevaPagoALaClinica(query.data.status) && <CuandoTePagamos f={query.data} />}
        </div>
      )}
    </>
  )
}

function RespuestaDelPaciente({
  centerId,
  chargeId,
  statusDeLaFicha,
}: {
  centerId: string
  chargeId: string
  statusDeLaFicha: CenterChargeDetail['status']
}) {
  const queryClient = useQueryClient()
  const orden = useQuery({
    queryKey: ['financiamiento', chargeId],
    queryFn: () => fetchFinanciamiento(chargeId),
    refetchInterval: (q) => (q.state.data && esperaAlPaciente(q.state.data) ? 4_000 : false),
  })

  const status = orden.data?.status
  const enLaFicha = statusDeLaFicha === 'anulada_sin_inicial' ? 'reverted' : statusDeLaFicha
  useEffect(() => {
    if (status !== undefined && status !== enLaFicha) {
      void queryClient.invalidateQueries({ queryKey: ['center-order', centerId, chargeId] })
      void queryClient.invalidateQueries({ queryKey: ['center-transactions'] })
      void queryClient.invalidateQueries({ queryKey: ['center-transactions-summary'] })
    }
  }, [status, enLaFicha, centerId, chargeId, queryClient])

  if (orden.isError) {
    return (
      <ErrorBox
        title="No pudimos ver la respuesta del paciente"
        detail={describeError(orden.error)}
      />
    )
  }
  if (!orden.data) return <SkeletonList rows={1} />

  return (
    <section className="flex flex-col gap-3">
      <SectionTitle>La respuesta del paciente</SectionTitle>
      <ConfirmacionDelPaciente
        financiamiento={orden.data}
        onCambio={(nuevo) => queryClient.setQueryData(['financiamiento', chargeId], nuevo)}
      />
    </section>
  )
}

function Resumen({ f }: { f: CenterChargeDetail }) {
  const estado = ESTADO_DEL_FINANCIAMIENTO[f.status]
  const cuando = f.confirmedAt ?? f.createdAt

  return (
    <Card variant="hero" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={estado.tone} icono>
          {estado.texto}
        </Badge>
        {f.isTest && <Badge tone="neutral">Prueba</Badge>}
        <span className="type-panel-caption text-panel-muted">Orden #{f.orderNumber}</span>
        {f.doctorName && (
          <Badge tone="neutral" icono={Stethoscope}>
            {f.doctorName}
          </Badge>
        )}
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <DataLabel>{f.concept ?? 'Consulta'} · lo que cobra el centro</DataLabel>
          <p className="mt-1 type-panel-hero tabular-nums text-on-surface">
            {formatMoneda(f.merchantSaleCur, f.moneda)}
          </p>
          <p className="mt-1 type-panel-body text-on-surface">
            {f.patientName ?? <span className="text-on-surface-variant">Sin nombre</span>}
          </p>
          {f.beneficiaryName && (
            <p className="type-panel-body text-on-surface-variant">
              Paciente atendido: {f.beneficiaryName}
            </p>
          )}
        </div>

        <div className="sm:text-right">
          <p className="type-panel-body text-on-surface">
            {f.businessDate ? formatDay(f.businessDate) : '—'} · {formatTime(cuando)}
          </p>
          <p className="type-panel-caption text-panel-muted">
            {f.doctorName ?? 'Especialista'}
            {f.registeredBy && ` · registró ${f.registeredBy}`}
          </p>
        </div>
      </div>

      <DesgloseDelServicio
        base={f.merchantSaleCur}
        feePct={f.feePct}
        fee={f.feeCur}
        feeVat={f.feeVatCur}
        moneda={f.moneda}
        concepto={f.concept}
        conInicial={f.downPaymentPct > 0}
      />

      {f.staffCommissionUsd !== null && (
        <div className="flex items-baseline justify-between gap-4 rounded-panel-card bg-panel-raised px-4 py-3 type-panel-body">
          <span className="text-on-surface-variant">
            Comisión de {f.commissionStaffName ?? f.registeredBy ?? 'quien lo registró'}
            <span className="block type-panel-caption text-panel-muted">
              Se transfiere al centro junto con la primera mitad de la consulta, a los 8 días,
              aparte del monto de la consulta.
            </span>
          </span>
          <span className="tabular-nums text-on-surface">{formatUsd(f.staffCommissionUsd)}</span>
        </div>
      )}

      {f.voidReason && (
        <p className="rounded-panel-control bg-panel-control p-3 type-panel-body italic text-on-surface-variant">
          {f.voidReason}
        </p>
      )}
    </Card>
  )
}

const FRASE_DE_LA_FICHA: Record<EstadoDelComprobante | 'desconocido', string> = {
  pendiente: 'El comprobante está en la cola de envío.',
  enviado: 'El comprobante se envió al correo del paciente.',
  entregado: 'El comprobante llegó al correo del paciente.',
  rebotado: 'El comprobante no llegó: el correo rebotó.',
  sin_configurar:
    'El envío de correos de Helios todavía no está configurado: el comprobante saldrá en cuanto lo esté.',
  sin_enviar: 'El comprobante sale en cuanto el paciente acepte.',
  desconocido: 'Sin datos del comprobante.',
}

function Comprobante({ centerId, f }: { centerId: string; f: CenterChargeDetail }) {
  const avisar = useToast()
  const queryClient = useQueryClient()

  const reenvio = useMutation({
    mutationFn: () => reenviarComprobante(f.id),
    onSuccess: (r) => {
      avisar(`Comprobante reenviado${r.emailEnmascarado ? ` a ${r.emailEnmascarado}` : ''}`)
      void queryClient.invalidateQueries({ queryKey: ['center-order', centerId, f.id] })
      void queryClient.invalidateQueries({ queryKey: ['center-transactions'] })
    },
  })

  const estado = f.receipt?.status ?? null
  const puedeReenviar = f.status === 'confirmed' && estado !== 'sin_configurar'

  return (
    <section className="flex flex-col gap-3">
      <SectionTitle>Comprobante del paciente</SectionTitle>

      {estado === 'rebotado' && (
        <Callout tone="error" titulo="El correo del paciente no es válido">
          El comprobante rebotó: el paciente no lo recibió. Pídele un correo que funcione y avisa
          a Helios para corregirlo; después reenvíalo desde aquí.
        </Callout>
      )}

      <Card className="flex flex-wrap items-center gap-3">
        <Mail size={20} aria-hidden className="shrink-0 text-on-surface-variant" />
        <div className="min-w-0 flex-1 basis-60">
          <p className="type-panel-body text-on-surface">
            {FRASE_DE_LA_FICHA[estado ?? 'desconocido']}
          </p>
          {f.receipt?.sentAt && (
            <p className="type-panel-caption text-panel-muted">
              Enviado el {formatDateTime(f.receipt.sentAt)}
              {f.receipt.lastEvent && ` · último aviso del correo: ${f.receipt.lastEvent}`}
            </p>
          )}
        </div>
        {estado && (
          <Badge tone={COMPROBANTE[estado].tone} icono>
            {COMPROBANTE[estado].texto}
          </Badge>
        )}
        {puedeReenviar && (
          <Button
            size="sm"
            variant="tonal"
            disabled={reenvio.isPending}
            onClick={() => reenvio.mutate()}
          >
            {reenvio.isPending ? 'Reenviando…' : 'Reenviar comprobante'}
          </Button>
        )}
      </Card>

      {reenvio.isError && (
        <ErrorBox
          title="No se pudo reenviar el comprobante"
          detail={describeError(reenvio.error)}
        />
      )}
    </section>
  )
}

function CuandoTePagamos({ f }: { f: CenterChargeDetail }) {
  return (
    <section>
      <SectionTitle className="mb-3">Cuándo te pagamos</SectionTitle>
      {f.status === 'awaiting_down_payment' && (
        <Callout tone="warning" titulo="Cuando la orden quede activa" className="mb-3">
          Estas fechas valen en cuanto el paciente pague su inicial. Si no la paga a tiempo, la
          orden se anula y no hay pago por ella.
        </Callout>
      )}
      <Table
        apilada
        headers={[
          'Mitad',
          'Te pagamos el',
          'Vence la cuota del paciente',
          'Importe',
          'Transferencia',
        ]}
      >
        {f.pagos.map((p, i) => {
          const estado = p.status ? ESTADO_DEL_PAGO[p.status] : null
          return (
            <Tr key={`${p.sequence ?? i}-${p.dueDate}`}>
              <Td className="whitespace-nowrap">{p.sequence ?? i + 1} de 2</Td>
              <Td className="whitespace-nowrap font-semibold">
                {diaDeLaSemana(p.paidToMerchantOn)} {formatDay(p.paidToMerchantOn)}
              </Td>
              <Td className="whitespace-nowrap text-on-surface-variant">
                {formatDay(p.dueDate)}
              </Td>
              <Td className="whitespace-nowrap tabular-nums">
                {p.amountCur === null ? (
                  <span className="text-on-surface-variant">Se calcula antes de pagarte</span>
                ) : (
                  <>
                    {formatMoneda(p.amountCur, p.moneda)}
                    {p.status === 'partial' && p.paidCur !== null && (
                      <span className="block type-panel-caption text-panel-muted">
                        {formatMoneda(p.paidCur, p.moneda)} transferidos
                      </span>
                    )}
                  </>
                )}
              </Td>
              <Td>
                {estado ? (
                  <Badge tone={estado.tone}>{estado.texto}</Badge>
                ) : (
                  <span className="text-on-surface-variant">—</span>
                )}
              </Td>
            </Tr>
          )
        })}
      </Table>
      <p className="mt-4 type-panel-caption leading-5 text-panel-muted">
        Helios transfiere al centro cada mitad a los 8 y a los 15 días de la consulta,{' '}
        <strong>haya pagado o no el paciente</strong>: cobrarle es cosa de Helios. El pago se
        liquida en bolívares a la tasa BCV {DE_LA_MONEDA[f.moneda]}.
      </p>
    </section>
  )
}
