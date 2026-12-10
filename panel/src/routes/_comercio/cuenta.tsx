import { Link, createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Building2, UserCircle } from 'lucide-react'

import { Button, Card, SectionTitle, claseDeBoton, formatPhone } from '@/components/ui'
import { ROLE_LABEL } from '@/features/auth/permissions'
import { useStaff } from '@/features/auth/session'
import { filaONula, textoONulo } from '@/lib/json'
import { cerrarSesion, supabase } from '@/lib/supabase'

export const Route = createFileRoute('/_comercio/cuenta')({
  staticData: { title: 'Cuenta' },
  component: CuentaPage,
})

async function fetchMyCenterContext(): Promise<{ medicalCenterId: string; centerName: string } | null> {
  const { data, error } = await supabase.rpc('helios_my_center_context')
  if (error || !data) return null
  const r = filaONula(data)
  if (!r) return null
  const id = textoONulo(r.medical_center_id)
  if (!id) return null
  return {
    medicalCenterId: id,
    centerName: textoONulo(r.center_name) ?? 'Centro médico',
  }
}

function CuentaPage() {
  const staff = useStaff()

  const centerCtx = useQuery({
    queryKey: ['my-center-context', staff?.userId],
    queryFn: fetchMyCenterContext,
    enabled: Boolean(staff?.userId),
    retry: false,
    staleTime: 5 * 60_000,
  })

  if (!staff) return null

  return (
    <>
      <div className="max-w-md">
        <Card>
          <div className="flex items-center gap-4">
            <div className="flex size-12 items-center justify-center rounded-full bg-shell-control">
              <UserCircle size={28} className="text-on-surface-variant" />
            </div>
            <div>
              <p className="font-semibold">{staff.merchantName}</p>
              {/* El RIF y no el nombre de la sucursal: era siempre "Principal"
                  —la base crea una por comercio y no hay segundas— y el RIF es
                  lo que se comprueba. Mismo cambio que en la app. */}
              <p className="type-body-medium text-on-surface-variant">{staff.merchantTaxId ?? ''}</p>
            </div>
          </div>

          {staff.medicalCenterId && (
            <div className="mt-6 border-t border-outline-variant pt-4">
              <SectionTitle>Centro médico</SectionTitle>
              <div className="mt-2 flex items-start gap-2.5">
                <Building2 size={18} className="mt-0.5 shrink-0 text-primary" aria-hidden />
                <div>
                  <p className="font-semibold text-on-surface">
                    {staff.medicalCenterName ?? 'Centro médico asociado'}
                  </p>
                  {staff.medicalCenterPhone && (
                    <p className="type-body-medium text-on-surface-variant">
                      Contacto del centro: {formatPhone(staff.medicalCenterPhone)}
                    </p>
                  )}
                  <p className="mt-1 type-panel-caption text-on-surface-variant">
                    Los pagos consolidados de tus consultas los gestiona y recibe este centro médico.
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="mt-6 border-t border-outline-variant pt-4">
            <SectionTitle>Tu rol</SectionTitle>
            {/* El rol explica el sidebar. Sin esto, quien no ve Liquidaciones
                no tiene forma de saber si es que no le toca o si está roto. */}
            <p className="mt-1 type-body-medium text-on-surface-variant">
              {ROLE_LABEL[staff.role]} —{' '}
              {staff.soloRegistra ? SOLO_REGISTRA : ROLE_DESCRIPTION[staff.role]}
            </p>
          </div>

          {centerCtx.data && (
            <div className="mt-6 border-t border-outline-variant pt-4">
              <SectionTitle>Panel del centro médico</SectionTitle>
              <p className="mt-1 type-body-medium text-on-surface-variant">
                También tienes acceso administrativo a <strong className="text-on-surface">{centerCtx.data.centerName}</strong>.
              </p>
              <div className="mt-3">
                <Link to="/centro" className={`inline-flex items-center gap-2 ${claseDeBoton('filled', 'md')}`}>
                  <Building2 size={16} aria-hidden />
                  Ir al panel del centro médico
                  <ArrowRight size={16} aria-hidden />
                </Link>
              </div>
            </div>
          )}

          <div className="mt-6">
            <Button variant="tonal" size="md" onClick={() => void cerrarSesion()}>
              Cerrar sesión
            </Button>
          </div>
        </Card>
      </div>
    </>
  )
}

const ROLE_DESCRIPTION = {
  gerente: 'ves toda la clínica: pagos en cuotas, comisiones, métricas, pagos y personal.',
  cajero: 'registras pagos en cuotas y consultas los tuyos y tus comisiones.',
} as const

const SOLO_REGISTRA = 'registras pagos en cuotas y consultas tus comisiones.'
