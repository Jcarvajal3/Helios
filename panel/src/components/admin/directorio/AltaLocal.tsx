import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { CamposDeAlta } from '@/components/afiliacion/CamposDeAlta'
import type { CuentaDelCentroParaAlta } from '@/components/afiliacion/CamposDeAlta'
import { OpcionesDelAlta, ResultadoDelAlta, darAccesoAlTitular } from '@/components/admin/directorio/AccesoDelTitular'
import type { DespuesDelAlta, OpcionesDeAcceso } from '@/components/admin/directorio/AccesoDelTitular'
import { VolverA } from '@/components/admin/ficha'
import { Button, ErrorBox } from '@/components/ui'
import {
  CLAVE_CENTROS,
  claveDetalleCentro,
  consultaCentrosMedicos,
  consultaDetalleCentro,
} from '@/features/admin/centros/api'
import { crearClinica } from '@/features/admin/clinicas/api'
import { ALTA_VACIA, comoLoNombran, motivoDeAlta } from '@/features/admin/clinicas/clinicas'
import type { AltaDeClinica } from '@/features/admin/clinicas/clinicas'
import { SOLO_QUIEN_AFILIA, usePuedeAfiliar } from '@/features/admin/role'
import { describeError } from '@/lib/supabase'

/**
 * Dar de alta una clínica (contrato §2.5): el médico titular, el consultorio
 * y a dónde se le paga (transferencia y/o Pago Móvil), o su afiliación dentro
 * de un centro médico aliado (heredando contacto de directorio y cuenta de pago).
 *
 * Si se deja marcado, nace con el usuario del titular (administrador), su
 * WhatsApp personal registrado para el bot y la bienvenida por correo y por
 * WhatsApp.
 */
export function PaginaDeAlta({ centroInicial }: { centroInicial?: string }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const puedeAfiliar = usePuedeAfiliar()

  const centrosQuery = useQuery(consultaCentrosMedicos())
  const centrosActivos = useMemo(
    () => (centrosQuery.data ?? []).filter((c) => c.status === 'active'),
    [centrosQuery.data],
  )

  const [alta, setAlta] = useState<AltaDeClinica>(() => ({
    ...ALTA_VACIA,
    medicalCenterId: centroInicial ?? null,
  }))
  const [opciones, setOpciones] = useState<OpcionesDeAcceso>({ crearUsuario: true, darBot: true })
  const [despues, setDespues] = useState<DespuesDelAlta | null>(null)
  const prellenadoRef = useRef(false)

  // Si llegó con `?centro=<uuid>`, pre-rellena consultorio y dirección del centro una sola vez al cargar.
  useEffect(() => {
    if (!centroInicial || prellenadoRef.current) return
    const encontrado = centrosActivos.find((c) => c.id === centroInicial)
    if (!encontrado) return
    prellenadoRef.current = true
    setAlta((prev) =>
      prev.medicalCenterId === centroInicial
        ? {
            ...prev,
            clinicName: prev.clinicName || encontrado.name,
            address: prev.address || encontrado.address,
          }
        : prev,
    )
  }, [centroInicial, centrosActivos])

  const centroElegidoId = alta.medicalCenterId
  const detalleCentro = useQuery({
    ...consultaDetalleCentro(centroElegidoId ?? ''),
    enabled: !!centroElegidoId,
  })

  const cuentaDelCentro: CuentaDelCentroParaAlta | undefined = centroElegidoId
    ? detalleCentro.isPending
      ? { estado: 'cargando', cuenta: null }
      : detalleCentro.isError
        ? { estado: 'error', cuenta: null }
        : { estado: 'listo', cuenta: detalleCentro.data.payoutAccount }
    : undefined

  const centroSeleccionado = centrosActivos.find((c) => c.id === alta.medicalCenterId) ?? null

  const mutation = useMutation({
    mutationFn: async () => {
      const merchantId = await crearClinica(alta)
      return darAccesoAlTitular(merchantId, alta, opciones)
    },
    onSuccess: (resultado) => {
      void queryClient.invalidateQueries({ queryKey: ['merchants'] })
      void queryClient.invalidateQueries({ queryKey: CLAVE_CENTROS })
      if (alta.medicalCenterId) {
        void queryClient.invalidateQueries({ queryKey: claveDetalleCentro(alta.medicalCenterId) })
      }
      setDespues(resultado)
      // El botón queda al fondo de un formulario largo: el resultado va arriba.
      window.scrollTo({ top: 0 })
    },
  })

  const volver = centroInicial ? (
    <VolverA link={{ to: '/admin/centros/$id', params: { id: centroInicial }, search: { tab: 'especialistas' } }}>
      {centrosActivos.find((c) => c.id === centroInicial)?.name ?? 'Centro médico'}
    </VolverA>
  ) : (
    <VolverA link={{ to: '/admin/clinicas' }}>Clínicas</VolverA>
  )

  if (despues) {
    const nombreMostrado =
      comoLoNombran(alta.doctorTitle, alta.ownerName) || alta.clinicName.trim() || 'El especialista'
    return (
      <>
        {volver}
        <h2 className="mb-4 type-panel-section text-on-surface">{nombreMostrado} ya está dado de alta</h2>
        <div className="flex flex-col gap-4">
          <ResultadoDelAlta
            despues={despues}
            alta={alta}
            onIrALaFicha={() =>
              void navigate({ to: '/admin/clinicas/$id', params: { id: despues.merchantId }, search: { tab: 'personal' } })
            }
          />
          {alta.medicalCenterId && (
            <div className="flex flex-wrap gap-3">
              <Button
                size="md"
                variant="tonal"
                onClick={() => {
                  const centroId = alta.medicalCenterId
                  const c = centrosActivos.find((x) => x.id === centroId)
                  setDespues(null)
                  mutation.reset()
                  setAlta({
                    ...ALTA_VACIA,
                    medicalCenterId: centroId,
                    clinicName: c?.name ?? '',
                    address: c?.address ?? '',
                  })
                }}
              >
                Afiliar otro especialista en este centro
              </Button>
              <Button
                size="md"
                variant="text"
                onClick={() =>
                  void navigate({
                    to: '/admin/centros/$id',
                    params: { id: alta.medicalCenterId! },
                    search: { tab: 'especialistas' },
                  })
                }
              >
                Volver al centro médico
              </Button>
            </div>
          )}
        </div>
      </>
    )
  }

  const bloqueo = puedeAfiliar ? (motivoDeAlta(alta) ?? undefined) : SOLO_QUIEN_AFILIA

  return (
    <>
      {volver}
      <div className="flex flex-col gap-6">
        <CamposDeAlta
          id="alta"
          valor={alta}
          onChange={setAlta}
          autoFocus
          centros={centrosActivos}
          cuentaDelCentro={cuentaDelCentro}
        />

        <OpcionesDelAlta id="alta" alta={alta} opciones={opciones} onChange={setOpciones} titulo="Al crearla" />

        {mutation.isError && <ErrorBox title="No se pudo crear la clínica" detail={describeError(mutation.error)} />}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <Button
            size="md"
            className="w-full sm:w-auto"
            disabled={!!bloqueo || mutation.isPending}
            motivoApagado={mutation.isPending ? undefined : bloqueo}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? 'Creando…' : centroSeleccionado ? 'Afiliar especialista' : 'Crear la clínica'}
          </Button>
          <Button
            variant="text"
            size="md"
            className="w-full sm:w-auto"
            onClick={() =>
              centroInicial
                ? void navigate({
                    to: '/admin/centros/$id',
                    params: { id: centroInicial },
                    search: { tab: 'especialistas' },
                  })
                : void navigate({ to: '/admin/clinicas' })
            }
          >
            Cancelar
          </Button>
        </div>

        <p className="type-panel-caption text-on-surface-variant">
          {centroSeleccionado
            ? `El especialista nace activo, vinculado a ${centroSeleccionado.name}, heredando su cuenta de pago y su contacto en el directorio. La categoría sale de la especialidad.`
            : 'La clínica nace activa y con su cuenta de pago. La categoría sale de la especialidad; el logo y la comisión de su personal van en su ficha.'}
        </p>
      </div>
    </>
  )
}
