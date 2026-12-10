import { useMemo } from 'react'
import { Store } from 'lucide-react'

import { FraseConCifras } from '@/components/admin/metricas/kit'
import { Button, EmptyState, FilterBar, Select } from '@/components/ui'
import { fraseDeLaSemana } from '@/features/admin/metricas/locales/frase'
import { centrosEnLocales, filtrarPorCentro } from '@/features/admin/metricas/locales/lectura'
import type { LocalesDeLaSemana } from '@/features/admin/metricas/locales/tipos'
import type { Parametros } from '@/features/admin/parametros'

import { ComoPagaLaGente } from './ComoPagaLaGente'
import { ConsumoPorSemana } from './ConsumoPorSemana'
import { TablaDeLocales } from './TablaDeLocales'

/**
 * Locales sin un local elegido: la frase, el filtro opcional por centro médico,
 * la tabla de la semana, el consumo de cada uno semana a semana con la misma
 * escala y cómo paga su gente. Los usuarios nuevos y los que repiten, por
 * local, son columnas de la tabla.
 */
export function LocalesEnLaSemana({
  d,
  parametros,
  centro,
  onCentro,
}: {
  d: LocalesDeLaSemana
  parametros: Parametros | undefined
  centro: string | undefined
  onCentro: (centro: string) => void
}) {
  const centros = useMemo(() => centrosEnLocales(d), [d])
  const vista = useMemo(() => filtrarPorCentro(d, centro), [d, centro])

  if (d.locales.length === 0) {
    return (
      <EmptyState
        icon={<Store size={40} aria-hidden />}
        title="Todavía no hay clínicas"
        description="Esta pestaña se llena en cuanto haya una clínica dado de alta y activo."
      />
    )
  }

  const opcionesCentro = [
    { value: '', label: 'Todos los centros médicos' },
    { value: 'independientes', label: 'Solo médicos independientes' },
    ...centros.map((c) => ({
      value: c.id,
      label: `${c.nombre} (${c.cantidad})`,
    })),
  ]

  return (
    <div className="flex flex-col gap-6">
      {(centros.length > 0 || centro !== undefined) && (
        <FilterBar>
          <Select
            id="metricas-filtro-centro"
            label="Centro médico"
            value={centro ?? ''}
            options={opcionesCentro}
            onChange={onCentro}
            className="w-full max-w-xs"
          />
        </FilterBar>
      )}

      {vista.locales.length === 0 ? (
        <EmptyState
          icon={<Store size={40} aria-hidden />}
          title="Ninguna clínica coincide con este filtro"
          description="No hay especialistas con actividad o estado activo para el centro seleccionado en esta semana."
          action={
            <Button size="md" variant="tonal" onClick={() => onCentro('')}>
              Ver todas las clínicas
            </Button>
          }
        />
      ) : (
        <>
          <FraseConCifras partes={fraseDeLaSemana(vista)} />

          <TablaDeLocales d={vista} parametros={parametros} mostrarTotales={centro === undefined} />

          <div className="grid gap-4 xl:grid-cols-2">
            <ConsumoPorSemana d={vista} />
            <ComoPagaLaGente d={vista} parametros={parametros} />
          </div>
        </>
      )}
    </div>
  )
}
