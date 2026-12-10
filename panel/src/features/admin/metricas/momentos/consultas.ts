import { queryOptions } from '@tanstack/react-query'

import { OPCIONES_METRICAS, claveMetricas, llamarRpc } from '@/features/admin/metricas/consulta'
import { leerMomentos } from './lectura'

/**
 * Todos los momentos de la política de pagos (filtrables por clínica), con su
 * inicial cobrada, total a cobrar de cuotas 1 y 2 por estado, impago tras la
 * gracia y curvas de cobro.
 */
export function consultaDeMomentos(local: string | null) {
  return queryOptions({
    queryKey: claveMetricas('momentos', 'admin_metricas_momentos', local),
    queryFn: ({ signal }) =>
      llamarRpc('admin_metricas_momentos', { p_merchant_id: local }, { signal, leer: leerMomentos }),
    ...OPCIONES_METRICAS,
  })
}
