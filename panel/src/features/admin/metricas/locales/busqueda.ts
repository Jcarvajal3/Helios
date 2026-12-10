import { comoId } from '@/lib/busqueda'

// ═══════════════════════════════════════════════════════════════════════════
// Las claves propias de la pestaña Locales en la URL de `/admin/metricas`.
// Nunca `vista`, `semana` ni `local`: son del marco. El marco solo llama a
// `validarLocales` cuando Locales es la pestaña activa, así que otra pestaña
// puede usar la misma palabra sin chocar.
//
// Cada clave pasa validada o no pasa (`@/lib/busqueda`): `undefined` es «como
// si no viniera» y la pestaña usa su valor por defecto.
// ═══════════════════════════════════════════════════════════════════════════

export type BusquedaLocales = {
  /** Filtra la vista por un centro médico (UUID) o solo médicos independientes (`'independientes'`). */
  centro?: string
}

export function validarLocales(raw: Record<string, unknown>): BusquedaLocales {
  if (raw.centro === 'independientes') return { centro: 'independientes' }
  const id = comoId(raw.centro)
  return id ? { centro: id } : {}
}
