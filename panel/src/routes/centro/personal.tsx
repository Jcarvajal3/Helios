import { createFileRoute } from '@tanstack/react-router'
import { Lock } from 'lucide-react'

import { PersonalDelCentro } from '@/components/centro/PersonalDelCentro'
import { EmptyState } from '@/components/ui'
import { canSeeCenter, useCenter } from '@/features/centro/session'

export const Route = createFileRoute('/centro/personal')({
  staticData: { title: 'Personal', width: 'wide' },
  component: CentroPersonalRoute,
})

function CentroPersonalRoute() {
  const center = useCenter()
  if (!center) return null

  if (!canSeeCenter(center, 'personal')) {
    return (
      <EmptyState
        icon={<Lock size={48} />}
        title="Esto lo lleva el administrador"
        description="Quién puede entrar al panel del centro médico y con qué rol lo decide la administración. Si necesitas un cambio, pídeselo."
      />
    )
  }

  return <PersonalDelCentro centerId={center.medicalCenterId} />
}
