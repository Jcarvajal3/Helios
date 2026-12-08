/**
 * Pruebas unitarias de las utilidades compartidas de Didit.
 *
 *   npx tsx supabase/functions/_shared/didit.test.ts
 */
import {
  MAX_SKEW_SECONDS,
  canonicalize,
  consultarDecisionDidit,
  crearSesionDidit,
  diditDecisionArgs,
  enlaceWhatsApp,
  guardarImagenesDidit,
  hmacHex,
  verificarFirmaDidit,
} from './didit.ts'
import type { Json, StorageClient } from './didit.ts'

let fallos = 0

function comprueba(ok: boolean, titulo: string, detalle = '') {
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — ${detalle}`}`)
}

const SECRETO = 'secreto-de-prueba-didit'
const AHORA = 1_765_000_000

async function main() {
  console.log('canonicalize + verificarFirmaDidit')

  const canon = canonicalize({
    z: [1, { d: 100.0, a: 'ok' }],
    a: { c: 2, b: 1 },
  })
  comprueba(
    JSON.stringify(canon) === '{"a":{"b":1,"c":2},"z":[1,{"a":"ok","d":100}]}',
    'canonicalize ordena claves recursivamente y conserva enteros (100.0 -> 100)',
    JSON.stringify(canon),
  )

  // Con 100.0 en el JSON crudo pero desordenado y con espacios, la firma sobre el texto canónico debe cuadrar.
  const rawConEspacios = `{
    "status": "Approved",
    "session_id": "sess-1",
    "decision": {
      "face_matches": [{ "score": 100.0 }],
      "zeta": true,
      "alpha": 1
    }
  }`
  const canonicoEsperado = JSON.stringify(canonicalize(JSON.parse(rawConEspacios)))
  comprueba(
    canonicoEsperado.includes('"score":100'),
    'el JSON parseado con 100.0 se serializa como 100',
    canonicoEsperado,
  )
  const firmaValida = await hmacHex(SECRETO, canonicoEsperado)

  {
    const r = await verificarFirmaDidit({
      raw: rawConEspacios,
      signature: firmaValida,
      timestamp: String(AHORA - 60),
      secret: SECRETO,
      ahoraSeg: AHORA,
    })
    comprueba(r.ok && r.payload.session_id === 'sess-1', 'firma válida dentro de ventana', JSON.stringify(r))
  }

  {
    const r = await verificarFirmaDidit({
      raw: rawConEspacios,
      signature: firmaValida,
      timestamp: String(AHORA - MAX_SKEW_SECONDS),
      secret: SECRETO,
      ahoraSeg: AHORA,
    })
    comprueba(r.ok, 'límite exacto de 300 s es válido', JSON.stringify(r))
  }

  {
    const r = await verificarFirmaDidit({
      raw: rawConEspacios,
      signature: '0'.repeat(64),
      timestamp: String(AHORA),
      secret: SECRETO,
      ahoraSeg: AHORA,
    })
    comprueba(!r.ok && r.status === 401, 'firma inválida responde 401', JSON.stringify(r))
  }

  {
    const r = await verificarFirmaDidit({
      raw: rawConEspacios,
      signature: firmaValida,
      timestamp: String(AHORA - MAX_SKEW_SECONDS - 1),
      secret: SECRETO,
      ahoraSeg: AHORA,
    })
    comprueba(!r.ok && r.status === 401, 'timestamp > 300 s responde 401', JSON.stringify(r))
  }

  {
    const r = await verificarFirmaDidit({
      raw: rawConEspacios,
      signature: firmaValida,
      timestamp: String(AHORA + MAX_SKEW_SECONDS + 1),
      secret: SECRETO,
      ahoraSeg: AHORA,
    })
    comprueba(!r.ok && r.status === 401, 'timestamp en el futuro > 300 s responde 401', JSON.stringify(r))
  }

  {
    const r = await verificarFirmaDidit({
      raw: rawConEspacios,
      signature: '',
      timestamp: String(AHORA),
      secret: SECRETO,
      ahoraSeg: AHORA,
    })
    comprueba(!r.ok && r.status === 401, 'sin firma responde 401', JSON.stringify(r))
  }

  {
    const r = await verificarFirmaDidit({
      raw: '{json roto',
      signature: firmaValida,
      timestamp: String(AHORA),
      secret: SECRETO,
      ahoraSeg: AHORA,
    })
    comprueba(!r.ok && r.status === 400, 'JSON inválido responde 400', JSON.stringify(r))
  }

  {
    const r = await verificarFirmaDidit({
      raw: '[1, 2, 3]',
      signature: firmaValida,
      timestamp: String(AHORA),
      secret: SECRETO,
      ahoraSeg: AHORA,
    })
    comprueba(!r.ok && r.status === 400, 'JSON no objeto responde 400', JSON.stringify(r))
  }

  console.log('\ndiditDecisionArgs (webhook y sync, sin IP ni AML)')

  const webhookPayload: Json = {
    session_id: 'didit-sess-webhook',
    status: 'Approved',
    event_id: 'evt-1',
    webhook_type: 'status.updated',
    decision: {
      id_verifications: [
        {
          document_number: 'V12345678',
          first_name: 'Ana María',
          last_name: 'Pérez',
          full_name: 'Ana María Pérez',
          date_of_birth: '1992-07-15',
          document_type: 'Identity Card',
          issuing_state: 'VE',
          front_image: 'https://cdn.didit.me/front.jpg',
          portrait_image: 'https://cdn.didit.me/portrait.jpg',
          warnings: [{ short_description: 'Glare on document' }],
        },
      ],
      face_matches: [
        {
          score: 91.5,
          source_image: 'https://cdn.didit.me/face-source.jpg',
          warnings: [{ description: 'Low lighting' }],
        },
      ],
      liveness_checks: [
        {
          score: 88,
          method: 'FLASHING',
          reference_image: 'https://cdn.didit.me/liveness-ref.png',
          warnings: [{ risk: 'Slight motion blur' }],
        },
      ],
      ip_analyses: [
        {
          ip_address: '190.1.2.3',
          device_fingerprint: 'fp-123',
          is_vpn_or_tor: true,
          warnings: [{ short_description: 'VPN detected (DEBE IGNORARSE)' }],
        },
      ],
      aml_screenings: [
        {
          warnings: [{ short_description: 'PEP match (DEBE IGNORARSE)' }],
        },
      ],
    },
  }

  {
    const { rpcArgs, frontImageUrl, portraitImageUrl } = diditDecisionArgs(webhookPayload, {
      signals: { source: 'webhook' },
    })
    comprueba(rpcArgs.p_session_id === 'didit-sess-webhook', 'webhook: session_id')
    comprueba(rpcArgs.p_status === 'Approved', 'webhook: status')
    comprueba(rpcArgs.p_document === 'V12345678', 'webhook: p_document')
    comprueba(rpcArgs.p_first_name === 'Ana María' && rpcArgs.p_last_name === 'Pérez', 'webhook: nombres')
    comprueba(rpcArgs.p_full_name === 'Ana María Pérez', 'webhook: full_name')
    comprueba(rpcArgs.p_birth_date === '1992-07-15', 'webhook: fecha de nacimiento ISO')
    comprueba(rpcArgs.p_face_match_score === 91.5, 'webhook: face_match_score')
    comprueba(rpcArgs.p_liveness_score === 88 && rpcArgs.p_liveness_method === 'FLASHING', 'webhook: liveness')
    comprueba(rpcArgs.p_document_type === 'Identity Card' && rpcArgs.p_issuing_state === 'VE', 'webhook: documento y país')
    comprueba(
      rpcArgs.p_warnings.length === 3 &&
        !rpcArgs.p_warnings.some((w) => w.includes('VPN') || w.includes('PEP')),
      'webhook: warnings ignora ip_analyses y aml_screenings',
      JSON.stringify(rpcArgs.p_warnings),
    )
    const signalsJson = JSON.stringify(rpcArgs.p_signals)
    comprueba(
      rpcArgs.p_signals.provider === 'didit' &&
        rpcArgs.p_signals.event_id === 'evt-1' &&
        rpcArgs.p_signals.webhook_type === 'status.updated' &&
        rpcArgs.p_signals.source === 'webhook' &&
        !signalsJson.includes('190.1.2.3') &&
        !signalsJson.includes('fp-123'),
      'webhook: p_signals sin datos de IP ni dispositivo',
      signalsJson,
    )
    comprueba(frontImageUrl === 'https://cdn.didit.me/front.jpg', 'webhook: frontImageUrl')
    comprueba(
      portraitImageUrl === 'https://cdn.didit.me/liveness-ref.png',
      'webhook: portraitImageUrl prioriza liveness.reference_image',
      String(portraitImageUrl),
    )
  }

  // Forma API sync (pelado, sin `decision`) + fallbacks
  const syncPayload: Json = {
    status: 'In Review',
    id_verifications: [
      {
        identification_number: 'E84123456',
        full_name: 'Carlos Ruiz',
        date_of_birth: '15/07/1992', // no ISO -> null
        front_image: 'ftp://invalido',
        portrait_image: 'https://cdn.didit.me/id-portrait.jpg',
      },
    ],
    face_matches: [{ score: Number.NaN }],
    liveness_checks: [{ score: 0, method: 'PASSIVE' }],
    ip_analyses: [{ warnings: [{ short_description: 'Proxy (ignorar)' }] }],
    aml_screenings: [{ warnings: [{ description: 'Sanction (ignorar)' }] }],
  }

  {
    const { rpcArgs, frontImageUrl, portraitImageUrl } = diditDecisionArgs(syncPayload, {
      sessionId: 'sess-desde-base',
      signals: { source: 'api_sync' },
    })
    comprueba(rpcArgs.p_session_id === 'sess-desde-base', 'sync: impone sessionId de la base')
    comprueba(rpcArgs.p_status === 'In Review', 'sync: status')
    comprueba(rpcArgs.p_document === 'E84123456', 'sync: fallback a identification_number')
    comprueba(rpcArgs.p_birth_date === null, 'sync: fecha no ISO pasa como null', String(rpcArgs.p_birth_date))
    comprueba(rpcArgs.p_face_match_score === null, 'sync: score no finito pasa como null')
    comprueba(rpcArgs.p_liveness_score === 0, 'sync: score 0 se conserva')
    comprueba(rpcArgs.p_warnings.length === 0, 'sync: ignora warnings de ip_analyses y aml_screenings')
    comprueba(rpcArgs.p_signals.source === 'api_sync', 'sync: signals.source')
    comprueba(frontImageUrl === null, 'sync: rechaza URL no HTTP')
    comprueba(portraitImageUrl === 'https://cdn.didit.me/id-portrait.jpg', 'sync: fallback a id.portrait_image')
  }

  console.log('\nenlaceWhatsApp')
  comprueba(enlaceWhatsApp('+58 414-1234567') === 'https://wa.me/584141234567', '+58 414-1234567 -> https://wa.me/584141234567')
  comprueba(enlaceWhatsApp('04141234567') === 'https://wa.me/04141234567', 'limpia cualquier no-dígito')
  comprueba(enlaceWhatsApp('') === null && enlaceWhatsApp(null) === null && enlaceWhatsApp('1234567') === null, 'vacío o < 8 dígitos -> null')

  console.log('\ncrearSesionDidit y consultarDecisionDidit')
  {
    let capturadoUrl = ''
    let capturadoHeaders: Record<string, string> = {}
    let capturadoBody: Record<string, unknown> = {}
    const sesion = await crearSesionDidit({
      apiKey: 'k-test',
      workflowId: 'wf-1',
      verificationId: 'ver-1',
      callbackUrl: 'https://conhelios.com/verificacion',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturadoUrl = String(url)
        capturadoHeaders = (init?.headers ?? {}) as Record<string, string>
        capturadoBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return new Response(JSON.stringify({ session_id: 's-new', url: 'https://verify.didit.me/session/s-new' }), {
          status: 200,
        })
      }) as typeof fetch,
    })
    comprueba(sesion.sessionId === 's-new' && sesion.sessionUrl === 'https://verify.didit.me/session/s-new', 'crearSesionDidit extrae sessionId y sessionUrl')
    comprueba(
      capturadoUrl === 'https://verification.didit.me/v3/session/' &&
        capturadoHeaders['x-api-key'] === 'k-test' &&
        capturadoBody.workflow_id === 'wf-1' &&
        capturadoBody.vendor_data === 'ver-1' &&
        capturadoBody.callback === 'https://conhelios.com/verificacion' &&
        !('expected_details' in capturadoBody),
      'crearSesionDidit manda x-api-key y cuerpo sin expected_details',
      JSON.stringify({ capturadoUrl, capturadoHeaders, capturadoBody }),
    )
  }

  {
    const decision = await consultarDecisionDidit({
      apiKey: 'k-test',
      sessionId: 's/1',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        comprueba(String(url) === 'https://verification.didit.me/v3/session/s%2F1/decision/', 'codifica sessionId en URL')
        comprueba((init?.headers as Record<string, string>)['x-api-key'] === 'k-test', 'envía x-api-key en GET')
        return new Response(JSON.stringify({ status: 'Approved' }), { status: 200 })
      }) as typeof fetch,
    })
    comprueba(decision.status === 'Approved', 'consultarDecisionDidit devuelve JSON')
  }

  console.log('\nguardarImagenesDidit')
  {
    const subidos: Array<{ path: string; contentType?: string }> = []
    const borrados: string[] = []
    const dbMock: StorageClient = {
      storage: {
        from: () => ({
          async upload(path, _bytes, opts) {
            subidos.push({ path, contentType: opts?.contentType })
            return { error: null }
          },
          async remove(paths) {
            borrados.push(...paths)
            return { error: null }
          },
        }),
      },
    }
    const fetchMock = (async (url: string | URL | Request) => {
      const isFront = String(url).includes('front')
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': isFront ? 'image/png' : 'image/webp' },
      })
    }) as typeof fetch

    let rpcArgsCapturados: Record<string, unknown> = {}
    await guardarImagenesDidit({
      db: dbMock,
      rpc: async (_fn, args) => {
        rpcArgsCapturados = args
        return true as never
      },
      profileId: 'prof-1',
      verificationId: 'ver-1',
      frontImageUrl: 'https://cdn.didit.me/front',
      portraitImageUrl: 'https://cdn.didit.me/selfie',
      fetchImpl: fetchMock,
    })
    comprueba(
      subidos.some((s) => s.path === 'prof-1/didit_ver-1_cedula.png' && s.contentType === 'image/png') &&
        subidos.some((s) => s.path === 'prof-1/didit_ver-1_selfie.webp' && s.contentType === 'image/webp'),
      'sube frente y selfie con extensión deducida',
      JSON.stringify(subidos),
    )
    comprueba(
      rpcArgsCapturados.p_front_path === 'prof-1/didit_ver-1_cedula.png' &&
        rpcArgsCapturados.p_selfie_path === 'prof-1/didit_ver-1_selfie.webp' &&
        borrados.length === 0,
      'registra rutas en helios_kyc_store_images sin borrar cuando devuelve true',
      JSON.stringify(rpcArgsCapturados),
    )

    // Cuando helios_kyc_store_images devuelve false (demo purgado), limpia Storage.
    await guardarImagenesDidit({
      db: dbMock,
      rpc: async () => false as never,
      profileId: 'prof-1',
      verificationId: 'ver-2',
      frontImageUrl: 'https://cdn.didit.me/front',
      portraitImageUrl: null,
      fetchImpl: fetchMock,
    })
    comprueba(
      borrados.includes('prof-1/didit_ver-2_cedula.png'),
      'si rpc devuelve false borra de Storage las rutas subidas',
      JSON.stringify(borrados),
    )
  }

  console.log(fallos === 0 ? '\nTODO BIEN' : `\n${fallos} FALLOS`)
  process.exit(fallos === 0 ? 0 : 1)
}

main()
