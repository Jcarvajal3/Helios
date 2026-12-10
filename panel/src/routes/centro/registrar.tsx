import { useEffect, useMemo, useState } from 'react'
import { createFileRoute, useBlocker, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RotateCcw, Stethoscope } from 'lucide-react'

import { PasoListoCentro } from '@/components/centro/PasoListoCentro'
import { SelectorDeEspecialista } from '@/components/centro/SelectorDeEspecialista'
import { PageAction } from '@/components/layouts/PageAction'
import { PasoCedula } from '@/components/registrar/PasoCedula'
import { PasoConfirmar } from '@/components/registrar/PasoConfirmar'
import { PasoDatos } from '@/components/registrar/PasoDatos'
import { PasoMonto } from '@/components/registrar/PasoMonto'
import { Pasos } from '@/components/registrar/Pasos'
import {
  Button,
  Callout,
  ConfirmDialog,
  EmptyState,
  ErrorBox,
  SkeletonList,
  formatMoneda,
  hoyCaracas,
} from '@/components/ui'
import type { Moneda } from '@/components/ui'
import { fetchCenterDoctors } from '@/features/centro/api'
import type { CenterDoctor } from '@/features/centro/api'
import { canSeeCenter, useCenter } from '@/features/centro/session'
import type { CenterContext } from '@/features/centro/session'
import { claveDelAlta, estrenarClaveDelAlta } from '@/features/merchant/claveDelAlta'
import {
  PACIENTE_VACIO,
  cedulaLegible,
  cedulaParaEnviar,
  correoLimpio,
  hayDatosDePaciente,
  limpio,
  pacienteParaEnviar,
  problemaDeCedula,
} from '@/features/merchant/paciente'
import type { BorradorPaciente, CampoDePaciente, Nacionalidad } from '@/features/merchant/paciente'
import {
  CONCEPTO_SUGERIDO,
  coincideConLoPedido,
  leerMontoDeConsulta,
  limitesEnMoneda,
  maximoParaFinanciar,
  tasaBcvDe,
} from '@/features/merchant/registro'
import type { Elegibilidad, Financiamiento, PasoDelAlta } from '@/features/merchant/registro'
import {
  consultarCedula,
  fetchConfirmacionRequerida,
  fetchTasasDeHoy,
  registrarFinanciamiento,
} from '@/features/merchant/registroApi'
import { comoId } from '@/lib/busqueda'
import { describeError } from '@/lib/supabase'

type RegistrarCentroSearch = { medico?: string }

export const Route = createFileRoute('/centro/registrar')({
  staticData: { title: 'Nuevo pago en cuotas' },
  validateSearch: (s: Record<string, unknown>): RegistrarCentroSearch => ({
    medico: comoId(s.medico),
  }),
  component: RegistrarCentroRoute,
})

function RegistrarCentroRoute() {
  const center = useCenter()
  if (!center) return null
  return <RegistrarCentro center={center} />
}

type Paso = PasoDelAlta | 'listo'

/** La consulta de cédula queda atada al especialista y a la cédula exacta. */
type Consulta = { merchantId: string; documento: string; elegibilidad: Elegibilidad }

type Resultado = { financiamiento: Financiamiento; especialistaNombre: string; coincide: boolean }

function claveUltimoMedico(centerId: string): string {
  return `helios:centro-ultimo-medico:${centerId}`
}

function leerUltimoMedico(centerId: string): string | null {
  try {
    return window.sessionStorage.getItem(claveUltimoMedico(centerId))
  } catch {
    return null
  }
}

function guardarUltimoMedico(centerId: string, merchantId: string): void {
  try {
    window.sessionStorage.setItem(claveUltimoMedico(centerId), merchantId)
  } catch {
    // Modo privado o almacenamiento bloqueado: sigue funcionando sin recordar.
  }
}

/**
 * NUEVO PAGO EN CUOTAS DESDE EL CENTRO MÉDICO:
 *
 *   0. Especialista → elige el especialista activo del centro.
 *   1. Cédula       → `helios_patient_eligibility` contra ese especialista.
 *   2. Datos        → solo si el paciente es nuevo.
 *   3. Monto        → USD o EUR, concepto y paciente atendido.
 *   4. Confirmar    → `preview_patient_charge` y envío / confirmación.
 *   5. Listo        → `create_patient_charge` con el `merchantId` y sede del especialista.
 */
function RegistrarCentro({ center }: { center: CenterContext }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate({ from: '/centro/registrar' })
  const search = Route.useSearch()

  const medicosQuery = useQuery({
    queryKey: ['center-doctors', center.medicalCenterId],
    queryFn: () => fetchCenterDoctors(center.medicalCenterId),
  })

  const medicosActivos = useMemo(
    () => (medicosQuery.data ?? []).filter((m) => m.status === 'active'),
    [medicosQuery.data],
  )

  const [medicoId, setMedicoId] = useState<string | null>(() => search.medico ?? null)

  // Sincroniza `?medico=` o recupera el último especialista usado (o el único activo).
  useEffect(() => {
    if (medicosActivos.length === 0) return

    if (search.medico && medicosActivos.some((m) => m.merchantId === search.medico)) {
      setMedicoId(search.medico)
      guardarUltimoMedico(center.medicalCenterId, search.medico)
      return
    }

    if (medicoId && medicosActivos.some((m) => m.merchantId === medicoId)) return

    const recordado = leerUltimoMedico(center.medicalCenterId)
    if (recordado && medicosActivos.some((m) => m.merchantId === recordado)) {
      setMedicoId(recordado)
      return
    }

    if (medicosActivos.length === 1) {
      setMedicoId(medicosActivos[0].merchantId)
      guardarUltimoMedico(center.medicalCenterId, medicosActivos[0].merchantId)
    }
  }, [search.medico, medicosActivos, medicoId, center.medicalCenterId])

  const medicoActivo: CenterDoctor | null =
    medicosActivos.find((m) => m.merchantId === medicoId) ?? null

  const [paso, setPaso] = useState<Paso>('cedula')
  const [nacionalidad, setNacionalidad] = useState<Nacionalidad>('V')
  const [numero, setNumero] = useState('')
  const [consulta, setConsulta] = useState<Consulta | null>(null)
  const [intentado, setIntentado] = useState(false)
  const [noCoincide, setNoCoincide] = useState(false)
  const [paciente, setPaciente] = useState<BorradorPaciente>(PACIENTE_VACIO)
  const [moneda, setMoneda] = useState<Moneda>('USD')
  const [monto, setMonto] = useState('')
  const [concepto, setConcepto] = useState(CONCEPTO_SUGERIDO)
  const [beneficiario, setBeneficiario] = useState('')
  const [resultado, setResultado] = useState<Resultado | null>(null)

  const confirmacion = useQuery({
    queryKey: ['confirmacion-requerida'],
    queryFn: fetchConfirmacionRequerida,
    staleTime: 5 * 60_000,
  })

  const tasas = useQuery({
    queryKey: ['tasas-de-hoy'],
    queryFn: fetchTasasDeHoy,
    staleTime: 5 * 60_000,
  })

  const [hoy] = useState(hoyCaracas)

  useEffect(() => {
    claveDelAlta()
  }, [])

  const documento = cedulaParaEnviar(nacionalidad, numero)
  // La elegibilidad solo vale para el mismo especialista y la misma cédula.
  const elegibilidad =
    medicoActivo &&
    consulta &&
    consulta.merchantId === medicoActivo.merchantId &&
    consulta.documento === documento
      ? consulta.elegibilidad
      : null
  const esNuevo = elegibilidad?.estado === 'nuevo'
  const minimoUsd =
    elegibilidad && elegibilidad.estado !== 'no_disponible' ? elegibilidad.minChargeUsd : 0
  const maximoUsd = elegibilidad ? maximoParaFinanciar(elegibilidad) : null
  const limites = limitesEnMoneda(
    { minimo: minimoUsd, maximo: maximoUsd },
    moneda,
    tasas.data?.usdPorEuro ?? null,
  )
  const lecturaMonto = limites
    ? leerMontoDeConsulta(monto, limites, (n) => formatMoneda(n, moneda))
    : null

  const sinConsulta = paso !== 'cedula' && paso !== 'listo' && !elegibilidad
  useEffect(() => {
    if (sinConsulta) setPaso('cedula')
  }, [sinConsulta])

  const sinMonto = paso === 'confirmar' && !!elegibilidad && !lecturaMonto?.ok
  useEffect(() => {
    if (sinMonto) setPaso('monto')
  }, [sinMonto])

  const elegir = useMutation({
    mutationFn: consultarCedula,
    onSuccess: (e, variables) => {
      setConsulta({
        merchantId: variables.merchantId,
        documento: variables.document,
        elegibilidad: e,
      })
      setNoCoincide(false)
    },
  })

  const alta = useMutation({
    mutationFn: registrarFinanciamiento,
    onSuccess: (f, variables) => {
      const documentoPedido = variables.patient.document ?? ''
      const coincide = coincideConLoPedido(f, {
        amount: variables.amount,
        moneda: variables.moneda,
        document: documentoPedido,
      })
      const nombreDoc =
        medicosActivos.find((m) => m.merchantId === variables.merchantId)?.name ?? 'Especialista'
      setResultado({ financiamiento: f, especialistaNombre: nombreDoc, coincide })
      setPaso('listo')
      estrenarClaveDelAlta()
      if (coincide) limpiarFormulario()
      void queryClient.invalidateQueries({ queryKey: ['center-transactions'] })
      void queryClient.invalidateQueries({ queryKey: ['center-transactions-summary'] })
      void queryClient.invalidateQueries({ queryKey: ['center-doctors'] })
      void queryClient.invalidateQueries({ queryKey: ['center-commissions'] })
    },
  })

  const conDatos =
    paso !== 'listo' &&
    (numero.trim() !== '' || hayDatosDePaciente(paciente) || monto.trim() !== '')

  const bloqueo = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      (conDatos || alta.isPending) && current.pathname !== next.pathname,
    enableBeforeUnload: () => conDatos || alta.isPending,
    withResolver: true,
  })

  function limpiarFormulario() {
    setNacionalidad('V')
    setNumero('')
    setConsulta(null)
    setIntentado(false)
    setNoCoincide(false)
    setPaciente(PACIENTE_VACIO)
    setMoneda('USD')
    setMonto('')
    setConcepto(CONCEPTO_SUGERIDO)
    setBeneficiario('')
    elegir.reset()
  }

  function empezarDeCero() {
    limpiarFormulario()
    setResultado(null)
    alta.reset()
    setPaso('cedula')
  }

  function seleccionarEspecialista(m: CenterDoctor) {
    setMedicoId(m.merchantId)
    guardarUltimoMedico(center.medicalCenterId, m.merchantId)
    void navigate({ search: { medico: m.merchantId }, replace: true })
    // Al cambiar de especialista, la consulta de cédula anterior ya no sirve
    // para este `merchant_id`: se reinicia la consulta sin borrar los datos escritos.
    if (consulta && consulta.merchantId !== m.merchantId) {
      setConsulta(null)
      elegir.reset()
      alta.reset()
      if (paso !== 'listo') setPaso('cedula')
    }
  }

  function seguirDesdeLaCedula() {
    setPaso(esNuevo ? 'datos' : 'monto')
  }

  function consultar() {
    if (!medicoActivo) return
    setIntentado(true)
    if (problemaDeCedula(numero) || elegir.isPending) return
    if (elegibilidad) {
      if (elegibilidad.estado !== 'no_disponible' && !noCoincide) seguirDesdeLaCedula()
      return
    }
    elegir.mutate({ merchantId: medicoActivo.merchantId, document: documento })
  }

  function cambiarCedula(n: Nacionalidad, num: string) {
    setNacionalidad(n)
    setNumero(num)
    if (elegir.isError) elegir.reset()
  }

  function irA(destino: PasoDelAlta) {
    alta.reset()
    setPaso(destino)
  }

  function confirmar() {
    if (!medicoActivo || !elegibilidad || !lecturaMonto?.ok || alta.isPending) return
    const concept = limpio(concepto)
    const beneficiary = limpio(beneficiario)
    alta.mutate({
      merchantId: medicoActivo.merchantId,
      branchId: medicoActivo.defaultBranchId,
      patient: esNuevo ? pacienteParaEnviar(documento, paciente, hoy) : { document: documento },
      amount: lecturaMonto.monto,
      moneda,
      concept: concept === '' ? null : concept,
      beneficiaryName: beneficiary === '' ? null : beneficiary,
      idempotencyKey: claveDelAlta(),
    })
  }

  const documentoLegible = `${nacionalidad}-${cedulaLegible(numero)}`
  const titular = esNuevo
    ? `${limpio(`${paciente.firstName} ${paciente.lastName}`)} · ${documentoLegible}`
    : elegibilidad?.estado === 'disponible'
      ? `${elegibilidad.nombre ?? 'Paciente'} · ${documentoLegible}`
      : documentoLegible
  const correoDestino = esNuevo
    ? correoLimpio(paciente.email)
    : elegibilidad?.estado === 'disponible'
      ? elegibilidad.email
      : null

  if (center.status !== 'active') {
    return (
      <div className="mx-auto max-w-3xl">
        <Callout tone="warning" titulo="No se pueden registrar órdenes ahora">
          Este centro médico no está activo. Escríbele al equipo de Helios si necesitas reactivarlo.
        </Callout>
      </div>
    )
  }

  if (medicosQuery.isLoading) {
    return (
      <div className="mx-auto max-w-3xl">
        <SkeletonList rows={3} />
      </div>
    )
  }

  if (medicosQuery.isError) {
    return (
      <div className="mx-auto max-w-3xl">
        <ErrorBox
          title="No pudimos cargar los especialistas del centro"
          detail={describeError(medicosQuery.error)}
        />
      </div>
    )
  }

  if (medicosActivos.length === 0) {
    return (
      <div className="mx-auto max-w-3xl">
        <EmptyState
          icon={<Stethoscope size={44} />}
          title="No hay especialistas activos"
          description="Para registrar pagos en cuotas necesitas al menos un especialista activo en este centro médico. Escríbele al equipo de Helios."
        />
      </div>
    )
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col">
      {conDatos && (
        <PageAction>
          <Button size="sm" variant="text" onClick={empezarDeCero}>
            <RotateCcw size={15} aria-hidden />
            Empezar de nuevo
          </Button>
        </PageAction>
      )}

      {paso !== 'listo' && (
        <SelectorDeEspecialista
          especialistas={medicosActivos}
          seleccionado={medicoActivo}
          deshabilitado={alta.isPending}
          onElegir={seleccionarEspecialista}
        />
      )}

      {medicoActivo && paso !== 'listo' && (
        <>
          <Pasos actual={paso} sinDatos={elegibilidad?.estado === 'disponible'} />

          {paso === 'cedula' && (
            <PasoCedula
              nacionalidad={nacionalidad}
              numero={numero}
              onNacionalidad={(n) => cambiarCedula(n, numero)}
              onNumero={(num) => cambiarCedula(nacionalidad, num)}
              consultando={elegir.isPending}
              error={elegir.error}
              elegibilidad={elegibilidad}
              noCoincide={noCoincide}
              intentado={intentado}
              onConsultar={consultar}
              onSeguir={seguirDesdeLaCedula}
              onNoCoincide={() => setNoCoincide(true)}
            />
          )}

          {paso === 'datos' && esNuevo && (
            <PasoDatos
              documentoLegible={documentoLegible}
              paciente={paciente}
              onCambio={(campo: CampoDePaciente, valor: string) =>
                setPaciente((p) => ({ ...p, [campo]: valor }))
              }
              hoy={hoy}
              onAtras={() => setPaso('cedula')}
              onSeguir={() => setPaso('monto')}
            />
          )}

          {paso === 'monto' && elegibilidad && elegibilidad.estado !== 'no_disponible' && (
            <PasoMonto
              titular={titular}
              moneda={moneda}
              monto={monto}
              concepto={concepto}
              beneficiario={beneficiario}
              limites={limites}
              tasaBs={tasaBcvDe(tasas.data, moneda)}
              buscandoTasas={tasas.isPending}
              onReintentarTasas={tasas.isError ? () => void tasas.refetch() : undefined}
              onMoneda={setMoneda}
              onMonto={setMonto}
              onConcepto={setConcepto}
              onBeneficiario={setBeneficiario}
              onAtras={() => setPaso(esNuevo ? 'datos' : 'cedula')}
              atrasLabel={esNuevo ? 'Volver a los datos' : 'Cambiar la cédula'}
              onSeguir={() => setPaso('confirmar')}
            />
          )}

          {paso === 'confirmar' && elegibilidad && lecturaMonto?.ok && (
            <PasoConfirmar
              merchantId={medicoActivo.merchantId}
              documento={documento}
              amount={lecturaMonto.monto}
              moneda={moneda}
              concepto={limpio(concepto) === '' ? null : limpio(concepto)}
              beneficiario={limpio(beneficiario) === '' ? null : limpio(beneficiario)}
              titular={titular}
              correoDestino={correoDestino}
              esNuevo={esNuevo}
              conConfirmacion={confirmacion.data === true}
              confirmando={alta.isPending}
              errorAlta={alta.error}
              onConfirmar={confirmar}
              onIrA={irA}
            />
          )}
        </>
      )}

      {paso === 'listo' && resultado && (
        <PasoListoCentro
          financiamiento={resultado.financiamiento}
          especialistaNombre={resultado.especialistaNombre}
          coincide={resultado.coincide}
          conFicha={canSeeCenter(center, 'financiamientos')}
          onOtro={empezarDeCero}
          onRegistrarElQueQueria={() => {
            setResultado(null)
            alta.reset()
            setPaso('confirmar')
          }}
        />
      )}

      {bloqueo.status === 'blocked' && (
        <ConfirmDialog
          title="¿Salir sin registrar?"
          summary={
            alta.isPending
              ? 'El pago en cuotas se está registrando ahora mismo. Espera a que termine para no perder la respuesta.'
              : 'Se pierden los datos que escribiste de este paciente. El pago en cuotas no se ha registrado.'
          }
          confirmLabel="Salir sin registrar"
          danger
          onConfirm={() => bloqueo.proceed()}
          onClose={() => bloqueo.reset()}
        />
      )}
    </div>
  )
}
