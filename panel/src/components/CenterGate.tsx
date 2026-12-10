import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'

import { Button, Card, SkeletonScreen } from '@/components/ui'
import { fetchPlatformAdmin } from '@/features/admin/api'
import { useSession } from '@/features/auth/session'
import { fetchTieneAccesoEspecialista } from '@/features/centro/api'
import { fetchCenterContext } from '@/features/centro/session'
import type { CenterContext } from '@/features/centro/session'
import { cerrarSesion } from '@/lib/supabase'

/**
 * Envuelve las pantallas que exigen ser personal activo de un centro médico.
 *
 * La seguridad real vive en la base (`helios_my_center_context`, RLS y las
 * RPC `center_*`). Esta guardia evita mostrar pantallas vacías o con error a
 * quien no pertenece a un centro médico, y ofrece el salto directo si la
 * cuenta corresponde a un especialista o al equipo de Helios.
 */
export function CenterGate({ children }: { children: (center: CenterContext) => ReactNode }) {
  const session = useSession()
  const navigate = useNavigate()

  const { data: center, isLoading } = useQuery({
    queryKey: ['center', session?.user.id],
    queryFn: fetchCenterContext,
    enabled: !!session,
  })

  const sinCentro = !!session && !isLoading && !center

  const { data: esAdmin } = useQuery({
    queryKey: ['center-gate-admin', session?.user.id],
    queryFn: () => fetchPlatformAdmin().then((a) => a !== null).catch(() => false),
    enabled: sinCentro,
  })

  const { data: esEspecialista } = useQuery({
    queryKey: ['center-gate-merchant', session?.user.id],
    queryFn: () => fetchTieneAccesoEspecialista(session!.user.id),
    enabled: sinCentro,
  })

  useEffect(() => {
    if (session === null) void navigate({ to: '/login' })
  }, [session, navigate])

  if (session === undefined || (session && isLoading)) return <SkeletonScreen />
  if (session === null) return null

  if (!center) {
    return (
      <div className="mx-auto max-w-md p-6 pt-24">
        <Card>
          <h1 className="type-title-large-emphasized">Esta cuenta no es de un centro médico</h1>
          <p className="mt-2 text-on-surface-variant">
            Este panel es exclusivo para el personal administrativo y secretarias de centros
            médicos afiliados a Helios.
          </p>

          <div className="mt-6 flex flex-wrap gap-3">
            {esAdmin && (
              <Button variant="tonal" size="md" onClick={() => void navigate({ to: '/admin' })}>
                Ir al panel de Helios
              </Button>
            )}
            {esEspecialista && (
              <Button variant="tonal" size="md" onClick={() => void navigate({ to: '/registrar' })}>
                Ir al panel de especialista
              </Button>
            )}
            <Button
              variant="text"
              size="md"
              onClick={() => {
                void cerrarSesion()
              }}
            >
              Cerrar sesión
            </Button>
          </div>
        </Card>
      </div>
    )
  }

  return <>{children(center)}</>
}
