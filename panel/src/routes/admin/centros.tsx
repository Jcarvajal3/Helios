import { createFileRoute, useNavigate } from '@tanstack/react-router'

import { ListaDeCentros } from '@/components/admin/centros/ListaDeCentros'
import type { CentrosSearch } from '@/components/admin/centros/ListaDeCentros'
import { VALORES_ESTADO_LOCAL } from '@/features/admin/estados'
import { comoTexto, unoDe } from '@/lib/busqueda'

export const Route = createFileRoute('/admin/centros')({
  staticData: { title: 'Centros médicos', width: 'wide' },
  component: CentrosPage,
  validateSearch: (search: Record<string, unknown>): CentrosSearch => ({
    q: comoTexto(search.q),
    estado: unoDe(VALORES_ESTADO_LOCAL, search.estado),
  }),
})

function CentrosPage() {
  const navigate = useNavigate({ from: '/admin/centros' })
  const search = Route.useSearch()

  return (
    <ListaDeCentros
      search={search}
      onCambiar={(patch, replace = false) => {
        void navigate({ search: (prev) => ({ ...prev, ...patch }), replace })
      }}
    />
  )
}
