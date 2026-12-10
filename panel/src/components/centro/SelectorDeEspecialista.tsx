import { useMemo, useState } from 'react'
import { Check, ChevronDown, Search, Stethoscope } from 'lucide-react'

import { Badge, Button, Card, DataLabel, SearchInput } from '@/components/ui'
import type { CenterDoctor } from '@/features/centro/api'

/**
 * Selector de especialista activo para el registro de pagos en cuotas del
 * centro médico (`/centro/registrar`).
 *
 * - Si todavía no hay especialista elegido (o se pulsó «Cambiar»), muestra una
 *   lista buscable con todos los especialistas activos del centro.
 * - Cuando ya hay uno elegido, se pliega en una barra compacta que recuerda
 *   en todo momento para qué especialista se está registrando la orden.
 */
export function SelectorDeEspecialista({
  especialistas,
  seleccionado,
  deshabilitado = false,
  onElegir,
}: {
  especialistas: CenterDoctor[]
  seleccionado: CenterDoctor | null
  deshabilitado?: boolean
  onElegir: (medico: CenterDoctor) => void
}) {
  const [abierto, setAbierto] = useState(!seleccionado)
  const [busqueda, setBusqueda] = useState('')

  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLocaleLowerCase('es')
    if (q === '') return especialistas
    return especialistas.filter((m) =>
      `${m.name} ${m.specialty ?? ''} ${m.ownerName ?? ''}`
        .toLocaleLowerCase('es')
        .includes(q),
    )
  }, [especialistas, busqueda])

  // Barra compacta cuando ya hay un especialista seleccionado y no se está cambiando.
  if (seleccionado && !abierto) {
    return (
      <Card className="mb-5 flex flex-wrap items-center justify-between gap-3 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-panel-raised text-on-surface"
          >
            <Stethoscope size={18} />
          </span>
          <div className="min-w-0">
            <DataLabel>Especialista</DataLabel>
            <p className="truncate type-panel-body font-semibold text-on-surface">
              {seleccionado.name}
              {seleccionado.specialty && (
                <span className="font-normal text-on-surface-variant">
                  {' '}
                  · {seleccionado.specialty}
                </span>
              )}
            </p>
          </div>
        </div>

        {especialistas.length > 1 && (
          <Button
            size="sm"
            variant="tonal"
            disabled={deshabilitado}
            onClick={() => {
              setBusqueda('')
              setAbierto(true)
            }}
          >
            Cambiar especialista
            <ChevronDown size={14} aria-hidden />
          </Button>
        )}
      </Card>
    )
  }

  return (
    <Card variant="hero" className="mb-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <DataLabel>Paso previo</DataLabel>
          <h2 className="mt-1 type-panel-section text-on-surface">
            ¿Para qué especialista es esta orden?
          </h2>
          <p className="mt-1 type-panel-body text-on-surface-variant">
            Elige el médico que atiende al paciente. El comprobante y los mensajes por WhatsApp
            mostrarán su nombre.
          </p>
        </div>
        {seleccionado && (
          <Button size="sm" variant="text" onClick={() => setAbierto(false)}>
            Cancelar
          </Button>
        )}
      </div>

      {especialistas.length > 5 && (
        <SearchInput
          id="buscar-especialista-registro"
          value={busqueda}
          onChange={setBusqueda}
          placeholder="Buscar por nombre o especialidad…"
        />
      )}

      {filtrados.length === 0 ? (
        <div className="flex items-center gap-2 rounded-panel-card bg-panel-raised px-4 py-3 type-panel-body text-on-surface-variant">
          <Search size={16} aria-hidden />
          Ningún especialista activo coincide con «{busqueda}».
        </div>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {filtrados.map((m) => {
            const actual = seleccionado?.merchantId === m.merchantId
            return (
              <li key={m.merchantId}>
                <button
                  type="button"
                  onClick={() => {
                    onElegir(m)
                    setAbierto(false)
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-panel-card border px-4 py-3 text-left transition-colors duration-(--transition-fast) ${
                    actual
                      ? 'border-on-surface bg-panel-raised'
                      : 'border-panel-hairline bg-panel-card hover:bg-panel-raised'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block truncate type-panel-body font-semibold text-on-surface">
                      {m.name}
                    </span>
                    <span className="block truncate type-panel-caption text-panel-muted">
                      {m.specialty ?? 'Especialista'}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {m.isTest && <Badge tone="neutral">Prueba</Badge>}
                    {actual && <Check size={16} aria-hidden className="text-on-surface" />}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
