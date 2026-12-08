import { booleano, comoLista, filaONula, numeroONulo, textoONulo } from '@/lib/json'

// ═══════════════════════════════════════════════════════════════════════════
// Verificación de identidad del paciente (Didit en pacientes nuevos y foto
// legacy de la cédula por WhatsApp en los anteriores). Solo el equipo de
// Helios: la clínica no la ve.
// ═══════════════════════════════════════════════════════════════════════════

/** pendiente · leyendo · coincide · no_coincide · no_es_cedula · no_se_pudo_leer · no_se_pudo_bajar */
export type RevisionDeCedula =
  | 'pendiente'
  | 'leyendo'
  | 'coincide'
  | 'no_coincide'
  | 'no_es_cedula'
  | 'no_se_pudo_leer'
  | 'no_se_pudo_bajar'

export type SemaforoKyc = 'alta' | 'media' | 'baja' | 'sin_dato'

export type EstadoKyc =
  | 'creando'
  | 'en_curso'
  | 'aprobado'
  | 'en_revision'
  | 'rechazado'
  | 'abandonado'
  | 'error_proveedor'

export type VerificacionKyc = {
  id: string
  estado: EstadoKyc
  motivo: string | null
  intento: number
  diditSessionId: string | null
  diditEstado: string | null
  diditSincronizadoEl: string | null
  documentoLeido: string | null
  nombreLeido: string | null
  primerNombreLeido: string | null
  apellidoLeido: string | null
  nacimientoLeido: string | null
  cotejoFacial: SemaforoKyc
  pruebaDeVida: SemaforoKyc
  metodoDeVida: string | null
  tipoDocumento: string | null
  paisEmisor: string | null
  advertencias: string[]
  tieneCedula: boolean
  tieneSelfie: boolean
  orden: number | null
  creadaEl: string | null
  resueltaEl: string | null
}

export type FotoDeCedula = {
  /** La tiene en su perfil (si no, su próxima orden la pide). */
  tieneFoto: boolean
  /** True si debe verificarse con Didit; false si es antiguo exento; null en respuestas legacy. */
  kycRequerido: boolean | null
  kycEstadoPerfil: string | null
  kycVerificadoEl: string | null
  /** Verificación más reciente con Didit, o null si nunca inició una o viene de legacy. */
  kyc: VerificacionKyc | null
  /** La última foto manual que mandó (aunque no esté en su perfil), o null si nunca mandó una. */
  ultima: {
    recibidaEl: string | null
    guardada: boolean
    mime: string | null
    revision: RevisionDeCedula
    /** numero · nombre · numero_y_nombre (con `no_coincide`). */
    motivo: string | null
    numeroLeido: string | null
    nombreLeido: string | null
    orden: number | null
  } | null
}

const REVISIONES: ReadonlySet<string> = new Set([
  'pendiente', 'leyendo', 'coincide', 'no_coincide', 'no_es_cedula', 'no_se_pudo_leer', 'no_se_pudo_bajar',
])

const ESTADOS_KYC: ReadonlySet<string> = new Set([
  'creando', 'en_curso', 'aprobado', 'en_revision', 'rechazado', 'abandonado', 'error_proveedor',
])

const SEMAFOROS_KYC: ReadonlySet<string> = new Set(['alta', 'media', 'baja', 'sin_dato'])

function leerSemaforo(v: unknown): SemaforoKyc {
  const s = textoONulo(v)
  return s && SEMAFOROS_KYC.has(s) ? (s as SemaforoKyc) : 'sin_dato'
}

function leerAdvertencias(v: unknown): string[] {
  return comoLista(v)
    .map((item) => {
      if (typeof item === 'string') return item.trim()
      if (typeof item === 'object' && item !== null) {
        const o = item as Record<string, unknown>
        return (
          textoONulo(o.short_description) ??
          textoONulo(o.long_description) ??
          textoONulo(o.risk) ??
          textoONulo(o.message) ??
          ''
        ).trim()
      }
      return ''
    })
    .filter(Boolean)
}

function leerKyc(crudo: unknown): VerificacionKyc | null {
  const k = filaONula(crudo)
  if (!k) return null
  const estado = textoONulo(k.status)
  const id = textoONulo(k.id)
  if (id === null && estado === null) return null

  return {
    id: id ?? '',
    estado: estado && ESTADOS_KYC.has(estado) ? (estado as EstadoKyc) : 'en_curso',
    motivo: textoONulo(k.reason),
    intento: numeroONulo(k.attempt) ?? 1,
    diditSessionId: textoONulo(k.didit_session_id),
    diditEstado: textoONulo(k.didit_status),
    diditSincronizadoEl: textoONulo(k.didit_synced_at),
    documentoLeido: textoONulo(k.extracted_document),
    nombreLeido: textoONulo(k.extracted_name),
    primerNombreLeido: textoONulo(k.extracted_first_name),
    apellidoLeido: textoONulo(k.extracted_last_name),
    nacimientoLeido: textoONulo(k.extracted_birth),
    cotejoFacial: leerSemaforo(k.face_match),
    pruebaDeVida: leerSemaforo(k.liveness),
    metodoDeVida: textoONulo(k.liveness_method),
    tipoDocumento: textoONulo(k.document_type),
    paisEmisor: textoONulo(k.issuing_state),
    advertencias: leerAdvertencias(k.warnings),
    tieneCedula: booleano(k.has_front_image),
    tieneSelfie: booleano(k.has_selfie_image),
    orden: numeroONulo(k.order_number),
    creadaEl: textoONulo(k.created_at),
    resueltaEl: textoONulo(k.resolved_at),
  }
}

/** Lo que devuelve `admin_patient_id_photo`. */
export function leerFotoDeCedula(crudo: unknown): FotoDeCedula {
  const d = filaONula(crudo) ?? {}
  const revision = textoONulo(d.status)
  return {
    tieneFoto: booleano(d.has_photo),
    kycRequerido: typeof d.kyc_required === 'boolean' ? d.kyc_required : null,
    kycEstadoPerfil: textoONulo(d.kyc_status),
    kycVerificadoEl: textoONulo(d.kyc_verified_at),
    kyc: leerKyc(d.kyc),
    ultima: d.photo_id
      ? {
          recibidaEl: textoONulo(d.received_at),
          guardada: booleano(d.stored),
          mime: textoONulo(d.mime),
          revision: revision && REVISIONES.has(revision) ? (revision as RevisionDeCedula) : 'pendiente',
          motivo: textoONulo(d.reason),
          numeroLeido: textoONulo(d.read_number),
          nombreLeido: textoONulo(d.read_name),
          orden: numeroONulo(d.order_number),
        }
      : null,
  }
}

/** La insignia del estado KYC en Didit: qué dice y con qué tono. */
export function insigniaDeKyc(
  estado: EstadoKyc,
  motivo: string | null,
): { texto: string; tono: 'success' | 'error' | 'warning' | 'neutral' } {
  switch (estado) {
    case 'aprobado':
      return { texto: 'Identidad verificada', tono: 'success' }
    case 'en_revision':
      return {
        texto: motivo === 'nombre_no_coincide' ? 'En revisión · nombre distinto' : 'En revisión (Didit)',
        tono: 'warning',
      }
    case 'rechazado':
      if (motivo === 'cedula_distinta') return { texto: 'Rechazada · cédula distinta', tono: 'error' }
      if (motivo === 'menor_de_edad') return { texto: 'Rechazada · menor de edad', tono: 'error' }
      return { texto: 'Rechazada por Didit', tono: 'error' }
    case 'abandonado':
      if (motivo === 'caducado') return { texto: 'Enlace caducado', tono: 'warning' }
      if (motivo === 'reintento') return { texto: 'Reintentada', tono: 'neutral' }
      return { texto: 'Abandonada por el paciente', tono: 'warning' }
    case 'error_proveedor':
      return { texto: 'Error al crear enlace', tono: 'warning' }
    case 'creando':
      return { texto: 'Creando enlace…', tono: 'neutral' }
    default:
      return { texto: 'En curso…', tono: 'neutral' }
  }
}

/** La insignia de un semáforo biométrico (cotejo facial o prueba de vida). */
export function insigniaDeSemaforo(
  nivel: SemaforoKyc,
): { texto: string; tono: 'success' | 'error' | 'warning' | 'neutral' } {
  switch (nivel) {
    case 'alta':
      return { texto: 'Alta', tono: 'success' }
    case 'media':
      return { texto: 'Media', tono: 'warning' }
    case 'baja':
      return { texto: 'Baja', tono: 'error' }
    default:
      return { texto: 'Sin dato', tono: 'neutral' }
  }
}

/** La insignia de la revisión: qué dice y con qué tono. */
export function insigniaDeLaRevision(
  revision: RevisionDeCedula,
  motivo: string | null,
): { texto: string; tono: 'success' | 'error' | 'warning' | 'neutral' } {
  switch (revision) {
    case 'coincide':
      return { texto: 'Coincide con sus datos', tono: 'success' }
    case 'no_coincide':
      return {
        texto:
          motivo === 'numero'
            ? 'El número no coincide'
            : motivo === 'nombre'
              ? 'El nombre no coincide'
              : 'El número y el nombre no coinciden',
        tono: 'error',
      }
    case 'no_es_cedula':
      return { texto: 'No parece una cédula', tono: 'error' }
    case 'no_se_pudo_leer':
      return { texto: 'No se pudo revisar', tono: 'warning' }
    case 'no_se_pudo_bajar':
      return { texto: 'No se pudo descargar', tono: 'warning' }
    default:
      return { texto: 'Revisando…', tono: 'neutral' }
  }
}
