import { CifraConTendencia } from '@/components/admin/metricas/kit'
import type { EstadoCifra } from '@/components/ui'
import {
  CIFRAS_DE_ABAJO,
  CIFRAS_DE_ARRIBA,
  TITULOS_DEL_RESUMEN,
} from '@/features/admin/metricas/semana/resumen/cifras'
import type { CifraDelResumen, IdCifraResumen } from '@/features/admin/metricas/semana/resumen/cifras'

/**
 * Las seis cifras de la semana, en dos filas de tres:
 *
 *   [Total financiado (sin comisión)]  [Comisión Helios + IVA]  [Total a cobrar]
 *   [Financiamientos]                  [Pacientes que se financiaron]  [Cobrado en inicial]
 *
 * «Total a cobrar» muestra solo lo por cobrar en cuotas 1 y 2 (sin la
 * inicial) y «Cobrado en inicial» lo ya cobrado en la cuota 0; ambos llevan
 * siempre su desglose (financiado + comisión) en el pie y en su chispa.
 *
 * Mide su contenedor, no la ventana: el menú lateral abierto no las aprieta.
 */
export function CifrasDelResumen({
  cifras,
  estado,
  onReintentar,
  linea,
}: {
  /** `null` mientras no hay respuesta (o si falló): van los títulos con su estado. */
  cifras: ReadonlyArray<CifraDelResumen> | null
  estado: EstadoCifra
  onReintentar: () => void
  /** Con qué se compara cada cifra, en una línea encima. */
  linea: string | null
}) {
  function tarjeta(id: IdCifraResumen) {
    const c = estado === 'listo' ? cifras?.find((x) => x.id === id) : undefined
    if (!c) {
      return (
        <CifraConTendencia
          titulo={TITULOS_DEL_RESUMEN[id]}
          valor=""
          estado={estado === 'listo' ? 'cargando' : estado}
          onReintentar={onReintentar}
        />
      )
    }
    return (
      <CifraConTendencia
        titulo={c.titulo}
        valor={c.valor}
        delta={c.delta}
        pie={c.pie}
        info={c.info}
        chispa={c.chispa}
      />
    )
  }

  return (
    <div className="@container flex flex-col gap-3">
      {linea && <p className="type-panel-caption text-panel-muted">{linea}</p>}

      <div className="grid grid-cols-1 gap-4 @min-[32rem]:grid-cols-2 @min-[50rem]:grid-cols-3">
        {[...CIFRAS_DE_ARRIBA, ...CIFRAS_DE_ABAJO].map((id) => (
          <div key={id} className="contents">
            {tarjeta(id)}
          </div>
        ))}
      </div>
    </div>
  )
}
