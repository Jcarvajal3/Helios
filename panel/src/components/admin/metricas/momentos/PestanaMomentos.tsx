import { useQuery } from '@tanstack/react-query'
import { GitCompareArrows } from 'lucide-react'

import { ErrorConReintento } from '@/components/admin/ErrorConReintento'
import { EmptyState, SkeletonBlock } from '@/components/ui'
import { cuotaDeMomentos, unidadDeGrafico } from '@/features/admin/metricas/momentos/busqueda'
import type { BusquedaMomentos } from '@/features/admin/metricas/momentos/busqueda'
import { consultaDeMomentos } from '@/features/admin/metricas/momentos/consultas'
import type { PropsPestana } from '@/features/admin/metricas/tipos'
import { umbralImpago } from '@/features/admin/umbrales'
import { useParametros } from '@/features/admin/useParametros'
import { CurvasDeMomentos } from './CurvasDeMomentos'
import { GraficoDeMomentos } from './GraficoDeMomentos'
import { TablaDeImpagoPorMomento } from './TablaDeImpagoPorMomento'
import { TablaDeMomentos } from './TablaDeMomentos'
import { TarjetasDeMomentos } from './TarjetasDeMomentos'

/**
 * Métricas › Momentos: compara las cohortes agrupadas por momento clave de la
 * política de pagos (porcentaje de inicial y plazo entre cuotas).
 *
 * Cada orden se clasifica por sus reglas reales (`charges.down_payment_pct` y
 * el plazo de su cuota 1), así la inicial cobrada (cuota 0) se muestra aparte
 * y las cuotas 1 y 2 se comparan en igualdad de condiciones entre momentos.
 */
export function PestanaMomentos({
  local,
  nombreLocal,
  busqueda,
  cambiarBusqueda,
}: PropsPestana<BusquedaMomentos>) {
  const consulta = useQuery(consultaDeMomentos(local))
  const parametros = useParametros()

  if (consulta.isPending) {
    return (
      <div aria-busy className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <SkeletonBlock className="h-44 w-full rounded-panel-card" />
          <SkeletonBlock className="h-44 w-full rounded-panel-card" />
          <SkeletonBlock className="h-44 w-full rounded-panel-card" />
        </div>
        <SkeletonBlock className="h-72 w-full rounded-panel-card" />
        <SkeletonBlock className="h-64 w-full rounded-panel-card" />
      </div>
    )
  }

  if (consulta.isError) {
    return (
      <ErrorConReintento
        title="No se pudieron leer los momentos"
        error={consulta.error}
        onReintentar={() => void consulta.refetch()}
      />
    )
  }

  const datos = consulta.data
  if (datos.momentos.length === 0) {
    return (
      <EmptyState
        icon={<GitCompareArrows size={40} aria-hidden />}
        title={nombreLocal ? `${nombreLocal} todavía no tiene financiamientos` : 'Todavía no hay financiamientos'}
        description="Cuando haya órdenes confirmadas, cada momento de la política de pagos aparecerá aquí para comparar el cobro y el impago."
      />
    )
  }

  const cuota = cuotaDeMomentos(busqueda)
  const unidad = unidadDeGrafico(busqueda)
  const umbral = umbralImpago(parametros.data)

  const cambiarCuota = (c: 1 | 2) =>
    cambiarBusqueda({ cuota: c === 2 ? '2' : undefined }, { reemplazar: true })

  const cambiarUnidad = (u: 'pct' | 'usd') =>
    cambiarBusqueda({ unidad: u === 'usd' ? 'usd' : undefined }, { reemplazar: true })

  return (
    <div
      aria-busy={consulta.isFetching || undefined}
      className={`flex flex-col gap-5 transition-opacity duration-[var(--transition-fast)] ${
        consulta.isPlaceholderData ? 'opacity-60' : ''
      }`}
    >
      <TarjetasDeMomentos momentos={datos.momentos} umbral={umbral} />

      <GraficoDeMomentos
        momentos={datos.momentos}
        unidad={unidad}
        onCambiarUnidad={cambiarUnidad}
      />

      <TablaDeMomentos momentos={datos.momentos} hoy={datos.hoy} nombreLocal={nombreLocal} />

      <TablaDeImpagoPorMomento
        momentos={datos.momentos}
        cuota={cuota}
        onCambiarCuota={cambiarCuota}
        graciaImpagoDias={datos.graciaImpagoDias}
        diasTarde={datos.diasTarde}
        umbral={umbral}
      />

      <CurvasDeMomentos
        momentos={datos.momentos}
        cuota={cuota}
        onCambiarCuota={cambiarCuota}
        graciaDias={datos.graciaDias}
      />
    </div>
  )
}
