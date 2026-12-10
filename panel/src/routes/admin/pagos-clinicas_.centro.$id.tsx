import { createFileRoute } from '@tanstack/react-router'

import { PaginaPagosCentro } from '@/components/admin/PagosCentro'
import { comoDia } from '@/lib/busqueda'

type PagosCentroSearch = {
  /** El día de pago del que se viene. Acota la lista a ese día. */
  cierre?: string
}

/**
 * Lo que se le debe a un centro médico (consolidado entre todos sus
 * especialistas) y el registro de una transferencia consolidada.
 */
export const Route = createFileRoute('/admin/pagos-clinicas_/centro/$id')({
  staticData: { title: 'Pagos al centro médico', width: 'ficha' },
  component: PagosCentroPage,
  validateSearch: (search: Record<string, unknown>): PagosCentroSearch => ({
    cierre: comoDia(search.cierre),
  }),
})

function PagosCentroPage() {
  const { id } = Route.useParams()
  const { cierre } = Route.useSearch()

  return <PaginaPagosCentro centerId={id} cierre={cierre ?? null} />
}
