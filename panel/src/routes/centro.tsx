import { createFileRoute, Outlet } from '@tanstack/react-router'

import { CenterGate } from '@/components/CenterGate'
import { HeliosIsotipo, HeliosLogo } from '@/components/HeliosLogo'
import { PanelShell } from '@/components/layouts/PanelShell'
import { Callout } from '@/components/ui'
import { NO_INDEXAR } from '@/config/sitio'
import { useSession } from '@/features/auth/session'
import {
  centerBarraInferiorFor,
  centerNavGroupsFor,
  centerNavPie,
} from '@/features/centro/navegacion'
import { CENTER_ROLE_LABEL } from '@/features/centro/session'
import type { CenterContext } from '@/features/centro/session'

export const Route = createFileRoute('/centro')({
  head: () => NO_INDEXAR,
  component: CentroLayoutRoute,
})

/**
 * Layout de todas las pantallas del panel de centros médicos (`/centro/*`).
 * Envuelve con `CenterGate` y con el marco común `PanelShell`.
 */
function CentroLayoutRoute() {
  return (
    <CenterGate>
      {(center) => (
        <CentroShell center={center}>
          <Outlet />
        </CentroShell>
      )}
    </CenterGate>
  )
}

function CentroShell({
  center,
  children,
}: {
  center: CenterContext
  children: React.ReactNode
}) {
  const session = useSession()

  return (
    <PanelShell
      groups={centerNavGroupsFor(center)}
      pie={centerNavPie}
      barraInferior={centerBarraInferiorFor(center)}
      sitio={`Helios · ${center.centerName}`}
      logo={(plegado) => <LogoDelCentro centro={center.centerName} plegado={plegado} />}
      account={{
        name: session?.user.email ?? center.centerName,
        detail: CENTER_ROLE_LABEL[center.role],
      }}
    >
      {center.status === 'paused' && (
        <Callout tone="warning" titulo="Centro médico pausado" className="mb-6">
          Este centro médico está pausado temporalmente. Puedes consultar el historial y tus
          pagos, pero no registrar nuevos pagos en cuotas hasta reactivarlo con Helios.
        </Callout>
      )}
      {children}
    </PanelShell>
  )
}

function LogoDelCentro({ centro, plegado }: { centro: string; plegado: boolean }) {
  return (
    <div title={`Helios · ${centro}`} className="flex items-center">
      <span className={`flex ${plegado ? 'lg:hidden' : ''}`}>
        <HeliosLogo height={22} />
      </span>
      {plegado && (
        <span className="hidden lg:flex">
          <HeliosIsotipo size={26} />
        </span>
      )}
    </div>
  )
}
