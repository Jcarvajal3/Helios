import { createFileRoute } from '@tanstack/react-router'

import { PaginaDeAltaCentro } from '@/components/admin/centros/AltaCentro'

export const Route = createFileRoute('/admin/centros_/alta')({
  staticData: { title: 'Nuevo centro médico' },
  component: PaginaDeAltaCentro,
})
