import { Navigate, createFileRoute } from '@tanstack/react-router'

import { useCenter } from '@/features/centro/session'

export const Route = createFileRoute('/centro/')({
  component: CentroIndexRoute,
})

/**
 * Entrada del panel del centro médico: lleva a `/centro/registrar` si es
 * secretaria de solo registro, y a `/centro/medicos` para el resto.
 */
function CentroIndexRoute() {
  const center = useCenter()
  if (!center) return null
  return <Navigate to={center.soloRegistra ? '/centro/registrar' : '/centro/medicos'} replace />
}
