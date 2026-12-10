import { useQuery } from '@tanstack/react-query'

import { useSession } from '@/features/auth/session'
import { supabase } from '@/lib/supabase'

import { leerCenterContext } from './readers'
import type { CenterContext } from './readers'

export type { CenterContext, CenterStatus } from './readers'
export {
  CENTER_HACE_SOLO_REGISTRA,
  CENTER_ROL,
  CENTER_ROLES,
  CENTER_ROLE_LABEL,
  canSeeCenter,
  queHaceEnCentro,
} from './permissions'
export type { CenterAcceso, CenterSection } from './permissions'

/**
 * Contexto del centro médico al que pertenece el usuario autenticado
 * (`helios_my_center_context`).
 *
 * Devuelve `null` si el usuario no pertenece a ningún centro médico activo
 * (o si no está autenticado).
 */
export async function fetchCenterContext(): Promise<CenterContext | null> {
  const { data, error } = await supabase.rpc('helios_my_center_context')
  if (error) throw error
  return leerCenterContext(data)
}

/**
 * El centro médico del usuario actual para las pantallas bajo `/centro/*`.
 *
 * Comparte exactamente la misma `queryKey` que `CenterGate`, de modo que cada
 * pantalla lee el contexto desde la caché de React Query sin repetir viajes al
 * servidor.
 */
export function useCenter(): CenterContext | null | undefined {
  const session = useSession()

  const { data } = useQuery({
    queryKey: ['center', session?.user.id],
    queryFn: fetchCenterContext,
    enabled: !!session,
  })

  return data
}
