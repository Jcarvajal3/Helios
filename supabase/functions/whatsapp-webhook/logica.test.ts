/**
 * Pruebas de lo que el webhook entiende de cada mensaje.
 *
 *   npx tsx supabase/functions/whatsapp-webhook/logica.test.ts
 */
import {
  codigoDelDirectorio,
  decisionDelBoton,
  decisionDelTexto,
  esCortesia,
  esRuidoDeDesconocido,
  extraerEventos,
  horaDelEstado,
  igualSeguro,
  normalizar,
  reintentoKycDelBoton,
  varianteDelDirectorio,
} from './logica.ts'

let fallos = 0

function comprueba(ok: boolean, titulo: string, detalle = '') {
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — ${detalle}`}`)
}

const ID = '3f1c2a9e-7b4d-4c1e-9a2b-1d2e3f4a5b6c'

console.log('Los eventos')

const cloud = {
  object: 'whatsapp_business_account',
  entry: [
    {
      id: 'WABA',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            contacts: [{ wa_id: '584141234567', profile: { name: 'José' } }],
            messages: [
              { id: 'wamid.T', from: '584141234567', type: 'text', text: { body: 'Sí' } },
              {
                id: 'wamid.I',
                from: '584141234567',
                type: 'interactive',
                interactive: { type: 'button_reply', button_reply: { id: `confirmar:${ID}`, title: 'Sí, acepto' } },
              },
              {
                id: 'wamid.B',
                from: '584141234567',
                type: 'button',
                button: { payload: `rechazar:${ID}`, text: 'No' },
              },
            ],
            statuses: [
              {
                id: 'wamid.S',
                status: 'failed',
                timestamp: '1759690800',
                errors: [{ code: 131026, title: 'Message undeliverable' }],
              },
            ],
          },
        },
      ],
    },
  ],
}

const eventos = extraerEventos(cloud)
const mensajes = eventos.filter((e) => e.kind === 'message')
const estados = eventos.filter((e) => e.kind === 'status')
comprueba(mensajes.length === 3 && estados.length === 1, 'tres mensajes y un estado', JSON.stringify(eventos))

const [t, i, b] = mensajes
comprueba(t?.kind === 'message' && t.texto === 'Sí' && t.boton === null, 'un texto')
comprueba(
  i?.kind === 'message' && i.boton === `confirmar:${ID}` && i.texto === 'Sí, acepto',
  'un botón interactivo',
)
comprueba(b?.kind === 'message' && b.boton === `rechazar:${ID}` && b.texto === 'No', 'un botón de plantilla')

const s = estados[0]
comprueba(
  s?.kind === 'status' && s.status === 'failed' && s.error?.code === 131026 && s.timestamp === '1759690800',
  'un estado con su error',
)
comprueba(horaDelEstado('1759690800') === '2025-10-05T19:00:00.000Z', 'la hora de un estado')
comprueba(horaDelEstado(null) === null && horaDelEstado('ayer') === null, 'una hora rara es null')

const onPremise = { messages: [{ id: 'wamid.P', from: '58414', type: 'text', text: { body: 'hola' } }] }
comprueba(extraerEventos(onPremise).length === 1, 'el formato on-premise también')
comprueba(extraerEventos(null).length === 0 && extraerEventos('x').length === 0, 'basura: nada')
comprueba(
  extraerEventos({ entry: [{ changes: [{ value: { messages: [{ type: 'text' }] } }] }] }).length === 0,
  'un mensaje sin id ni remitente se ignora',
)

const conFoto = {
  messages: [
    { id: 'wamid.F', from: '58414', type: 'image', image: { id: 'media-9', mime_type: 'image/jpeg', sha256: 'x' } },
    { id: 'wamid.D', from: '58414', type: 'document', document: { id: 'media-10', mime_type: 'application/pdf', filename: 'pago.pdf' } },
  ],
}
const [foto, pdf] = extraerEventos(conFoto)
comprueba(
  foto.kind === 'message' && foto.adjunto?.id === 'media-9' && foto.adjunto.mime === 'image/jpeg',
  'una foto trae su adjunto',
)
comprueba(pdf.kind === 'message' && pdf.adjunto?.mime === 'application/pdf', 'un PDF también')
comprueba(
  extraerEventos(onPremise).every((e) => e.kind === 'message' && e.adjunto === null),
  'un texto no trae adjunto',
)

console.log('\nLas decisiones')
comprueba(decisionDelBoton(`confirmar:${ID}`)?.decision === 'si', 'confirmar es sí')
comprueba(decisionDelBoton(`rechazar:${ID.toUpperCase()}`)?.chargeId === ID, 'el id va en minúsculas')
comprueba(decisionDelBoton(`rechazar:${ID}`)?.decision === 'no', 'rechazar es no')
comprueba(decisionDelBoton('confirmar:123') === null && decisionDelBoton(null) === null, 'un botón ajeno no decide')

comprueba(reintentoKycDelBoton(`kyc_reintentar:${ID}`)?.chargeId === ID, 'kyc_reintentar devuelve el chargeId')
comprueba(
  reintentoKycDelBoton(`  KYC_REINTENTAR:${ID.toUpperCase()}  `)?.chargeId === ID,
  'kyc_reintentar es insensible a mayúsculas y devuelve minúsculas',
)
comprueba(
  reintentoKycDelBoton('kyc_reintentar:123') === null &&
    reintentoKycDelBoton(`confirmar:${ID}`) === null &&
    reintentoKycDelBoton('') === null &&
    reintentoKycDelBoton(null) === null,
  'kyc_reintentar rechaza botones inválidos o ajenos',
)

for (const si of ['Sí', 'si', 'SI', 'sí!', ' Sí, acepto ', 'Acepto', 'si acepto 👍']) {
  comprueba(decisionDelTexto(si) === 'si', `«${si}» es sí`)
}
for (const no of ['No', 'NO.', 'no acepto']) {
  comprueba(decisionDelTexto(no) === 'no', `«${no}» es no`)
}
for (const nada of ['si claro pero tengo una duda', 'hola', '1234', '', 'nop', 'sii']) {
  comprueba(decisionDelTexto(nada) === null, `«${nada}» no decide nada`)
}
comprueba(normalizar('  ¡Sí,   ACEPTO! ') === 'si acepto', 'normalizar')
// La moneda (bot.ts / datos.ts): el título del botón se normaliza a palabras;
// los símbolos se pierden, por eso `leerMoneda` mira «$» y «€» en crudo.
comprueba(normalizar('Dólares (USD)') === 'dolares usd' && normalizar('Euros (EUR)') === 'euros eur', 'normalizar los botones de moneda')
comprueba(normalizar('€80') === '80' && normalizar('$') === '', 'normalizar quita $ y €')
for (const moneda of ['euros', 'dólares', '€', 'USD']) {
  comprueba(decisionDelTexto(moneda) === null, `«${moneda}» no decide nada`)
}

console.log('\nEl código del directorio')
const DESDE_LA_PAGINA = 'Hola, quiero agendar una consulta con la Dra. Ana Pérez. (Código DIR-7K2P)'
comprueba(codigoDelDirectorio(DESDE_LA_PAGINA) === 'DIR-7K2P', 'el mensaje que escribe la página', String(codigoDelDirectorio(DESDE_LA_PAGINA)))
for (const [entra, sale] of [
  ['DIR-7K2P', 'DIR-7K2P'],
  ['dir-7k2p', 'DIR-7K2P'],
  ['  DIR-ABCD  ', 'DIR-ABCD'],
  ['código: Dir-9zzz, gracias', 'DIR-9ZZZ'],
  ['DIR - 7K2P', 'DIR-7K2P'],
  ['(DIR-2345)', 'DIR-2345'],
] as const) {
  comprueba(codigoDelDirectorio(entra) === sale, `«${entra}» → ${sale}`, String(codigoDelDirectorio(entra)))
}
for (const nada of [
  'DIR-0O1I', // sin 0, O, 1 ni I
  'DIR-7K2L', // sin L
  'DIRECTOR',
  'el director me dijo',
  'DIR-7K2', // tres caracteres
  'DIR-7K2PQ', // cinco caracteres
  'XDIR-7K2P',
  'DIR7K2P',
  'hola',
  '',
  null,
  undefined,
]) {
  comprueba(codigoDelDirectorio(nada) === null, `«${nada}» no es un código`, String(codigoDelDirectorio(nada)))
}

console.log('\nLa variante de la prueba A/B del directorio')
const DESDE_LA_PAGINA_B = 'Hola, quiero agendar una consulta con la Dra. Ana Pérez. (Código DIR-7K2P-B)'
comprueba(codigoDelDirectorio(DESDE_LA_PAGINA_B) === 'DIR-7K2P', 'el código de B sigue siendo DIR-7K2P', String(codigoDelDirectorio(DESDE_LA_PAGINA_B)))
comprueba(varianteDelDirectorio(DESDE_LA_PAGINA_B) === 'b', 'el mensaje que escribe la página de B → b')
comprueba(varianteDelDirectorio(DESDE_LA_PAGINA) === 'a', 'el mensaje que escribe la página de A → a')
for (const [entra, sale] of [
  ['DIR-7K2P-B', 'b'],
  ['dir-7k2p-b', 'b'],
  ['dir-7k2p - b', 'b'],
  ['DIR - 7K2P -B', 'b'],
  ['DIR-7K2P- B, gracias', 'b'],
  ['(DIR-7K2P-B).', 'b'],
  ['DIR-7K2P', 'a'],
  ['DIR-7K2P-A', 'a'],
  ['DIR-7K2P-BX', 'a'], // otra cosa, no la variante
  ['DIR-7K2P - Buenos días', 'a'],
  ['DIR-7K2P B', 'a'], // sin guion
  ['B-DIR-7K2P', 'a'],
  ['DIR-0O1I-B', 'a'], // no es un código
  ['hola -B', 'a'],
  ['', 'a'],
  [null, 'a'],
  [undefined, 'a'],
] as const) {
  comprueba(varianteDelDirectorio(entra) === sale, `«${entra}» → ${sale}`, varianteDelDirectorio(entra))
}

console.log('\nLos ecos de la app WhatsApp Business')
{
  const eventos = extraerEventos({
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        field: 'smb_message_echoes',
        value: {
          messaging_product: 'whatsapp',
          message_echoes: [
            { from: '584120000000', to: '584140009501', id: 'wamid.eco1', timestamp: '1', type: 'text', text: { body: 'Hola, te escribo yo' } },
            { from: '584120000000', id: 'wamid.sin_to', type: 'text' },
          ],
        },
      }],
    }],
  })
  comprueba(eventos.length === 1, 'un eco válido (el que no trae «to» se descarta)', JSON.stringify(eventos))
  const e = eventos[0]
  comprueba(e?.kind === 'echo' && e.id === 'wamid.eco1' && e.to === '584140009501', 'el eco trae el chat y su wamid', JSON.stringify(e))
}

console.log('\nEl pie de una foto (2026-11-30)')
{
  const [e] = extraerEventos({
    entry: [{ changes: [{ value: { messages: [{
      id: 'wamid.foto', from: '584264352233', type: 'image',
      image: { id: 'media-9', mime_type: 'image/jpeg', caption: 'Hola, quiero agendar una consulta con Dra. Ana. (Código DIR-5659-B)' },
    }] } }] }],
  })
  const m = e?.kind === 'message' ? e : null
  comprueba(m?.texto === null, 'el pie no es el texto (un «sí» al pie no es una respuesta)', String(m?.texto))
  comprueba(m?.adjunto?.id === 'media-9', 'sigue siendo un adjunto')
  comprueba(codigoDelDirectorio(m?.pie) === 'DIR-5659' && varianteDelDirectorio(m?.pie) === 'b', 'en el pie se encuentra el código del directorio', String(m?.pie))
}

console.log('\nLa cortesía no pide respuesta')
const texto_ = (t: string) => ({ type: 'text', texto: t, boton: null, adjunto: null })
for (const t of ['Sí', 'si', 'Gracias', 'gracias!!', 'Ok', 'ok gracias', 'Listo, muchas gracias 🙏', 'dale perfecto', 'Muy amable', 'Amén, bendiciones', '👍', '🙏🏼🙏🏼', 'De nada', 'Entendido']) {
  comprueba(esCortesia(texto_(t)), `«${t}» es cortesía`)
}
for (const t of ['Hola', 'Buenas tardes', 'no', 'Quiero pagar mi cuota', 'gracias, ¿cuánto debo?', 'ok pero no me llegó el mensaje', '12345678', 'si claro pero tengo una pregunta sobre la cuota de mañana', 'Mi saldo']) {
  comprueba(!esCortesia(texto_(t)), `«${t}» NO es cortesía`)
}
comprueba(esCortesia({ type: 'reaction', texto: null }), 'una reacción es cortesía')
comprueba(esCortesia({ type: 'sticker', texto: null }), 'un sticker es cortesía')
comprueba(!esCortesia({ type: 'image', texto: null, adjunto: { id: 'm', mime: 'image/jpeg' } }), 'una foto no (puede ser un comprobante)')
comprueba(!esCortesia({ type: 'interactive', texto: 'Sí', boton: 'paciente:pagar' }), 'un botón no')

console.log('\nEl ruido de desconocidos se silencia (2026-12-11)')
for (const t of [
  'a',
  'Ll',
  ',',
  'J xl',
  'E. B v,vz. "!',
  'mmmmmm',
  'Mmm..',
  'yyyyyyy',
  'Qaaaaaaaqqqqqqqqqaa',
  'Bienvenido al portapapeles de Gboard; todo texto que copies se guardará aquí.',
  'Para pegar un clip en el cuadro de texto, tócalo.',
  'Para fijar un clip, manténlo presionado. Después de una hora, se borrarán todos los clips.',
]) {
  comprueba(esRuidoDeDesconocido(texto_(t)), `«${t.slice(0, 40)}» es ruido`)
}
for (const t of [
  'Hola',
  'Holaaaa',
  'Buenas tardes',
  'Holaaaa quiero información',
  'Cuánto cuesta una consulta?',
  'Mañana a las 11',
  'No entiendo qué es esto',
]) {
  comprueba(!esRuidoDeDesconocido(texto_(t)), `«${t}» NO es ruido`)
}
comprueba(esRuidoDeDesconocido({ type: 'video', texto: null }), 'un video es ruido para un desconocido')
comprueba(esRuidoDeDesconocido({ type: 'unsupported', texto: null }), 'un unsupported es ruido')
comprueba(!esRuidoDeDesconocido({ type: 'audio', texto: null }), 'un audio no se descarta aquí')
comprueba(!esRuidoDeDesconocido({ type: 'image', texto: null, adjunto: { id: 'm', mime: 'image/jpeg' } }), 'una foto no es ruido')
comprueba(!esRuidoDeDesconocido({ type: 'interactive', texto: 'a', boton: 'paciente:pagar' }), 'un botón no es ruido')

console.log('\nEl secreto')
comprueba(igualSeguro('abc', 'abc') && !igualSeguro('abc', 'abd') && !igualSeguro('abc', 'abcd'), 'compara bien')

console.log(fallos === 0 ? '\nTODO BIEN' : `\n${fallos} FALLOS`)
process.exit(fallos === 0 ? 0 : 1)
