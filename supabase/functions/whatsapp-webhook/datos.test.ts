/**
 * Pruebas de los datos del paciente en el chat del bot.
 *
 *   npx tsx supabase/functions/whatsapp-webhook/datos.test.ts
 */
import {
  CAMPOS_DEL_FORMULARIO,
  FORMULARIO,
  MINIMO_DEL_FORMULARIO,
  bolivares,
  componerDireccionPaciente,
  diaCorto,
  dinero,
  dineroEn,
  enEuros,
  enPlural,
  faltantes,
  faltantesClaves,
  formularioDe,
  leerMoneda,
  monedaDe,
  nombreDeLaMoneda,
  horaCaracas,
  juntar,
  etiquetaDe,
  leerCedula,
  leerFecha,
  leerFormulario,
  leerMonto,
  leerMontoYConcepto,
  leerPorPosicion,
  montoEs,
  normalizarFecha,
  normalizarSexo,
} from './datos.ts'

let fallos = 0

function comprueba(ok: boolean, titulo: string, detalle = '') {
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — ${detalle}`}`)
}

console.log('El formulario')

const lleno = `Nombres: José Luis
Apellidos: Pérez Gómez
Nacimiento (dd/mm/aaaa): 12/04/1990
Sexo (F/M): masculino
Teléfono: 0414-123.45.67
Correo: Jose@Gmail.com
Estado: Miranda
Ciudad o municipio: Chacao
Urbanización o sector: Los Palos Grandes
Calle o avenida: Calle 3
Edificio o casa: Res. Parque del Este
Piso / apartamento (si aplica): Piso 3, Apto 3-B
Punto de referencia (opcional): Frente a la panadería
Referencia (nombre): María Pérez
Teléfono de la referencia: 0212-555.12.34
Parentesco: Madre
Monto ($): 80,50
Concepto: Consulta + eco`

const l = leerFormulario(lleno)
comprueba(l.etiquetado, 'reconoce el formulario')
comprueba(
  l.paciente.first_name === 'José Luis' && l.paciente.last_name === 'Pérez Gómez',
  'nombres y apellidos tal cual',
)
comprueba(l.paciente.birth_date === '1990-04-12', 'la fecha dd/mm/aaaa', l.paciente.birth_date)
comprueba(l.paciente.sex === 'M', 'el sexo en palabras')
comprueba(l.paciente.phone === '0414-123.45.67', 'el teléfono tal cual (lo normaliza la base)')
comprueba(l.paciente.email === 'jose@gmail.com', 'el correo en minúsculas')
comprueba(
  l.paciente.city === 'Chacao' &&
    l.paciente.address_sector === 'Los Palos Grandes' &&
    l.paciente.address_street === 'Calle 3' &&
    l.paciente.address_building === 'Res. Parque del Este' &&
    l.paciente.address_floor_apt === 'Piso 3, Apto 3-B' &&
    l.paciente.address_reference === 'Frente a la panadería',
  'lee todos los campos desglosados de la dirección',
  JSON.stringify(l.paciente),
)
comprueba(
  componerDireccionPaciente(l.paciente) ===
    'Los Palos Grandes, Calle 3, Res. Parque del Este, Piso 3, Apto 3-B (Ref: Frente a la panadería)',
  'compone la dirección completa',
  componerDireccionPaciente(l.paciente),
)
comprueba(!Object.keys(l.paciente).some((k) => k.startsWith('reference')), 'un formulario viejo: la referencia se ignora')
comprueba(l.monto === 80.5 && l.concepto === 'Consulta + eco', 'monto y concepto', `${l.monto} ${l.concepto}`)
comprueba(l.moneda === 'USD', 'un formulario viejo («Monto ($)») es en dólares', String(l.moneda))
comprueba(faltantes(l.paciente).length === 0, 'no falta nada', faltantes(l.paciente).join(', '))

const vacio = leerFormulario(FORMULARIO)
comprueba(vacio.etiquetado && faltantes(vacio.paciente).length === 11, 'el formulario sin llenar: falta todo')
comprueba(FORMULARIO.includes('Ciudad o municipio:'), 'el formulario pide ciudad o municipio')
comprueba(FORMULARIO.includes('Urbanización o sector:'), 'el formulario pide urbanización o sector')
comprueba(FORMULARIO.includes('Calle o avenida:'), 'el formulario pide calle o avenida')
comprueba(FORMULARIO.includes('Edificio o casa:'), 'el formulario pide edificio o casa')
comprueba(FORMULARIO.includes('Piso / apartamento (si aplica):'), 'el formulario pide piso / apartamento opcional')
comprueba(FORMULARIO.includes('Punto de referencia (opcional):'), 'el formulario pide punto de referencia opcional')
const sinOpcionales = leerFormulario(
  lleno
    .replace(/^Piso \/ apartamento.*$/m, 'Piso / apartamento (si aplica): N/A')
    .replace(/^Punto de referencia.*$/m, 'Punto de referencia (opcional): No aplica'),
)
comprueba(
  sinOpcionales.etiquetado &&
    faltantes(sinOpcionales.paciente).length === 0 &&
    sinOpcionales.paciente.address_floor_apt === undefined &&
    sinOpcionales.paciente.address_reference === undefined,
  'N/A o No aplica en opcionales de dirección se omite sin faltar nada',
  JSON.stringify(sinOpcionales.paciente),
)

const medio = leerFormulario('Nombres: Ana\nApellidos: Ruiz\nCorreo: ana@x.com\nCiudad:')
comprueba(medio.etiquetado, 'tres etiquetas bastan')
comprueba(
  faltantes(medio.paciente).includes('Teléfono') && !faltantes(medio.paciente).includes('Correo'),
  'dice lo que falta',
)

comprueba(!leerFormulario('José Pérez, 12/04/1990, masculino, 04141234567').etiquetado, 'texto libre: no es el formulario')

comprueba(FORMULARIO.includes('Monto:\nMoneda (dólares o euros):'), 'el formulario pregunta la moneda')
comprueba(vacio.moneda === null && vacio.monto === null, 'el formulario sin llenar: sin moneda ni monto')
comprueba(leerFormulario('Nombres: Ana\nApellidos: Ruiz\nMonto: 80\nMoneda (dólares o euros): euros').moneda === 'EUR', 'Moneda: euros')
comprueba(leerFormulario('Nombres: Ana\nApellidos: Ruiz\nMonto: 80\nMoneda: USD').moneda === 'USD', 'Moneda: USD')
comprueba(leerFormulario('Nombres: Ana\nApellidos: Ruiz\nMonto: €80').moneda === 'EUR', 'la moneda en el valor del monto')
comprueba(leerFormulario('Nombres: Ana\nApellidos: Ruiz\nMonto: 80 euros').monto === 80, 'el monto con la moneda escrita')
comprueba(leerFormulario('Nombres: Ana\nApellidos: Ruiz\nMonto: 80').moneda === null, 'sin moneda: queda sin decidir')
comprueba(
  leerFormulario('Nombres: Ana\nApellidos: Ruiz\nMonto: $80\nMoneda: euros').moneda === 'EUR',
  'la línea «Moneda» manda sobre el símbolo',
)
comprueba(leerFormulario('Moneda: euros').moneda === 'EUR', 'una corrección de solo la moneda')
// El símbolo del monto no es una elección (2026-10-13): no cambia la moneda ya elegida.
comprueba(leerFormulario('Monto: $90').monedaElegida === null, 'el símbolo del monto no es la moneda elegida')
comprueba(leerFormulario('Monto: $90\nMoneda: euros').monedaElegida === 'EUR', 'la línea «Moneda» sí lo es')

const juntos = juntar({ first_name: 'Ana', email: 'viejo@x.com' }, { email: 'nuevo@x.com', city: '  ' })
comprueba(juntos.email === 'nuevo@x.com' && juntos.first_name === 'Ana' && juntos.city === undefined, 'juntar')

console.log('\nLos valores sueltos')
comprueba(normalizarFecha('1/2/1980') === '1980-02-01', 'fecha corta')
comprueba(normalizarFecha('1980-02-01') === '1980-02-01', 'fecha ISO')
comprueba(normalizarFecha('ayer') === 'ayer', 'una fecha rara queda tal cual')
comprueba(normalizarSexo('Mujer') === 'F' && normalizarSexo('f') === 'F', 'sexo F')
comprueba(normalizarSexo('otro') === 'otro', 'un sexo raro queda tal cual (lo rechaza la base)')
comprueba(normalizarSexo('Femenina') === 'F' && normalizarSexo('masc.') === 'M' && normalizarSexo('varón') === 'M', 'más formas del sexo')

console.log('\nLa fecha, como la escriba el médico')
const HOY = new Date(Date.UTC(2026, 9, 16))
for (const f of [
  '29/05/1998', '29-05-1998', '29.05.1998', '29 05 1998', '29/5/98', '29051998', '290598',
  '29 de mayo de 1998', '29 mayo 1998', '29-may-98', 'mayo 29, 1998', '1998-05-29', '29 de Mayo del 1998',
]) {
  comprueba(leerFecha(f, HOY) === '1998-05-29', `«${f}»`, String(leerFecha(f, HOY)))
}
comprueba(leerFecha('01011994', HOY) === '1994-01-01', '«01011994» (el caso de la prueba del 16/10)')
comprueba(leerFecha('29 sept 1980', HOY) === '1980-09-29' && leerFecha('3 de septiembre de 1980', HOY) === '1980-09-03', 'septiembre abreviado o entero')
comprueba(leerFecha('1/1/05', HOY) === '2005-01-01' && leerFecha('1/1/30', HOY) === '1930-01-01', 'el año de dos cifras no queda en el futuro')
comprueba(leerFecha('31/02/1998', HOY) === null, 'una fecha que no existe: null')
comprueba(leerFecha('29/05/2030', HOY) === null, 'una fecha futura: null')
comprueba(leerFecha('ayer', HOY) === null && leerFecha('', HOY) === null && leerFecha('29/05', HOY) === null, 'lo que no es fecha: null')
comprueba(normalizarFecha('01011994') === '1994-01-01', 'normalizarFecha entiende lo mismo')
comprueba(etiquetaDe('birth_date') === 'Nacimiento' && etiquetaDe('email') === 'Correo', 'la etiqueta sin paréntesis')
comprueba(leerMonto('$ 80') === 80 && leerMonto('nada') === null, 'leerMonto')

const mc = leerMontoYConcepto('80 consulta')
comprueba(mc?.monto === 80 && mc.concepto === 'consulta', '«80 consulta»')
const mc2 = leerMontoYConcepto('Consulta + eco $120,50')
comprueba(mc2?.monto === 120.5 && mc2.concepto === 'Consulta + eco', '«Consulta + eco $120,50»', JSON.stringify(mc2))
comprueba(leerMontoYConcepto('100')?.concepto === null, 'solo el monto')
comprueba(leerMontoYConcepto('consulta') === null, 'sin monto: null')

console.log('\nLa moneda')
const conMoneda: Array<[string, number, 'USD' | 'EUR' | null, string | null]> = [
  ['80 consulta', 80, null, 'consulta'],
  ['€80 consulta', 80, 'EUR', 'consulta'],
  ['80€ consulta', 80, 'EUR', 'consulta'],
  ['80 € consulta', 80, 'EUR', 'consulta'],
  ['80 euros consulta', 80, 'EUR', 'consulta'],
  ['80 EUR consulta', 80, 'EUR', 'consulta'],
  ['consulta 80 eur', 80, 'EUR', 'consulta'],
  ['80 euro', 80, 'EUR', null],
  ['$80 consulta', 80, 'USD', 'consulta'],
  ['80$ consulta', 80, 'USD', 'consulta'],
  ['80 dólares consulta', 80, 'USD', 'consulta'],
  ['80 dolares', 80, 'USD', null],
  ['80 USD consulta', 80, 'USD', 'consulta'],
  ['Consulta + eco €120,50', 120.5, 'EUR', 'Consulta + eco'],
  ['80 consulta en euros', 80, 'EUR', 'consulta'],
  ['consulta 80, en dólares', 80, 'USD', 'consulta'],
  ['80 eurocolor', 80, null, 'eurocolor'],
  // El ejemplo que manda el bot (2026-10-13), copiado tal cual.
  ['$80, Limpieza Dental', 80, 'USD', 'Limpieza Dental'],
  ['€80, Limpieza Dental', 80, 'EUR', 'Limpieza Dental'],
  ['$80,50, Limpieza Dental', 80.5, 'USD', 'Limpieza Dental'],
]
for (const [texto, monto, moneda, concepto] of conMoneda) {
  const r = leerMontoYConcepto(texto)
  comprueba(
    r?.monto === monto && r.moneda === moneda && r.concepto === concepto,
    `«${texto}»`,
    JSON.stringify(r),
  )
}

for (const [texto, moneda] of [
  ['dólares', 'USD'], ['Dolares', 'USD'], ['usd', 'USD'], ['$', 'USD'], ['en dólares', 'USD'], ['Dólares (USD)', 'USD'],
  ['euros', 'EUR'], ['EUR', 'EUR'], ['€', 'EUR'], ['en euros', 'EUR'], ['Euros (EUR)', 'EUR'], ['euro', 'EUR'],
] as const) {
  comprueba(leerMoneda(texto) === moneda, `leerMoneda «${texto}»`, String(leerMoneda(texto)))
}
comprueba(
  leerMoneda('80 consulta') === null && leerMoneda('hola') === null && leerMoneda('') === null && leerMoneda('dólares y euros') === null,
  'leerMoneda: lo que no es solo una moneda, null',
)

comprueba(dineroEn(56.96, 'EUR') === '€56,96' && dineroEn(1250.5, 'EUR') === '€1.250,50' && dineroEn(100, 'EUR') === '€100', 'euros al estilo venezolano')
comprueba(dineroEn(61.6, 'USD') === '$61,60', 'dólares con dineroEn')
comprueba(bolivares(55432.1) === 'Bs 55.432,10' && bolivares(100) === 'Bs 100,00' && bolivares(0.5) === 'Bs 0,50', 'bolívares con sus dos decimales')
comprueba(nombreDeLaMoneda('EUR') === 'euro' && nombreDeLaMoneda('USD') === 'dólar', 'el nombre de la moneda')
comprueba(enPlural('EUR') === 'euros' && enPlural('USD') === 'dólares', 'en plural')
comprueba(monedaDe('EUR') === 'EUR' && monedaDe('USD') === 'USD' && monedaDe(null) === 'USD' && monedaDe('x') === 'USD', 'monedaDe')
comprueba(enEuros(150, 1.17) === 128.2, 'disponible en euros: truncado al céntimo', String(enEuros(150, 1.17)))
comprueba(enEuros(117, 1.17) === 100, 'una división exacta no pierde un céntimo', String(enEuros(117, 1.17)))
comprueba(enEuros(100, 1.0857) === 92.1, 'nunca se redondea hacia arriba (92,1063… → 92,10)', String(enEuros(100, 1.0857)))

comprueba(leerCedula('V-12.345.678') === 'V12345678', 'cédula con guiones y puntos')
comprueba(leerCedula('e 1234567') === 'E1234567', 'cédula E')
comprueba(leerCedula('12345678') === 'V12345678', 'sin letra es V')
comprueba(leerCedula('hola') === null && leerCedula('12') === null, 'no es cédula')
comprueba(leerCedula('1234567') === 'V1234567', 'siete cifras sin letra: V')
comprueba(
  leerCedula('C.I. 12345678') === 'V12345678' && leerCedula('CI: 12.345.678') === 'V12345678' && leerCedula('cédula 12345678') === 'V12345678',
  'con «C.I.», «CI:» o «cédula» delante',
)
comprueba(leerCedula('012345678') === 'V12345678', 'los ceros a la izquierda se quitan, como en la base')

comprueba(dinero(61.6) === '$61,60' && dinero(100) === '$100' && dinero(1.92) === '$1,92', 'dinero al estilo venezolano')
comprueba(montoEs(1250.5) === '1.250,50' && montoEs(1234567) === '1.234.567' && montoEs(99.999) === '100', 'miles y redondeo')
comprueba(diaCorto('2026-10-12') === 'lun 12/10', 'día corto', diaCorto('2026-10-12'))
comprueba(horaCaracas('2026-10-05T20:40:00Z') === '16:40', 'hora de Caracas', horaCaracas('2026-10-05T20:40:00Z'))

console.log('\nSin contacto de referencia')
comprueba(!/referencia \(nombre\)|parentesco/i.test(FORMULARIO), 'el formulario no pide contacto de referencia')
comprueba(!faltantes({}).some((f) => /referencia|parentesco/i.test(f)), 'lo que falta no incluye contacto de referencia')

console.log('\nSolo las respuestas, en orden')
const TODAS = CAMPOS_DEL_FORMULARIO.map(([k]) => k)
const respuestas = `José Luis
Pérez Gómez
12/04/1990
M
0414-123.45.67
Jose@Gmail.com
Miranda
Chacao
Los Palos Grandes
Calle 3
Res. Parque del Este
N/A
Frente a la panadería
80,50
euros
Consulta + eco`
const r = leerPorPosicion(respuestas, TODAS, MINIMO_DEL_FORMULARIO)
comprueba(
  r !== null &&
    r.paciente.first_name === 'José Luis' &&
    r.paciente.birth_date === '1990-04-12' &&
    r.paciente.sex === 'M' &&
    r.paciente.email === 'jose@gmail.com' &&
    r.paciente.city === 'Chacao' &&
    r.paciente.address_sector === 'Los Palos Grandes' &&
    r.paciente.address_street === 'Calle 3' &&
    r.paciente.address_building === 'Res. Parque del Este' &&
    r.paciente.address_floor_apt === undefined &&
    r.paciente.address_reference === 'Frente a la panadería' &&
    r.monto === 80.5 &&
    r.moneda === 'EUR' &&
    r.concepto === 'Consulta + eco',
  'las 16 respuestas, cada una en su campo',
  JSON.stringify(r),
)
comprueba(r !== null && faltantes(r.paciente).length === 0, 'no falta nada')

const sinMonto = leerPorPosicion(respuestas.split('\n').slice(0, 11).join('\n'), TODAS, MINIMO_DEL_FORMULARIO)
comprueba(
  sinMonto !== null && faltantes(sinMonto.paciente).length === 0 && sinMonto.monto === null && sinMonto.moneda === null,
  'las 11 obligatorias sin monto: vale (el monto se pide después)',
)
comprueba(
  leerPorPosicion(respuestas.split('\n').slice(0, 10).join('\n'), TODAS, MINIMO_DEL_FORMULARIO) === null,
  'menos de las obligatorias: null (no se adivina cuál falta)',
)
comprueba(leerPorPosicion(respuestas + '\notra', TODAS, MINIMO_DEL_FORMULARIO) === null, 'más líneas que preguntas: null')
comprueba(leerPorPosicion('', TODAS, MINIMO_DEL_FORMULARIO) === null, 'vacío: null')

const conVinetas = leerPorPosicion('- ana@x.com\n• Miranda\n\n* 12/04/1990', ['email', 'state', 'birth_date'])
comprueba(
  conVinetas?.paciente.email === 'ana@x.com' && conVinetas.paciente.state === 'Miranda' && conVinetas.paciente.birth_date === '1990-04-12',
  'quita viñetas y líneas vacías, pero no números',
  JSON.stringify(conVinetas),
)
comprueba(leerPorPosicion('ana@x.com', ['email', 'state']) === null, 'lo que falta: hacen falta todas las respuestas')

console.log('\nLo que falta, para copiar')
const pidiendo = faltantesClaves({
  first_name: 'Ana',
  last_name: 'Ruiz',
  birth_date: '1990-04-12',
  sex: 'F',
  phone: '04141234567',
  city: 'Caracas',
  address_sector: 'Altamira',
  address_street: 'Calle 1',
})
comprueba(
  JSON.stringify(pidiendo) === JSON.stringify(['email', 'state', 'address_building']),
  'faltantesClaves en el orden del formulario',
  JSON.stringify(pidiendo),
)
comprueba(
  formularioDe(pidiendo) === 'Correo:\nEstado:\nEdificio o casa:',
  'formularioDe: las líneas para copiar',
  formularioDe(pidiendo),
)
comprueba(formularioDe(TODAS) === FORMULARIO, 'formularioDe de todo es el formulario')
comprueba(MINIMO_DEL_FORMULARIO === 11, 'once obligatorias')

console.log(fallos === 0 ? '\nTODO BIEN' : `\n${fallos} FALLOS`)
process.exit(fallos === 0 ? 0 : 1)
