import { Link, createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Building2, Mail, MapPin, Phone, Stethoscope } from 'lucide-react'

import {
  Badge,
  Button,
  Card,
  SectionTitle,
  claseDeBoton,
  formatPhone,
} from '@/components/ui'
import { useSession } from '@/features/auth/session'
import { ESTADO_ESPECIALISTA, fetchTieneAccesoEspecialista } from '@/features/centro/api'
import {
  CENTER_ROLE_LABEL,
  queHaceEnCentro,
  useCenter,
} from '@/features/centro/session'
import { cerrarSesion } from '@/lib/supabase'

export const Route = createFileRoute('/centro/cuenta')({
  staticData: { title: 'Cuenta' },
  component: CentroCuentaPage,
})

function CentroCuentaPage() {
  const session = useSession()
  const center = useCenter()

  const tienePanelMedico = useQuery({
    queryKey: ['center-has-merchant-panel', session?.user.id],
    queryFn: () => fetchTieneAccesoEspecialista(session!.user.id),
    enabled: !!session,
  })

  if (!center) return null

  const estado = ESTADO_ESPECIALISTA[center.status]

  return (
    <div className="max-w-lg">
      <Card className="flex flex-col gap-5">
        <div className="flex items-start gap-4">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-shell-control">
            <Building2 size={24} className="text-on-surface-variant" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="type-panel-section text-on-surface">{center.centerName}</p>
              <Badge tone={estado.tone} icono>
                {estado.texto}
              </Badge>
            </div>
            {center.legalName && center.legalName !== center.centerName && (
              <p className="mt-0.5 type-body-medium text-on-surface-variant">
                {center.legalName}
              </p>
            )}
            {center.taxId && (
              <p className="mt-0.5 type-panel-caption text-panel-muted">RIF {center.taxId}</p>
            )}
          </div>
        </div>

        <dl className="flex flex-col gap-2.5 border-t border-outline-variant pt-4 type-panel-body">
          <div className="flex items-start gap-2.5">
            <Phone size={16} aria-hidden className="mt-0.5 shrink-0 text-on-surface-variant" />
            <div>
              <dt className="sr-only">Teléfono de contacto</dt>
              <dd className="text-on-surface">{formatPhone(center.phone)}</dd>
            </div>
          </div>

          {center.email && (
            <div className="flex items-start gap-2.5">
              <Mail size={16} aria-hidden className="mt-0.5 shrink-0 text-on-surface-variant" />
              <div>
                <dt className="sr-only">Correo del centro</dt>
                <dd className="text-on-surface">{center.email}</dd>
              </div>
            </div>
          )}

          <div className="flex items-start gap-2.5">
            <MapPin size={16} aria-hidden className="mt-0.5 shrink-0 text-on-surface-variant" />
            <div>
              <dt className="sr-only">Dirección</dt>
              <dd className="text-on-surface">
                {center.address}
                {center.city && ` · ${center.city}`}
              </dd>
            </div>
          </div>
        </dl>

        <div className="border-t border-outline-variant pt-4">
          <SectionTitle>Tu rol en este centro</SectionTitle>
          <p className="mt-1 type-body-medium text-on-surface-variant">
            {CENTER_ROLE_LABEL[center.role]} —{' '}
            {queHaceEnCentro({ role: center.role, soloRegistra: center.soloRegistra })}.
          </p>
          {session?.user.email && (
            <p className="mt-1 type-panel-caption text-panel-muted">
              Sesión iniciada como {session.user.email}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-outline-variant pt-4">
          {tienePanelMedico.data && (
            <Link to="/registrar" className={claseDeBoton('filled', 'md')}>
              <Stethoscope size={16} aria-hidden />
              Cambiar a mi panel de especialista
            </Link>
          )}
          <Button variant="tonal" size="md" onClick={() => void cerrarSesion()}>
            Cerrar sesión
          </Button>
        </div>
      </Card>
    </div>
  )
}
