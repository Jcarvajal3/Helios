import { createFileRoute } from '@tanstack/react-router'

import { PaginaDeAlta } from '@/components/admin/directorio/AltaLocal'
import { comoId } from '@/lib/busqueda'

type AltaClinicaSearch = { centro?: string }

/**
 * Dar de alta una clínica, en su propia página: se llena sobre todo desde el
 * móvil, en la visita al médico. Acepta `?centro=<uuid>` opcional para
 * afiliar un especialista directamente dentro de un centro médico.
 */
export const Route = createFileRoute('/admin/clinicas_/alta')({
  staticData: { title: 'Dar de alta una clínica' },
  component: AltaClinicaRoute,
  validateSearch: (search: Record<string, unknown>): AltaClinicaSearch => ({
    centro: comoId(search.centro),
  }),
})

function AltaClinicaRoute() {
  const { centro } = Route.useSearch()
  return <PaginaDeAlta centroInicial={centro} />
}
