import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Download } from 'lucide-react'

import { useToast } from '@/components/Toast'
import { Button, CampoDeRango, ConfirmDialog } from '@/components/ui'
import { QUE_LLEVA_CENTRO, descargarVentasCentro } from '@/features/centro/api'
import { describeError } from '@/lib/supabase'

/**
 * Exportación contable en CSV (formato Excel es-VE con `;`, `,` decimal y BOM)
 * de los pagos en cuotas del centro médico, con soporte para filtro de
 * especialista opcional.
 */
export function DescargarVentasCentro({
  centerId,
  centerName,
  from,
  to,
  merchantId,
  doctorName,
  onRange,
}: {
  centerId: string
  centerName: string
  from: string
  to: string
  merchantId: string | null
  doctorName: string | null
  onRange: (range: { from: string; to: string }) => void
}) {
  const avisar = useToast()
  const [abierto, setAbierto] = useState(false)

  const descarga = useMutation({
    mutationFn: () =>
      descargarVentasCentro({
        centerId,
        centerName: doctorName ? `${centerName}-${doctorName}` : centerName,
        from,
        to,
        merchantId,
      }),
    onSuccess: (filas) => {
      setAbierto(false)
      avisar(
        filas === 0
          ? 'No hay pagos en cuotas en ese rango: el archivo va vacío'
          : `${filas} ${filas === 1 ? 'fila descargada' : 'filas descargadas'}`,
      )
    },
  })

  const alReves = from > to

  return (
    <>
      <Button size="md" variant="tonal" onClick={() => setAbierto(true)}>
        <Download size={16} aria-hidden />
        Descargar CSV
      </Button>

      {abierto && (
        <ConfirmDialog
          title="Descargar para contabilidad"
          summary={
            doctorName
              ? `Archivo CSV para Excel con las órdenes de ${doctorName} en este centro médico.`
              : 'Archivo CSV para Excel con las órdenes consolidadas de todos los especialistas del centro médico.'
          }
          detail={
            <div className="flex flex-col gap-4">
              <p className="type-panel-body leading-5 text-on-surface-variant">
                {QUE_LLEVA_CENTRO}
              </p>

              <CampoDeRango
                id="descarga-centro-fechas"
                label="Fechas (día operativo)"
                rango={{ from, to }}
                onChange={onRange}
                error={alReves}
              />

              <p className="type-panel-body leading-5 text-on-surface-variant">
                Las fechas son <strong>días operativos</strong>: de medianoche a medianoche,
                hora de Caracas.
              </p>
            </div>
          }
          confirmLabel="Descargar"
          bloqueo={alReves ? 'El rango está al revés' : undefined}
          busy={descarga.isPending}
          error={descarga.isError ? describeError(descarga.error) : undefined}
          onConfirm={() => descarga.mutate()}
          onClose={() => setAbierto(false)}
        />
      )}
    </>
  )
}
