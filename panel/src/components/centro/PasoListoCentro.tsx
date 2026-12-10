import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, FilePlus2, Hourglass, Mail, MessageCircle, Stethoscope, XCircle } from 'lucide-react'

import { BotonConFoco } from '@/components/registrar/Campo'
import { ConfirmacionDelPaciente } from '@/components/registrar/ConfirmacionDelPaciente'
import { DesgloseDelServicio, PlanDePagos } from '@/components/registrar/PlanDePagos'
import { useToast } from '@/components/Toast'
import {
  Badge,
  Button,
  Callout,
  Card,
  DataLabel,
  ErrorBox,
  Tecla,
  claseDeBoton,
  formatMoneda,
} from '@/components/ui'
import {
  COMPROBANTE,
  esperaAlPaciente,
  esperaLaInicial,
  fraseDelComprobante,
  seAnuloSinInicial,
  tieneInicial,
} from '@/features/merchant/registro'
import type { EstadoDelComprobante, Financiamiento } from '@/features/merchant/registro'
import { fetchFinanciamiento, reenviarComprobante } from '@/features/merchant/registroApi'
import { describeError } from '@/lib/supabase'

/**
 * Paso 5 del alta para el panel del centro médico: muestra el especialista
 * asignado, el estado de confirmación/comprobante, enlaza a
 * `/centro/financiamientos/$id` e invalida las listas del centro.
 */
export function PasoListoCentro({
  financiamiento,
  especialistaNombre,
  coincide,
  conFicha,
  onOtro,
  onRegistrarElQueQueria,
}: {
  financiamiento: Financiamiento
  especialistaNombre: string
  coincide: boolean
  conFicha: boolean
  onOtro: () => void
  onRegistrarElQueQueria: () => void
}) {
  const avisar = useToast()
  const queryClient = useQueryClient()
  const otroRef = useRef<HTMLButtonElement>(null)

  const actual = useQuery({
    queryKey: ['financiamiento', financiamiento.id],
    queryFn: () => fetchFinanciamiento(financiamiento.id),
    initialData: financiamiento,
    refetchInterval: (q) => (q.state.data && esperaAlPaciente(q.state.data) ? 4_000 : false),
    refetchIntervalInBackground: true,
  })
  const f = actual.data
  const conInicial = tieneInicial(f.cuotas)
  const anulada = seAnuloSinInicial(f)

  const [comprobante, setComprobante] = useState<{
    estado: EstadoDelComprobante | null
    correo: string | null
  }>({ estado: f.receipt, correo: f.emailEnmascarado })

  const statusAnterior = useRef(f.status)
  useEffect(() => {
    if (f.status === statusAnterior.current) return
    statusAnterior.current = f.status
    setComprobante({ estado: f.receipt, correo: f.emailEnmascarado })
    if (f.status === 'confirmed') {
      avisar(
        conInicial
          ? 'El paciente pagó su inicial: pago en cuotas confirmado'
          : 'El paciente aceptó: pago en cuotas confirmado',
      )
    }
    if (f.status === 'awaiting_down_payment') {
      avisar('El paciente aceptó: falta que pague su inicial')
    }
    if (seAnuloSinInicial(f)) {
      avisar('La orden se anuló: el paciente no pagó la inicial a tiempo')
    }
    void queryClient.invalidateQueries({ queryKey: ['center-transactions'] })
    void queryClient.invalidateQueries({ queryKey: ['center-transactions-summary'] })
    void queryClient.invalidateQueries({ queryKey: ['center-doctors'] })
    void queryClient.invalidateQueries({ queryKey: ['center-commissions'] })
  }, [f, conInicial, avisar, queryClient])

  useEffect(() => {
    otroRef.current?.focus()
  }, [])

  const reenvio = useMutation({
    mutationFn: () => reenviarComprobante(financiamiento.id),
    onSuccess: (r) => {
      const correo = r.emailEnmascarado ?? comprobante.correo
      setComprobante({ estado: r.status ?? 'pendiente', correo })
      avisar(`Comprobante reenviado${correo ? ` a ${correo}` : ''}`)
    },
  })

  const estado = comprobante.estado
  const confirmado = f.status === 'confirmed'
  const esperandoInicial = esperaLaInicial(f)
  const titulo = confirmado
    ? conInicial
      ? `Orden #${f.orderNumber} activa`
      : `Orden #${f.orderNumber} registrada`
    : f.status === 'pending'
      ? `Orden #${f.orderNumber} enviada al paciente`
      : esperandoInicial
        ? `Orden #${f.orderNumber}: esperando la inicial`
        : anulada
          ? `Orden #${f.orderNumber} anulada`
          : f.status === 'expired'
            ? `Orden #${f.orderNumber} vencida`
            : `Orden #${f.orderNumber} no confirmada`
  const Icono = confirmado
    ? CircleCheck
    : f.status === 'pending'
      ? MessageCircle
      : esperandoInicial
        ? Hourglass
        : XCircle
  const colorDelIcono = confirmado
    ? 'text-success'
    : f.status === 'pending' || esperandoInicial
      ? 'text-on-surface-variant'
      : 'text-error'

  return (
    <div className="flex flex-col gap-5">
      {!coincide && (
        <Callout
          tone="warning"
          titulo="Esto es un pago en cuotas que ya estaba registrado"
          accion={
            <Button size="sm" variant="tonal" onClick={onRegistrarElQueQueria}>
              Registrar el que querías
            </Button>
          }
        >
          La conexión falló en un intento anterior y esa orden sí se había registrado: es esta.
          No se creó una nueva con los datos que acabas de confirmar.
        </Callout>
      )}

      <Card variant="hero" className="flex flex-col gap-5">
        <div className="flex items-start gap-3">
          <Icono size={28} aria-hidden className={`mt-1 shrink-0 ${colorDelIcono}`} />
          <div className="min-w-0">
            <p role="status" className="type-panel-page text-on-surface">
              {titulo}
            </p>
            <p className="mt-1 type-panel-body text-on-surface-variant">
              {f.patientName ?? 'Paciente'}
              {f.documentoEnmascarado && ` · ${f.documentoEnmascarado}`}
              {f.beneficiaryName && ` · atendido: ${f.beneficiaryName}`}
            </p>
            <p className="mt-1 inline-flex items-center gap-1.5 type-panel-caption font-semibold text-on-surface-variant">
              <Stethoscope size={13} aria-hidden />
              {especialistaNombre}
            </p>
          </div>
        </div>

        <div>
          <DataLabel>{f.concept ?? 'Consulta'} · lo que cobra el centro</DataLabel>
          <p className="mt-1 type-panel-hero tabular-nums text-on-surface">
            {formatMoneda(f.merchantSaleCur, f.moneda)}
          </p>
        </div>

        {f.cuotas.length > 0 && (
          <div>
            <DataLabel className="mb-2">
              {conInicial ? 'La inicial y las cuotas del paciente' : 'Las cuotas del paciente'}
            </DataLabel>
            <PlanDePagos cuotas={f.cuotas} moneda={f.moneda} />
          </div>
        )}

        <DesgloseDelServicio
          base={f.merchantSaleCur}
          feePct={f.feePct}
          fee={f.feeCur}
          feeVat={f.feeVatCur}
          moneda={f.moneda}
          concepto={f.concept}
          conInicial={conInicial}
        />

        <ConfirmacionDelPaciente
          financiamiento={f}
          onCambio={(nuevo) => queryClient.setQueryData(['financiamiento', f.id], nuevo)}
        />

        {confirmado && (
          <div className="flex flex-wrap items-center gap-3 rounded-panel-card bg-panel-raised p-4">
            <Mail size={20} aria-hidden className="shrink-0 text-on-surface-variant" />
            <p className="min-w-0 flex-1 basis-60 type-panel-body text-on-surface">
              {fraseDelComprobante(estado, comprobante.correo, conInicial)}
            </p>
            {estado && (
              <Badge tone={COMPROBANTE[estado].tone} icono>
                {COMPROBANTE[estado].texto}
              </Badge>
            )}
            <Button
              size="sm"
              variant="tonal"
              disabled={reenvio.isPending || estado === 'sin_configurar'}
              onClick={() => reenvio.mutate()}
            >
              {reenvio.isPending ? 'Reenviando…' : 'Reenviar comprobante'}
            </Button>
          </div>
        )}

        {reenvio.isError && (
          <ErrorBox title="No se pudo reenviar el comprobante" detail={describeError(reenvio.error)} />
        )}
      </Card>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
        <BotonConFoco botonRef={otroRef} onClick={onOtro}>
          <FilePlus2 size={16} aria-hidden />
          Registrar otro
          <Tecla enBoton>Enter</Tecla>
        </BotonConFoco>
        {conFicha && (
          <Link
            to="/centro/financiamientos/$id"
            params={{ id: f.id }}
            className={claseDeBoton('text', 'md')}
          >
            Ver la orden
          </Link>
        )}
      </div>
    </div>
  )
}
