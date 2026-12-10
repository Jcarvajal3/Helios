import { useState } from 'react'
import type { ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { OctagonX } from 'lucide-react'

import type { HuecoDeMenu } from '@/components/admin/ficha'
import { useToast } from '@/components/Toast'
import { ConfirmDialog, formatUsd } from '@/components/ui'
import type { NivelConfirmacion } from '@/components/ui'
import { cambiarEstadoCentro, cambiarPruebaCentro } from '@/features/admin/centros/api'
import type { CentroMedicoInfo, EstadoCentro } from '@/features/admin/centros/centros'
import { SOLO_SUPER_ADMIN, useIsSuperAdmin } from '@/features/admin/role'
import { describeError } from '@/lib/supabase'

const ESTADO_VERBO: Record<EstadoCentro, string> = {
  active: 'reactivado, sus especialistas pueden volver a registrar pagos en cuotas',
  paused: 'pausado, sus especialistas dejan de registrar pagos en cuotas y salen del directorio',
  terminated: 'terminado',
}

const DIALOGO: Record<
  EstadoCentro,
  { title: string; confirmLabel: string; placeholder: string; nivel: NivelConfirmacion; word?: string }
> = {
  active: { title: 'Reactivar el centro médico', confirmLabel: 'Reactivar', placeholder: 'Vuelve a operar', nivel: 'sensible' },
  paused: { title: 'Pausar el centro médico', confirmLabel: 'Pausar', placeholder: 'Pausa temporal', nivel: 'sensible' },
  terminated: {
    title: 'Terminar el centro médico',
    confirmLabel: 'Terminar',
    placeholder: 'Fin del acuerdo',
    nivel: 'critico',
    word: 'TERMINAR',
  },
}

function resumenDe(nombre: string, destino: EstadoCentro): string {
  if (destino === 'active') {
    return `${nombre} vuelve a operar con Helios. Sus especialistas activos podrán registrar pagos en cuotas y salir en el directorio.`
  }
  if (destino === 'paused') {
    return `${nombre} queda pausado: ninguno de sus especialistas podrá registrar pagos en cuotas nuevos ni saldrá en el directorio. Las cuotas y liquidaciones en curso siguen normalmente.`
  }
  return `${nombre} deja de operar con Helios como fin del acuerdo. Ninguno de sus especialistas podrá registrar pagos en cuotas y el panel del centro queda cerrado.`
}

export type EstadoDelCentro = {
  abrir: (destino: EstadoCentro) => void
  marcarPrueba: () => void
  sinPermiso: string | undefined
  menu: Array<HuecoDeMenu>
  dialogo: ReactNode
}

/**
 * Pausar, reactivar, terminar o marcar como de prueba un centro médico.
 * Terminar exige 0 especialistas activos y $0 pendiente entre sus especialistas.
 */
export function useEstadoDelCentro({
  center,
  activeDoctorsCount,
  pendingUsd,
  onDone,
}: {
  center: CentroMedicoInfo
  activeDoctorsCount: number
  pendingUsd: number
  onDone: () => void
}): EstadoDelCentro {
  const avisar = useToast()
  const isSuperAdmin = useIsSuperAdmin()
  const [accion, setAccion] = useState<EstadoCentro | null>(null)
  const [prueba, setPrueba] = useState(false)

  const estadoMut = useMutation({
    mutationFn: (params: { status: EstadoCentro; note: string }) =>
      cambiarEstadoCentro({ centerId: center.id, status: params.status, note: params.note }),
    onSuccess: (_data, params) => {
      setAccion(null)
      avisar(`${center.name}: ${ESTADO_VERBO[params.status]}`)
      onDone()
    },
  })

  const pruebaMut = useMutation({
    mutationFn: () => cambiarPruebaCentro({ centerId: center.id, isTest: !center.isTest }),
    onSuccess: () => {
      setPrueba(false)
      avisar(
        center.isTest
          ? `${center.name} deja de ser centro de prueba`
          : `${center.name} pasa a centro de prueba y sus especialistas salen del directorio`,
      )
      onDone()
    },
  })

  const sinPermiso = isSuperAdmin ? undefined : SOLO_SUPER_ADMIN
  const motivoTerminar =
    sinPermiso ??
    (activeDoctorsCount > 0
      ? `Todavía tiene ${activeDoctorsCount} ${activeDoctorsCount === 1 ? 'especialista activo' : 'especialistas activos'}: desvincula o pausa a todos antes de terminarlo.`
      : pendingUsd > 0
        ? `Tiene ${formatUsd(pendingUsd)} pendientes de transferir: págale antes de terminarlo.`
        : undefined)

  const menu: Array<HuecoDeMenu> = [
    center.status !== 'terminated' && {
      label: 'Terminar el centro médico',
      icon: OctagonX,
      peligro: true,
      disabled: !!motivoTerminar,
      motivoApagado: motivoTerminar,
      onSelect: () => setAccion('terminated'),
    },
  ]

  let dialogo: ReactNode = null

  if (accion) {
    dialogo = (
      <ConfirmDialog
        title={DIALOGO[accion].title}
        summary={resumenDe(center.name, accion)}
        nivel={DIALOGO[accion].nivel}
        confirmWord={DIALOGO[accion].word}
        reasonPlaceholder={DIALOGO[accion].placeholder}
        confirmLabel={DIALOGO[accion].confirmLabel}
        busy={estadoMut.isPending}
        error={estadoMut.isError ? describeError(estadoMut.error) : undefined}
        onConfirm={(note) => estadoMut.mutate({ status: accion, note })}
        onClose={() => {
          setAccion(null)
          estadoMut.reset()
        }}
      />
    )
  }

  if (prueba) {
    dialogo = (
      <ConfirmDialog
        title={center.isTest ? 'Quitar la marca de prueba' : 'Marcar como centro de prueba'}
        summary={
          center.isTest
            ? `${center.name} deja de ser centro de prueba: sus especialistas pueden salir en el directorio y el centro vuelve a contar en los totales.`
            : `${center.name} pasa a centro de prueba: sus especialistas dejan de aparecer en el directorio público y el centro se separa en los totales.`
        }
        confirmLabel={center.isTest ? 'Quitar la marca' : 'Marcar como prueba'}
        busy={pruebaMut.isPending}
        error={pruebaMut.isError ? describeError(pruebaMut.error) : undefined}
        onConfirm={() => pruebaMut.mutate()}
        onClose={() => {
          setPrueba(false)
          pruebaMut.reset()
        }}
      />
    )
  }

  return {
    abrir: (destino) => {
      if (isSuperAdmin) setAccion(destino)
    },
    marcarPrueba: () => {
      if (isSuperAdmin) setPrueba(true)
    },
    sinPermiso,
    menu,
    dialogo,
  }
}
