import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'

import { supabase } from '@/lib/supabase'
import { leerEspecialidadesDelMedico, leerInteresados, leerOrigenes, leerTablero } from './directorioDeMedicos'
import { leerPruebaAB } from './pruebaAB'

// ═══════════════════════════════════════════════════════════════════════════
// La lectura y la escritura del Directorio de médicos del superadmin.
// ═══════════════════════════════════════════════════════════════════════════

const CLAVE = ['admin-directorio-medicos'] as const

/** Cuánto tarda en verse un clic nuevo con la pantalla abierta. */
export const RELECTURA_MS = 30_000

/** Cuántos interesados trae la lista, los más recientes: la pantalla avisa si llega al tope. */
export const TOPE_DE_INTERESADOS = 200

/**
 * Cada clínica con su tarjeta, su ficha y sus clics, y el total por día.
 *
 * Se relee sola cada 30 s con la pestaña delante, y en el acto al volver a
 * ella: los clics llegan mientras se mira. Con la pestaña oculta no pregunta
 * (el panel apaga por defecto el refresco al volver, ver `__root.tsx`).
 */
export function consultaDirectorio() {
  return queryOptions({
    queryKey: [...CLAVE, 'tablero'],
    refetchInterval: RELECTURA_MS,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_directorio')
      if (error) throw error
      return leerTablero(data)
    },
  })
}

/**
 * La especialidad principal de un médico y las otras en las que sale, para su
 * perfil. La leen el super admin y el capacitador (`admin_medico_especialidades`).
 */
export function consultaEspecialidadesDelMedico(merchantId: string) {
  return queryOptions({
    queryKey: [...CLAVE, 'especialidades', merchantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_medico_especialidades', { p_merchant_id: merchantId })
      if (error) throw error
      return leerEspecialidadesDelMedico(data)
    },
  })
}

/**
 * Reemplaza las otras especialidades de un médico (las de la lista y las
 * escritas a mano), y nada más de su tarjeta
 * (`admin_medico_especialidades_guardar`): el super admin y el capacitador.
 */
export async function guardarOtrasEspecialidades(merchantId: string, otras: string[], nombres: string[]): Promise<void> {
  const { error } = await supabase.rpc('admin_medico_especialidades_guardar', {
    p_merchant_id: merchantId,
    p_otras: otras,
    p_nombres: nombres,
  })
  if (error) throw error
  avisarALosBuscadores()
}

/**
 * Quien escribió al WhatsApp de Helios desde una tarjeta, el más reciente
 * primero, con su estado (si ya es paciente de ese médico). Sin médico, los
 * de todos; con él, solo los suyos (la ficha). Se relee como el tablero: un
 * interesado llega mientras se mira.
 */
export function consultaInteresados(merchantId?: string) {
  return queryOptions({
    queryKey: [...CLAVE, 'interesados', merchantId ?? 'todos'],
    refetchInterval: RELECTURA_MS,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_directorio_interesados', {
        p_merchant_id: merchantId ?? null,
        p_limit: TOPE_DE_INTERESADOS,
      })
      if (error) throw error
      return leerInteresados(data)
    },
  })
}

/**
 * De dónde llegan los clics públicos de los últimos 30 días: por fuente
 * (Google, ChatGPT, Instagram…), por página de entrada y por página del
 * clic. Se relee como el tablero.
 */
export function consultaOrigenes() {
  return queryOptions({
    queryKey: [...CLAVE, 'origenes'],
    refetchInterval: RELECTURA_MS,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_directorio_origenes', { p_dias: 30 })
      if (error) throw error
      return leerOrigenes(data)
    },
  })
}

/**
 * La prueba A/B del directorio (docs/06): `/directorio` contra `/consultas`
 * entre `desde` y `hasta`, días de Caracas, los dos incluidos. Se relee como
 * el tablero; al cambiar de rango se queda lo anterior en pantalla hasta que
 * llega lo nuevo.
 */
export function consultaPruebaAB({
  desde,
  hasta,
  excluirOtro = false,
}: {
  desde: string
  hasta: string
  excluirOtro?: boolean
}) {
  return queryOptions({
    queryKey: [...CLAVE, 'ab', desde, hasta, excluirOtro],
    refetchInterval: RELECTURA_MS,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_directorio_ab', {
        p_desde: desde,
        p_hasta: hasta,
        p_excluir_otro: excluirOtro,
      })
      if (error) throw error
      return leerPruebaAB(data)
    },
  })
}

/**
 * Publica u oculta una clínica, o corrige su tarjeta. La base rechaza, con
 * un mensaje que se puede enseñar tal cual, publicar una clínica que no se
 * puede publicar y un dato fuera de medida.
 */
export async function guardarTarjeta(merchantId: string, cambios: Record<string, string | string[] | boolean>): Promise<void> {
  const { error } = await supabase.rpc('admin_directorio_guardar', {
    p_merchant_id: merchantId,
    p_cambios: cambios,
  })
  if (error) throw error
  avisarALosBuscadores()
}

/**
 * Avisa a IndexNow (`/api/indexnow`) de que el directorio cambió. No se
 * espera ni se avisa de un fallo: guardar ya salió bien, y si el aviso no
 * llega, el buscador lo verá en su próximo rastreo.
 */
function avisarALosBuscadores(): void {
  void supabase.auth
    .getSession()
    .then(({ data }) => {
      const token = data.session?.access_token
      if (!token) return
      return fetch('/api/indexnow', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
    })
    .catch(() => undefined)
}

export function refrescarDirectorio(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: CLAVE })
}
