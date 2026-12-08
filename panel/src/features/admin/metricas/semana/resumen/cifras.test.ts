/**
 * Pruebas de las seis cifras de Semana › Resumen.
 *
 *   npx tsx src/features/admin/metricas/semana/resumen/cifras.test.ts
 *
 * Lo que se vigila: las palabras de Javier en su orden (facturado, comisión,
 * total a cobrar en cuotas 1 y 2, financiamientos, pacientes y cobrado en
 * inicial), que el total a cobrar y lo cobrado en inicial lleven SIEMPRE sus
 * dos partes (en el pie y en el globo de la chispa), que ningún rótulo llame
 * «servicio» a la comisión, que lo que es consumo diga si lleva la comisión, y
 * que el cambio se mida contra la anterior hasta el mismo momento.
 */
import { formatUsd } from '@/components/ui'
import { textoDeDesgloseCorto } from '@/features/admin/metricas/formato'
import {
  AYUDAS_DEL_RESUMEN,
  CIFRAS_DE_ABAJO,
  CIFRAS_DE_ARRIBA,
  TITULOS_DEL_RESUMEN,
  cifrasDelResumen,
  etiquetaConDesglose,
  lineaDeLaComparacion,
  nuevosEnElLocal,
  partesDelFee,
  pieDeConsumos,
  repartoDeLaSemana,
} from './cifras'
import { leerResumen } from './lectura'
import { respuestaCruda } from './__fixtures__/respuestaResumen'

let fallos = 0

function igual<T>(dio: T, esperado: T, titulo: string) {
  const a = JSON.stringify(dio)
  const b = JSON.stringify(esperado)
  const ok = a === b
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — dio ${a}, se esperaba ${b}`}`)
}

function cierto(ok: boolean, titulo: string, detalle = '') {
  if (!ok) fallos++
  console.log(`${ok ? '  ok  ' : ' FALLA'}  ${titulo}${ok ? '' : ` — ${detalle}`}`)
}

const r = leerResumen(respuestaCruda())
const cifras = cifrasDelResumen(r)
const de = (id: string) => cifras.find((c) => c.id === id)

console.log('── Las seis, en su orden ─────────────────────────────────────')
igual(
  cifras.map((c) => c.id),
  [...CIFRAS_DE_ARRIBA, ...CIFRAS_DE_ABAJO],
  'financiado, comisión, total a cobrar, financiamientos, pacientes, cobrado en inicial',
)
igual(
  cifras.map((c) => c.titulo),
  [
    'Total financiado (sin comisión)',
    'Comisión Helios + IVA',
    'Total a cobrar',
    'Financiamientos',
    'Pacientes que se financiaron',
    'Cobrado en inicial',
  ],
  'con las palabras de Javier',
)
igual(
  cifras.map((c) => c.valor),
  [formatUsd(1129), formatUsd(261.92), formatUsd(695.46), '43', '61', formatUsd(695.46)],
  'los valores, escritos (total a cobrar = cuotas 1 y 2; cobrado en inicial = cuota 0)',
)

console.log('── La regla de la comisión ──────────────────────────────────────────')
igual(
  de('total')?.pie,
  textoDeDesgloseCorto({ financedUsd: 564.5, feeUsd: 130.96 }),
  'el total a cobrar lleva en el pie sus dos partes (financiado + comisión)',
)
igual(
  de('inicial')?.pie,
  textoDeDesgloseCorto({ financedUsd: 564.5, feeUsd: 130.96 }),
  'lo cobrado en inicial también lleva en el pie sus dos partes',
)
cierto(
  (de('total')?.chispa.etiquetas ?? []).every((e) => e.includes('financiamiento $') && e.includes('Comisión Helios $')),
  'y en el globo de cada barra de la chispa del total a cobrar',
  JSON.stringify(de('total')?.chispa.etiquetas),
)
cierto(
  (de('inicial')?.chispa.etiquetas ?? []).every((e) => e.includes('financiamiento $') && e.includes('Comisión Helios $')),
  'y en el globo de cada barra de la chispa de cobrado en inicial',
  JSON.stringify(de('inicial')?.chispa.etiquetas),
)
igual(de('fee')?.pie, partesDelFee({ servicioUsd: 225.8, ivaUsd: 36.12 }), 'la comisión, partido en sin IVA + IVA')
igual(partesDelFee({ servicioUsd: 225.8, ivaUsd: 36.12 }), `${formatUsd(225.8)} sin IVA + ${formatUsd(36.12)} de IVA`, 'con sus palabras')
{
  const leido = [
    ...Object.values(TITULOS_DEL_RESUMEN),
    ...Object.values(AYUDAS_DEL_RESUMEN),
    ...cifras.map((c) => c.pie),
    ...cifras.flatMap((c) => c.chispa.etiquetas),
  ].join(' ')
  cierto(!/servicio/i.test(leido), 'nada de lo que se lee dice «servicio»', leido.match(/.{20}servicio.{20}/i)?.[0] ?? '')
  cierto(!/\bfee\b/i.test(leido), 'ni «fee»: es la Comisión Helios', leido.match(/.{20}\bfee\b.{20}/i)?.[0] ?? '')
}
cierto(TITULOS_DEL_RESUMEN.facturado.includes('sin comisión'), 'el financiado dice que va sin comisión')
cierto(
  TITULOS_DEL_RESUMEN.total === 'Total a cobrar' && CIFRAS_DE_ARRIBA.at(-1) === 'total',
  'el total a cobrar se llama como dice Javier y cierra la primera fila',
)
cierto(AYUDAS_DEL_RESUMEN.total.includes('cuotas 1 y 2'), 'la ayuda del total a cobrar aclara que es solo cuotas 1 y 2')
cierto(AYUDAS_DEL_RESUMEN.facturado.startsWith('Sin la Comisión Helios'), 'la ayuda del financiado empieza por «Sin la Comisión Helios»')
cierto(pieDeConsumos({ ticketMedioUsd: 26.26 }).includes('(sin comisión)'), 'el ticket medio dice que va sin comisión')

console.log('── Frente a la anterior ──────────────────────────────────────')
igual(de('facturado')?.delta?.texto, '11 % más', 'financiado: 1.129 frente a 1.015,50')
igual(de('total')?.delta?.texto, '11 % más', 'total a cobrar: 695,46 frente a 625,55')
igual(de('inicial')?.delta?.texto, '11 % más', 'cobrado en inicial: 695,46 frente a 625,55')
igual(de('inicial')?.delta?.tono, 'bueno', 'más cobrado en inicial es buena noticia')
igual(de('consumos')?.delta?.texto, '4 % menos', 'financiamientos: 43 frente a 45')
igual(de('consumos')?.delta?.tono, 'malo', 'menos financiamientos es mala noticia')
igual(de('usuarios')?.delta?.tono, 'bueno', 'más pacientes es buena noticia')
igual(
  cifrasDelResumen(leerResumen({ ...respuestaCruda(), comparacion: { ...(respuestaCruda().comparacion as object), consumos: 0 } }))
    .find((c) => c.id === 'consumos')?.delta?.direccion,
  'nuevo',
  'sin financiamientos antes, «nuevo» (sin porcentaje)',
)
igual(
  cifrasDelResumen(
    leerResumen({ ...respuestaCruda(), comparacion: { ...(respuestaCruda().comparacion as object), inicial_payable_usd: 0 } }),
  ).find((c) => c.id === 'inicial')?.delta?.direccion,
  'nuevo',
  'sin inicial antes, «nuevo» (sin porcentaje)',
)

console.log('── La chispa ─────────────────────────────────────────────────')
igual(de('facturado')?.chispa.valores.length, 8, 'ocho barras')
igual(de('facturado')?.chispa.valores.at(-1), 1129, 'la última es la semana elegida')
igual(de('inicial')?.chispa.valores.at(-1), 695.46, 'la chispa de cobrado en inicial acaba en la semana elegida')
igual(de('facturado')?.chispa.etiquetas.at(-1), '21–27 sep', 'nombrada por su semana')
igual(de('usuarios')?.chispa.serie, 'Pacientes que se financiaron', 'el globo dice qué cifra es')
igual(de('inicial')?.chispa.serie, 'Cobrado en inicial', 'el globo de inicial dice qué cifra es')
igual(de('facturado')?.chispa.rotulo, 'Total financiado (sin comisión), de las últimas 8 semanas', 'el rótulo accesible')
igual(
  etiquetaConDesglose(r.semanas[7], { financedUsd: 10, feeUsd: 2.46 }),
  `21–27 sep (financiamiento ${formatUsd(10)} + Comisión Helios ${formatUsd(2.46)})`,
  'la etiqueta con desglose',
)

console.log('── Los pies ──────────────────────────────────────────────────')
igual(repartoDeLaSemana(r), '2 días · 2 clínicas', 'en cuántas días y clínicas')
igual(repartoDeLaSemana({ ...r, local: 'x' }), '2 días', 'con una clínica, solo los días')
igual(repartoDeLaSemana({ ...r, noches: [] }), 'Ningún financiamiento todavía', 'sin días')
igual(nuevosEnElLocal(30, false), '30 nuevos en alguna clínica', 'nuevos sin clínica')
igual(nuevosEnElLocal(1, true), '1 nuevo en la clínica', 'nuevos con clínica')
igual(nuevosEnElLocal(0, true), 'Ningún paciente nuevo en la clínica', 'ninguno nuevo')
igual(pieDeConsumos({ ticketMedioUsd: null }), 'Sin financiamientos, sin ticket medio', 'sin ticket')

console.log('── Con qué se compara ────────────────────────────────────────')
igual(
  lineaDeLaComparacion(r),
  'Semana en curso: cada cifra se compara con la anterior hasta el mismo momento, del 14 sep al sábado 19 sep a las 15:00.',
  'la semana en curso, hasta el mismo momento (en hora de Caracas)',
)
igual(
  lineaDeLaComparacion({
    ...r,
    anterior: { ...r.anterior, hasta: '2026-09-19', corte: '2026-09-20T07:15:00+00:00' },
  }),
  'Semana en curso: cada cifra se compara con la anterior hasta el mismo momento, del 14 sep al domingo 20 sep a las 03:15.',
  'de madrugada, el corte dice su día del calendario (el día del sábado acaba el domingo)',
)
igual(
  lineaDeLaComparacion({
    semana: { desde: '2026-09-14', hasta: '2026-09-20', enCurso: false },
    dias: 7,
    anterior: { desde: '2026-09-07', hasta: '2026-09-13', dias: 7, mismaAltura: false, corte: null },
  }),
  'Cada cifra se compara con la semana anterior entera, del 7 sep al 13 sep.',
  'una semana cerrada, con la anterior entera',
)
igual(
  lineaDeLaComparacion({ ...r, dias: 1, anterior: { ...r.anterior, hasta: '2026-09-14', corte: null } }),
  'Semana en curso (1 día de 7): cada cifra se compara con los mismos días de la anterior, el 14 sep.',
  'sin corte (una base vieja), los mismos días',
)

console.log(fallos === 0 ? '\nTODO BIEN' : `\n${fallos} FALLOS`)
process.exit(fallos === 0 ? 0 : 1)
