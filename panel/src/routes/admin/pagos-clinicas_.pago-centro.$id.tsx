import { createFileRoute } from '@tanstack/react-router'

import { PaginaTransferenciaCentro } from '@/components/admin/PaginaTransferenciaCentro'
import { unoDe } from '@/lib/busqueda'

type TransferenciaCentroSearch = { origen?: 'centro' }

/**
 * Una transferencia consolidada a un centro médico: comprobante, totales,
 * resumen por especialista y liquidaciones saldadas.
 */
export const Route = createFileRoute('/admin/pagos-clinicas_/pago-centro/$id')({
  staticData: { title: 'Transferencia consolidada', width: 'ficha' },
  component: TransferenciaCentroPage,
  validateSearch: (search: Record<string, unknown>): TransferenciaCentroSearch => ({
    origen: unoDe(['centro'], search.origen),
  }),
})

function TransferenciaCentroPage() {
  const { id } = Route.useParams()
  const { origen } = Route.useSearch()

  return <PaginaTransferenciaCentro centerPayoutId={id} desdeElCentro={origen === 'centro'} />
}
