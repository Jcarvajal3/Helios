import { createFileRoute, useNavigate } from '@tanstack/react-router'

import { PESTANAS_CENTRO, PaginaCentro } from '@/components/admin/centros/FichaCentro'
import type { PestanaCentro } from '@/components/admin/centros/FichaCentro'
import { unoDe } from '@/lib/busqueda'

type CentroSearch = { tab?: PestanaCentro }

export const Route = createFileRoute('/admin/centros_/$id')({
  staticData: { title: 'Centro médico', width: 'ficha' },
  component: CentroDetailPage,
  validateSearch: (search: Record<string, unknown>): CentroSearch => ({
    tab: unoDe(PESTANAS_CENTRO, search.tab),
  }),
})

function CentroDetailPage() {
  const { id } = Route.useParams()
  const { tab = 'resumen' } = Route.useSearch()
  const navigate = useNavigate({ from: '/admin/centros/$id' })

  return (
    <PaginaCentro
      centerId={id}
      tab={tab}
      onTab={(siguiente) =>
        void navigate({
          search: (prev) => ({ ...prev, tab: siguiente === 'resumen' ? undefined : siguiente }),
          replace: true,
        })
      }
    />
  )
}
