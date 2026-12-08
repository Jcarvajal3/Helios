/**
 * Pruebas de la verificación de identidad (Didit y foto legacy de la cédula)
 * en la ficha del paciente.
 *
 *   npx tsx src/features/admin/pacientes/cedula.test.ts
 *
 * Lo que se vigila: compatibilidad legacy, lectura de respuestas completas de
 * Didit (`aprobado`, `en_revision` con advertencias, `rechazado` por cédula
 * distinta), paciente exento anterior a Didit e insignias de estado y semáforo.
 */
import {
  insigniaDeKyc,
  insigniaDeLaRevision,
  insigniaDeSemaforo,
  leerFotoDeCedula,
} from './cedula'

let fallos = 0

function comprueba(ok: boolean, titulo: string, detalle = '') {
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — ${detalle}`}`)
}

console.log('── Respuesta legacy (solo foto de WhatsApp) ─────────────────')
{
  const nunca = leerFotoDeCedula({ has_photo: false, needs_photo: true })
  comprueba(
    !nunca.tieneFoto &&
      nunca.ultima === null &&
      nunca.kyc === null &&
      nunca.kycRequerido === null,
    'sin ninguna foto y respuesta legacy, kyc y kycRequerido son null',
  )

  const leida = leerFotoDeCedula({
    has_photo: true,
    photo_id: 'f1',
    received_at: '2026-11-02T15:00:00Z',
    stored: true,
    mime: 'image/jpeg',
    status: 'no_coincide',
    reason: 'numero',
    read_number: 'V-9.999.999',
    read_name: 'JOSE PEREZ',
    order_number: 41,
  })
  comprueba(
    leida.tieneFoto &&
      leida.kyc === null &&
      leida.kycRequerido === null &&
      leida.ultima?.guardada === true &&
      leida.ultima.revision === 'no_coincide' &&
      leida.ultima.motivo === 'numero' &&
      leida.ultima.orden === 41 &&
      leida.ultima.numeroLeido === 'V-9.999.999',
    'una foto legacy leída conserva sus campos y kyc es null',
    JSON.stringify(leida),
  )

  const rara = leerFotoDeCedula({ has_photo: false, photo_id: 'f2', status: 'otra_cosa' })
  comprueba(
    rara.ultima?.revision === 'pendiente' && rara.ultima.guardada === false,
    'una revisión legacy desconocida no rompe',
  )

  comprueba(insigniaDeLaRevision('coincide', null).tono === 'success', 'coincide, en verde')
  comprueba(insigniaDeLaRevision('no_coincide', 'nombre').texto === 'El nombre no coincide', 'el nombre')
  comprueba(
    insigniaDeLaRevision('no_coincide', 'numero_y_nombre').texto === 'El número y el nombre no coinciden',
    'los dos, en plural',
  )
  comprueba(insigniaDeLaRevision('no_es_cedula', null).tono === 'error', 'lo que no es una cédula, en rojo')
  comprueba(insigniaDeLaRevision('leyendo', null).texto === 'Revisando…', 'mientras se lee')
}

console.log('\n── Paciente antiguo exento (kyc_required: false) ─────────────')
{
  const exento = leerFotoDeCedula({
    has_photo: false,
    needs_photo: false,
    kyc_required: false,
    kyc_status: null,
    kyc_verified_at: null,
    kyc: null,
  })
  comprueba(
    exento.kycRequerido === false &&
      exento.kyc === null &&
      exento.ultima === null &&
      !exento.tieneFoto,
    'paciente exento se distingue del paciente sin respuesta legacy',
    JSON.stringify(exento),
  )
}

console.log('\n── Respuestas Didit completas ───────────────────────────────')
{
  const aprobado = leerFotoDeCedula({
    has_photo: true,
    needs_photo: false,
    kyc_required: true,
    kyc_status: 'aprobado',
    kyc_verified_at: '2026-12-07T18:10:00Z',
    kyc: {
      id: 'k1',
      status: 'aprobado',
      reason: null,
      attempt: 1,
      didit_session_id: 'didit-sess-1',
      didit_status: 'Approved',
      didit_synced_at: '2026-12-07T18:09:59Z',
      extracted_document: 'V20000201',
      extracted_name: 'ANA MARIA PEREZ',
      extracted_first_name: 'ANA MARIA',
      extracted_last_name: 'PEREZ',
      extracted_birth: '1994-05-12',
      face_match: 'alta',
      liveness: 'alta',
      liveness_method: 'PASSIVE',
      document_type: 'NATIONAL_ID',
      issuing_state: 'VEN',
      warnings: [],
      has_front_image: true,
      has_selfie_image: true,
      order_number: 7102,
      created_at: '2026-12-07T18:05:00Z',
      resolved_at: '2026-12-07T18:10:00Z',
    },
  })

  comprueba(
    aprobado.tieneFoto &&
      aprobado.kycRequerido === true &&
      aprobado.kycEstadoPerfil === 'aprobado' &&
      aprobado.kycVerificadoEl === '2026-12-07T18:10:00Z' &&
      aprobado.kyc !== null &&
      aprobado.kyc.estado === 'aprobado' &&
      aprobado.kyc.motivo === null &&
      aprobado.kyc.documentoLeido === 'V20000201' &&
      aprobado.kyc.nombreLeido === 'ANA MARIA PEREZ' &&
      aprobado.kyc.cotejoFacial === 'alta' &&
      aprobado.kyc.pruebaDeVida === 'alta' &&
      aprobado.kyc.tieneCedula &&
      aprobado.kyc.tieneSelfie &&
      aprobado.kyc.orden === 7102 &&
      aprobado.kyc.advertencias.length === 0,
    'verificación aprobada completa',
    JSON.stringify(aprobado),
  )

  const enRevision = leerFotoDeCedula({
    has_photo: true,
    needs_photo: false,
    kyc_required: true,
    kyc_status: 'en_revision',
    kyc_verified_at: '2026-12-07T18:20:00Z',
    kyc: {
      id: 'k2',
      status: 'en_revision',
      reason: 'en_revision_didit',
      attempt: 1,
      didit_session_id: 'didit-sess-2',
      didit_status: 'In Review',
      didit_synced_at: '2026-12-07T18:20:00Z',
      extracted_document: 'V18123456',
      extracted_name: 'CARLOS RUIZ',
      extracted_first_name: 'CARLOS',
      extracted_last_name: 'RUIZ',
      extracted_birth: '1988-02-01',
      face_match: 'media',
      liveness: 'alta',
      liveness_method: 'PASSIVE',
      document_type: 'NATIONAL_ID',
      issuing_state: 'VEN',
      warnings: ['LOW_LIGHT', 'GLARE_ON_DOCUMENT'],
      has_front_image: true,
      has_selfie_image: true,
      order_number: 7105,
      created_at: '2026-12-07T18:15:00Z',
      resolved_at: '2026-12-07T18:20:00Z',
    },
  })

  comprueba(
    enRevision.kyc?.estado === 'en_revision' &&
      enRevision.kyc.motivo === 'en_revision_didit' &&
      enRevision.kyc.cotejoFacial === 'media' &&
      enRevision.kyc.pruebaDeVida === 'alta' &&
      enRevision.kyc.advertencias.length === 2 &&
      enRevision.kyc.advertencias[0] === 'LOW_LIGHT',
    'verificación en_revision con warnings y semáforos',
    JSON.stringify(enRevision),
  )

  const rechazado = leerFotoDeCedula({
    has_photo: false,
    needs_photo: true,
    kyc_required: true,
    kyc_status: null,
    kyc_verified_at: null,
    kyc: {
      id: 'k3',
      status: 'rechazado',
      reason: 'cedula_distinta',
      attempt: 2,
      didit_session_id: 'didit-sess-3',
      didit_status: 'Approved',
      didit_synced_at: '2026-12-07T18:30:00Z',
      extracted_document: 'V99999999',
      extracted_name: 'OTRA PERSONA',
      extracted_first_name: 'OTRA',
      extracted_last_name: 'PERSONA',
      extracted_birth: '1990-01-01',
      face_match: 'baja',
      liveness: 'sin_dato',
      liveness_method: null,
      document_type: 'NATIONAL_ID',
      issuing_state: 'VEN',
      warnings: ['DOCUMENT_MISMATCH'],
      has_front_image: true,
      has_selfie_image: false,
      order_number: 7110,
      created_at: '2026-12-07T18:25:00Z',
      resolved_at: '2026-12-07T18:30:00Z',
    },
  })

  comprueba(
    rechazado.kyc?.estado === 'rechazado' &&
      rechazado.kyc.motivo === 'cedula_distinta' &&
      rechazado.kyc.intento === 2 &&
      rechazado.kyc.cotejoFacial === 'baja' &&
      rechazado.kyc.pruebaDeVida === 'sin_dato' &&
      rechazado.kyc.tieneCedula &&
      !rechazado.kyc.tieneSelfie,
    'verificación rechazada por cédula distinta',
    JSON.stringify(rechazado),
  )
}

console.log('\n── Insignias KYC y semáforos ────────────────────────────────')
{
  comprueba(insigniaDeKyc('aprobado', null).tono === 'success', 'aprobado en verde')
  comprueba(
    insigniaDeKyc('en_revision', 'nombre_no_coincide').tono === 'warning' &&
      insigniaDeKyc('en_revision', 'nombre_no_coincide').texto.includes('nombre'),
    'en_revision por nombre en ámbar',
  )
  comprueba(
    insigniaDeKyc('rechazado', 'cedula_distinta').tono === 'error' &&
      insigniaDeKyc('rechazado', 'cedula_distinta').texto.includes('cédula distinta'),
    'rechazado por cédula distinta en rojo',
  )
  comprueba(insigniaDeKyc('abandonado', 'caducado').tono === 'warning', 'abandonado por caducidad en ámbar')
  comprueba(insigniaDeKyc('en_curso', null).tono === 'neutral', 'en_curso en neutro')

  comprueba(
    insigniaDeSemaforo('alta').tono === 'success' && insigniaDeSemaforo('alta').texto === 'Alta',
    'semáforo alta',
  )
  comprueba(
    insigniaDeSemaforo('media').tono === 'warning' && insigniaDeSemaforo('media').texto === 'Media',
    'semáforo media',
  )
  comprueba(
    insigniaDeSemaforo('baja').tono === 'error' && insigniaDeSemaforo('baja').texto === 'Baja',
    'semáforo baja',
  )
  comprueba(
    insigniaDeSemaforo('sin_dato').tono === 'neutral' && insigniaDeSemaforo('sin_dato').texto === 'Sin dato',
    'semáforo sin_dato',
  )
}

console.log(fallos === 0 ? '\nTODO BIEN' : `\n${fallos} FALLOS`)
process.exit(fallos === 0 ? 0 : 1)
