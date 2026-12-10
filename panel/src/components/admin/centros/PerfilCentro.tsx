import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'

import { CampoDocumento } from '@/components/CampoDocumento'
import { LogoPicker } from '@/components/LogoPicker'
import { useToast } from '@/components/Toast'
import { Button, Card, ErrorBox, Input, Seccion, Select } from '@/components/ui'
import { actualizarCentroMedico } from '@/features/admin/centros/api'
import {
  borradorDePerfilCentro,
  cambiosDePerfilCentro,
  motivoDePerfilCentro,
} from '@/features/admin/centros/centros'
import type { BorradorDePerfilCentro, CentroMedicoInfo } from '@/features/admin/centros/centros'
import { REDES_SOCIALES } from '@/features/admin/clinicas/clinicas'
import type { RedSocial } from '@/features/admin/clinicas/clinicas'
import { SOLO_QUIEN_EDITA_EL_CENTRO, usePuedeEditarElPerfil } from '@/features/admin/role'
import { LETRAS_RIF } from '@/lib/documento'
import { describeError } from '@/lib/supabase'
import type { EstadoDelCentro } from './EstadoCentro'

/**
 * Edición del perfil del centro médico (`admin_update_medical_center`) más
 * acceso directo a pausar/reactivar y marca de prueba (cuando aplica).
 */
export function PerfilCentro({
  center,
  estado,
  sinDinero = false,
  onDone,
}: {
  center: CentroMedicoInfo
  estado: EstadoDelCentro
  sinDinero?: boolean
  onDone: () => void
}) {
  const avisar = useToast()
  const puedeEditar = usePuedeEditarElPerfil()
  const [b, setB] = useState<BorradorDePerfilCentro>(() => borradorDePerfilCentro(center))

  const campo = (k: keyof BorradorDePerfilCentro) => (v: string) => setB((prev) => ({ ...prev, [k]: v }))

  const cambios = cambiosDePerfilCentro(center, b)
  const errorValidacion = motivoDePerfilCentro(b)

  const mutation = useMutation({
    mutationFn: () => {
      if (!cambios) throw new Error('No has cambiado nada.')
      return actualizarCentroMedico({ centerId: center.id, cambios })
    },
    onSuccess: (actualizado) => {
      setB(borradorDePerfilCentro(actualizado.center))
      avisar('Perfil del centro médico guardado')
      onDone()
    },
  })

  const bloqueo = !puedeEditar
    ? SOLO_QUIEN_EDITA_EL_CENTRO
    : !cambios
      ? 'No has cambiado nada.'
      : (errorValidacion ?? undefined)

  const red = b.socialNetwork === 'otra' ? null : REDES_SOCIALES.find((r) => r.value === b.socialNetwork)?.label

  return (
    <div className="flex flex-col gap-shell-gap-block">
      <Seccion
        titulo="Datos del centro médico"
        info="Nombre, razón social, RIF, teléfono de contacto para el directorio, dirección y logo del centro."
      >
        <Card className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              id={`perfil-centro-nombre-${center.id}`}
              label="Nombre del centro médico"
              value={b.name}
              onChange={campo('name')}
              className="sm:col-span-2"
            />
            <Input
              id={`perfil-centro-razon-${center.id}`}
              label="Razón social (opcional)"
              value={b.legalName}
              onChange={campo('legalName')}
            />
            <CampoDocumento
              id={`perfil-centro-rif-${center.id}`}
              label="RIF (opcional)"
              value={b.taxId}
              onChange={campo('taxId')}
              letras={LETRAS_RIF}
            />
            <Input
              id={`perfil-centro-telefono-${center.id}`}
              label="Teléfono / WhatsApp de contacto (directorio)"
              value={b.phone}
              onChange={campo('phone')}
              inputMode="tel"
              placeholder="0414 1234567"
              hint="Lo heredan en el directorio público todos sus especialistas."
            />
            <Input
              id={`perfil-centro-correo-${center.id}`}
              label="Correo electrónico"
              type="email"
              value={b.email}
              onChange={campo('email')}
              placeholder="administracion@centro.com"
            />
            <Input
              id={`perfil-centro-direccion-${center.id}`}
              label="Dirección"
              value={b.address}
              onChange={campo('address')}
              className="sm:col-span-2"
            />
            <Input
              id={`perfil-centro-ciudad-${center.id}`}
              label="Ciudad (opcional)"
              value={b.city}
              onChange={campo('city')}
              placeholder="Caracas"
            />
            <span className="hidden sm:block" />
            <Select<RedSocial>
              id={`perfil-centro-red-${center.id}`}
              label="Red social (opcional)"
              value={b.socialNetwork}
              placeholder="Ninguna"
              options={[...REDES_SOCIALES]}
              onChange={(socialNetwork) => setB((prev) => ({ ...prev, socialNetwork }))}
            />
            <Input
              id={`perfil-centro-red-usuario-${center.id}`}
              label={red ? `Usuario o enlace en ${red}` : 'Usuario o enlace (opcional)'}
              value={b.socialUser}
              onChange={campo('socialUser')}
              placeholder="@centromedico"
            />
          </div>

          <LogoPicker
            folder={`centro-${center.id}`}
            label="Logo del centro médico"
            value={b.logoUrl}
            onChange={(logoUrl) => setB((prev) => ({ ...prev, logoUrl }))}
          />

          {mutation.isError && <ErrorBox title="No se pudo guardar el perfil" detail={describeError(mutation.error)} />}

          <div>
            <Button
              size="md"
              variant="tonal"
              disabled={!!bloqueo || mutation.isPending}
              motivoApagado={mutation.isPending ? undefined : bloqueo}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending ? 'Guardando…' : 'Guardar los cambios'}
            </Button>
          </div>
        </Card>
      </Seccion>

      {!sinDinero && (
        <Seccion
          titulo="Estado y marca de prueba"
          info="Pausar detiene nuevas órdenes y oculta a sus especialistas del directorio. Un centro de prueba no sale en el directorio ni suma en reportes."
        >
          <Card className="flex flex-wrap items-center gap-3">
            {center.status !== 'active' ? (
              <Button
                size="sm"
                variant="tonal"
                disabled={!!estado.sinPermiso}
                motivoApagado={estado.sinPermiso}
                onClick={() => estado.abrir('active')}
              >
                Reactivar centro médico
              </Button>
            ) : (
              <Button
                size="sm"
                variant="tonal"
                disabled={!!estado.sinPermiso}
                motivoApagado={estado.sinPermiso}
                onClick={() => estado.abrir('paused')}
              >
                Pausar centro médico
              </Button>
            )}
            <Button
              size="sm"
              variant="tonal"
              disabled={!!estado.sinPermiso}
              motivoApagado={estado.sinPermiso}
              onClick={estado.marcarPrueba}
            >
              {center.isTest ? 'Quitar marca de prueba' : 'Marcar como prueba'}
            </Button>
          </Card>
        </Seccion>
      )}
    </div>
  )
}
