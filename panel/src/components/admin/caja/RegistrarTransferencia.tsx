import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import {
  Button,
  Callout,
  Card,
  ConfirmDialog,
  InfoDot,
  Input,
  NoSePudoLeer,
  Select,
  formatDay,
  formatMoneda,
  formatUsd,
  formatVes,
  hoyCaracas,
} from '@/components/ui'
import type { Moneda } from '@/components/ui'
import { AdjuntarComprobante } from '@/components/admin/caja/AdjuntarComprobante'
import { DatosParaCopiar } from '@/components/admin/ficha-local/CuentaDePago'
import { reportMerchantPayout, uploadPayoutReceipt } from '@/features/admin/api'
import type { AdelantoDeMitad } from '@/features/admin/api'
import { consultaCuentaDePago } from '@/features/admin/clinicas/api'
import type { ConsultasYComisiones } from '@/features/admin/clinicas/clinicas'
import { formatTasa } from '@/features/admin/ajustesReglas'
import { fetchFxHistory } from '@/features/admin/fx'
import {
  METODOS_DE_PAGO,
  bolivaresDelPago,
  medioConReferencia,
  monedasDe,
  montoDelPago,
  nombreDelMedio,
  partesPorMoneda,
  tasaDelDia,
} from '@/features/admin/liquidaciones'
import type { LineaAPagar, PayoutMethod } from '@/features/admin/liquidaciones'
import { SOLO_SUPER_ADMIN, useIsSuperAdmin } from '@/features/admin/role'
import { useToast } from '@/components/Toast'
import { formatoMontoEditable, leerMonto } from '@/lib/montos'
import { describeError } from '@/lib/supabase'

/** Los medios que salen del banco en bolívares: los únicos con tasa. */
const EN_BOLIVARES: readonly PayoutMethod[] = ['pago_movil', 'transferencia']

/** Días de tasas que se piden: bastan para una transferencia registrada tarde. */
const DIAS_DE_TASAS = 60

/** «del dólar», «del euro». */
const DE_LA_MONEDA: Record<Moneda, string> = { USD: 'del dólar', EUR: 'del euro' }

/**
 * Registrar una transferencia que ya se hizo por fuera, contra las
 * liquidaciones marcadas.
 *
 * El monto en dólares vacío es «todo lo marcado». En bolívares, cada
 * liquidación va a la tasa BCV de la moneda de su orden (2026-10-07: una
 * consulta se cobra en dólares o en euros) del día en que salió del banco,
 * que no es la de hoy si se registra el lunes lo del viernes, y el monto por
 * defecto sale de sumar las partes. Vacíos, los calcula el servidor con esas
 * mismas tasas; escritos, mandan: es lo que dice el extracto.
 *
 * La tasa a mano es la de UNA moneda: si lo marcado mezcla dólares y euros no
 * se ofrece, y lo que se corrige es el total en bolívares.
 *
 * Desde el 2026-12-04:
 *   - Lo marcado puede llevar mitades por vencer (`adelantos`): se pagan
 *     antes de su día y la base las crea en la misma transferencia.
 *   - Lo transferido puede no ser lo marcado (`montoDelPago`). De menos, lo
 *     que falte se suma al próximo pago; de más, queda como saldo a favor del
 *     médico y la base lo descuenta sola de lo siguiente. Si solo se escriben
 *     los bolívares que salieron del banco, la diferencia se pasa a dólares a
 *     la tasa del dólar del día.
 */
export function RegistrarTransferencia({
  merchantId,
  merchantName,
  settlementIds,
  adelantos,
  lineas,
  totalUsd,
  desglose,
  onRegistrado,
}: {
  merchantId: string
  merchantName: string
  /** Las liquidaciones marcadas que ya existen. */
  settlementIds: string[]
  /** Las mitades por vencer marcadas: se pagan antes de su día. */
  adelantos: AdelantoDeMitad[]
  /** Todo lo marcado (también los adelantos), con su moneda: de ellas salen los bolívares. */
  lineas: LineaAPagar[]
  /** Lo que FALTA de lo marcado, adelantos incluidos. Pagar más deja saldo a favor. */
  totalUsd: number
  /** Lo marcado, partido en consultas y comisiones del personal (plan §6). */
  desglose?: ConsultasYComisiones
  onRegistrado: () => void
}) {
  const queryClient = useQueryClient()
  const isSuperAdmin = useIsSuperAdmin()
  const avisar = useToast()
  // A dónde se transfiere: con botones para copiar cada dato en el banco.
  const cuenta = useQuery(consultaCuentaDePago(merchantId))

  const [metodo, setMetodo] = useState<PayoutMethod>('pago_movil')
  const [referencia, setReferencia] = useState('')
  const [importe, setImporte] = useState('')
  const [fecha, setFecha] = useState(hoyCaracas())
  const [tasa, setTasa] = useState('')
  const [bolivares, setBolivares] = useState('')
  const [comprobante, setComprobante] = useState<File | null>(null)
  const [confirmando, setConfirmando] = useState(false)

  const conBolivares = EN_BOLIVARES.includes(metodo)
  const monedas = monedasDe(lineas)
  const mezcla = monedas.length > 1
  /** La moneda de lo marcado si es una sola: la de la tasa que se puede escribir. */
  const unica: Moneda | null = monedas.length === 1 ? (monedas[0] ?? null) : null
  const hayEuros = monedas.includes('EUR')

  const tasasDolar = useQuery({
    queryKey: ['fx-history', 'USD', DIAS_DE_TASAS],
    queryFn: () => fetchFxHistory(DIAS_DE_TASAS, 'USD'),
    enabled: conBolivares,
    staleTime: 5 * 60_000,
  })
  const tasasEuro = useQuery({
    queryKey: ['fx-history', 'EUR', DIAS_DE_TASAS],
    queryFn: () => fetchFxHistory(DIAS_DE_TASAS, 'EUR'),
    enabled: conBolivares && hayEuros,
    staleTime: 5 * 60_000,
  })

  const tasaBcv: Record<Moneda, number | null> = {
    USD: tasasDolar.data ? tasaDelDia(tasasDolar.data, fecha) : null,
    EUR: tasasEuro.data ? tasaDelDia(tasasEuro.data, fecha) : null,
  }
  // Con monedas mezcladas no hay tasa que escribir: lo que hubiera en la
  // casilla de antes no cuenta.
  const tasaBcvDeLaUnica = unica === null ? null : tasaBcv[unica]
  const tasaEscrita = mezcla || tasa.trim() === '' ? null : leerMonto(tasa)
  const tasaIlegible = !mezcla && tasa.trim() !== '' && tasaEscrita === null
  const tasasUsadas: Record<Moneda, number | null> =
    unica !== null && tasaEscrita !== null ? { ...tasaBcv, [unica]: tasaEscrita } : tasaBcv
  const bolivaresEscritos = bolivares.trim() === '' ? null : leerMonto(bolivares)
  const bolivaresIlegibles = bolivares.trim() !== '' && bolivaresEscritos === null
  // Sin el historial (o sin tasa ese día), si se paga hoy todo lo marcado,
  // valen los bolívares de hoy que manda la base con cada liquidación.
  const vesDeHoy =
    fecha === hoyCaracas() && tasaEscrita === null && lineas.every((l) => l.pendingVesHoy != null)
      ? Math.round(lineas.reduce((s, l) => s + (l.pendingVesHoy ?? 0), 0) * 100) / 100
      : null
  /** Los bolívares que tocan por todo lo marcado: contra ellos se miden los escritos. */
  const bolivaresDelTotal = bolivaresDelPago(lineas, totalUsd, tasasUsadas) ?? vesDeHoy
  // La diferencia en bolívares se pasa a dólares a la tasa del dólar: la
  // escrita si todo lo marcado es en dólares, la BCV del día si no.
  const tasaDolar = unica === 'USD' && tasaEscrita !== null ? tasaEscrita : tasaBcv.USD

  // Vacío significa «todo lo marcado» (o lo que digan los bolívares). Lo que
  // no se entiende como cifra es NaN, y NaN no pasa `importeValido`.
  const dolaresEscritos = importe.trim() === '' ? null : (leerMonto(importe) ?? NaN)
  const monto = montoDelPago({
    totalUsd,
    dolaresEscritos,
    bolivaresEscritos: conBolivares && !bolivaresIlegibles ? bolivaresEscritos : null,
    bolivaresDelTotal,
    tasaDolar,
  })
  const importeValido = Number.isFinite(monto.dolares) && monto.dolares > 0
  const dolares = importeValido ? monto.dolares : totalUsd
  const parcial = importeValido && monto.diferencia === 'de_menos'
  const deMas = importeValido && monto.diferencia === 'de_mas'
  // Lo que el pago lleva en cada moneda, repartido como lo hará la base. Lo
  // que sobra (el saldo a favor) va en dólares, la moneda del libro.
  const partes = partesPorMoneda(lineas, dolares)
  if (deMas) partes.USD = Math.round((partes.USD + monto.diferenciaUsd) * 100) / 100
  const bolivaresPorDefecto =
    bolivaresDelPago(lineas, dolares, tasasUsadas) ?? (monto.diferencia === 'exacto' ? vesDeHoy : null)
  const cuantas = settlementIds.length + adelantos.length

  const referenciaOk = !medioConReferencia(metodo) || referencia.trim().length > 0
  const fechaOk = fecha !== '' && fecha <= hoyCaracas()

  const bloqueo = !isSuperAdmin
    ? SOLO_SUPER_ADMIN
    : cuantas === 0
      ? 'Marca al menos una liquidación.'
      : !referenciaOk
        ? 'Falta la referencia de la transferencia.'
        : !importeValido
          ? 'El monto tiene que ser una cifra mayor que cero.'
          : !fechaOk
            ? 'La fecha de salida no puede ser futura.'
            : conBolivares && (tasaIlegible || bolivaresIlegibles)
              ? `${tasaIlegible ? 'La tasa' : 'El monto en bolívares'} no es una cifra válida. Escríbela como 1.250,50.`
              : undefined

  const mutation = useMutation({
    // El motivo se escribe en el diálogo, que es donde ya se ve qué se va a
    // registrar, y viaja como la nota de la transferencia: queda en la fila y
    // en la bitácora.
    mutationFn: async (motivo: string) => {
      // El comprobante primero: si la subida falla, no se registra un pago que
      // dice tener un papel que no está.
      const receiptPath =
        comprobante
          ? await uploadPayoutReceipt({ merchantId, file: comprobante })
          : undefined

      return reportMerchantPayout({
        merchantId,
        settlementIds,
        adelantos,
        method: metodo,
        reference: referencia.trim() || undefined,
        note: motivo,
        // Solo si no es lo marcado: de menos queda a medias, de más es saldo.
        amountUsd: monto.amountUsd,
        paidOn: fecha || undefined,
        // Vacíos, el servidor aplica la tasa BCV de cada moneda del día de
        // salida. La tasa escrita solo viaja con una moneda: con dos, la base
        // la rechaza.
        amountVes: conBolivares ? (bolivaresEscritos ?? undefined) : undefined,
        fxRate: conBolivares && !mezcla ? (tasaEscrita ?? undefined) : undefined,
        receiptPath,
      })
    },
    onSuccess: (r) => {
      setConfirmando(false)
      const adelantadas = r.adelantadas ?? adelantos.length
      const saldo = r.saldoUsd ?? (deMas ? monto.diferenciaUsd : 0)
      avisar(
        `Transferencia registrada: ${formatUsd(dolares)} a ${merchantName}${
          adelantadas > 0
            ? `, con ${adelantadas} ${adelantadas === 1 ? 'mitad adelantada' : 'mitades adelantadas'}`
            : ''
        }${saldo > 0.005 ? `. Queda ${formatUsd(saldo)} de saldo a favor` : ''}`,
      )
      setReferencia('')
      setImporte('')
      setTasa('')
      setBolivares('')
      setComprobante(null)
      setFecha(hoyCaracas())
      for (const clave of [
        'merchant-payables',
        'settlements',
        'merchant-payouts',
        'settlement-runs',
        'run-payables',
        'admin-overview',
        'admin-cash',
        'admin-forecast',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [clave] })
      }
      onRegistrado()
    },
  })

  const errorDeTasas = tasasDolar.isError || tasasEuro.isError
  // «$55,00 a la tasa del dólar y €50,00 a la del euro»: solo si hay euros,
  // que con dólares solos no hay nada que aclarar.
  const lasPartes = hayEuros
    ? monedas
        .filter((m) => partes[m] > 0)
        .map((m) => `${formatMoneda(partes[m], m)} a la tasa ${DE_LA_MONEDA[m]}`)
        .join(' y ')
    : null

  return (
    <Card as="section" className="mt-2 flex flex-col gap-4">
      <div className="flex items-center gap-1.5">
        <h3 className="type-panel-section text-on-surface">Registrar una transferencia</h3>
        <InfoDot
          title="Registrar una transferencia"
          what="Deja constancia de una transferencia que ya se hizo por fuera y baja lo que se le debe a la clínica. Se aplica a las liquidaciones marcadas arriba, de la más antigua a la más nueva; si se transfirió de menos, lo que falta se suma al próximo pago, y si se transfirió de más, lo que sobra queda como saldo a favor del médico y se descuenta solo de sus próximos pagos. Una mitad que todavía no toca se puede marcar para pagarla por adelantado. En bolívares, cada liquidación va a la tasa BCV de la moneda en que se cobró su orden (dólar o euro) del día en que salió del banco."
        />
      </div>

      <div className="rounded-panel-control border border-panel-hairline p-4">
        <p className="mb-2 type-panel-label text-on-surface-variant">Cuenta de pago de la clínica</p>
        {cuenta.isError ? (
          <NoSePudoLeer onReintentar={() => void cuenta.refetch()} />
        ) : cuenta.data === undefined ? (
          <p className="type-panel-caption text-on-surface-variant">Leyendo…</p>
        ) : cuenta.data ? (
          <DatosParaCopiar cuenta={cuenta.data} />
        ) : (
          <p className="type-panel-body text-warning">
            La clínica no tiene cuenta de pago. Ponla en su ficha, pestaña «Cuenta de pago».
          </p>
        )}
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <Select
          id={`medio-${merchantId}`}
          label="Medio"
          value={metodo}
          options={METODOS_DE_PAGO}
          onChange={setMetodo}
        />
        <Input
          id={`ref-${merchantId}`}
          label={medioConReferencia(metodo) ? 'Referencia' : 'Referencia (no hace falta en efectivo)'}
          value={referencia}
          onChange={setReferencia}
          placeholder="Últimos dígitos o identificador de la operación"
        />
        <Input
          id={`fecha-${merchantId}`}
          label="Salió del banco el"
          type="date"
          value={fecha}
          max={hoyCaracas()}
          onChange={setFecha}
          error={!fechaOk}
        />
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <Input
          id={`importe-${merchantId}`}
          label="Monto transferido en dólares"
          value={importe}
          onChange={setImporte}
          inputMode="decimal"
          placeholder={formatoMontoEditable(totalUsd)}
          error={!importeValido}
          hint={
            monto.origen === 'de_los_bolivares' && importeValido
              ? `Equivale a ${formatUsd(monto.dolares)} por los bolívares escritos${
                  tasaDolar !== null ? `, a ${formatTasa(tasaDolar)}` : ''
                }.`
              : monto.sinTasaParaDerivar
                ? 'Sin la tasa del dólar de ese día no se sabe cuántos dólares son esos bolívares: si no es lo marcado, escribe los dólares.'
                : 'Vacío, es lo marcado. Puede ser más o menos.'
          }
        />
        {conBolivares && (
          <>
            {unica !== null ? (
              <Input
                id={`tasa-${merchantId}`}
                label={`Tasa ${DE_LA_MONEDA[unica]} (Bs/${unica === 'EUR' ? '€' : '$'})`}
                value={tasa}
                onChange={setTasa}
                inputMode="decimal"
                placeholder={
                  tasaBcvDeLaUnica === null
                    ? `Tasa BCV ${DE_LA_MONEDA[unica]} de ese día`
                    : formatoMontoEditable(tasaBcvDeLaUnica)
                }
                error={tasaIlegible}
                hint={
                  errorDeTasas
                    ? 'No se pudo leer la BCV; la pondrá el servidor.'
                    : `Vacía, va la BCV ${DE_LA_MONEDA[unica]} del ${formatDay(fecha)}.`
                }
              />
            ) : (
              <p className="self-center type-panel-caption text-on-surface-variant">
                Lo marcado va en dólares y en euros: cada parte se paga a la tasa BCV de su moneda del{' '}
                {formatDay(fecha)}. Si el banco usó otra, escribe solo el total en bolívares.
              </p>
            )}
            <Input
              id={`ves-${merchantId}`}
              label="Monto en bolívares"
              value={bolivares}
              onChange={setBolivares}
              inputMode="decimal"
              placeholder={
                bolivaresPorDefecto === null ? 'Según la tasa' : formatoMontoEditable(bolivaresPorDefecto)
              }
              error={bolivaresIlegibles}
              hint={lasPartes ? `${lasPartes}.` : undefined}
            />
          </>
        )}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <AdjuntarComprobante id={`comp-${merchantId}`} file={comprobante} onChange={setComprobante} />
      </div>

      {adelantos.length > 0 && (
        <Callout tone="info" titulo={adelantos.length === 1 ? 'Lleva un adelanto' : `Lleva ${adelantos.length} adelantos`}>
          {adelantos.length === 1
            ? 'Una mitad marcada todavía no tocaba pagarse: se le paga antes de su día y ese día ya no saldrá.'
            : 'Hay mitades marcadas que todavía no tocaba pagar: se le pagan antes de su día y ese día ya no saldrán.'}
        </Callout>
      )}

      {parcial && (
        <Callout
          tone="warning"
          titulo={`Pagas ${formatUsd(monto.diferenciaUsd)} de menos`}
          detalles={`Se aplica de la liquidación más antigua a la más nueva y la última que alcance queda a medias${
            adelantos.length > 0 ? ' (lo adelantado es lo último en cubrirse)' : ''
          }. Lo que falte sigue saliendo en los pagos siguientes.`}
        >
          Es un pago parcial: lo que falta se suma al próximo pago de {merchantName}.
        </Callout>
      )}

      {deMas && (
        <Callout tone="warning" titulo={`Pagas ${formatUsd(monto.diferenciaUsd)} de más`}>
          Queda como saldo a favor de {merchantName} y se descuenta solo del próximo pago.
        </Callout>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-panel-control bg-panel-raised p-4">
        <span className="type-panel-body text-on-surface-variant">
          {cuantas} {cuantas === 1 ? 'liquidación marcada' : 'liquidaciones marcadas'}
          {adelantos.length > 0 && ` (${adelantos.length} por adelantado)`}
          {monto.diferencia !== 'exacto' && importeValido && `, por ${formatUsd(totalUsd)}`}
          {desglose && (
            <span className="block type-panel-caption">
              Consultas {formatUsd(desglose.consultasUsd)} + Comisiones del personal{' '}
              {formatUsd(desglose.comisionesUsd)}
            </span>
          )}
          {hayEuros && partes.EUR > 0 && (
            <span className="block type-panel-caption">
              De ello, {formatMoneda(partes.EUR, 'EUR')} de órdenes cobradas en euros
            </span>
          )}
        </span>
        <span className="text-right">
          <span className="block type-panel-figure text-on-surface">{formatUsd(dolares)}</span>
          {conBolivares && (bolivaresEscritos ?? bolivaresPorDefecto) !== null && (
            <span className="block type-panel-caption tabular-nums text-on-surface-variant">
              {formatVes(bolivaresEscritos ?? bolivaresPorDefecto ?? 0)}
            </span>
          )}
        </span>
      </div>

      <Button
        size="md"
        disabled={bloqueo !== undefined}
        motivoApagado={bloqueo}
        onClick={() => setConfirmando(true)}
      >
        Registrar el pago de {formatUsd(dolares)}
      </Button>

      <p className="type-panel-caption text-panel-muted">
        Registra una transferencia que ya se hizo por fuera: no mueve dinero.
      </p>

      {confirmando && (
        <ConfirmDialog
          title="Registrar el pago"
          summary={`Vas a registrar un pago de ${formatUsd(dolares)} a ${merchantName} por ${nombreDelMedio(metodo)}${
                  referencia.trim() ? `, referencia ${referencia.trim()}` : ''
          }, que salió del banco el ${formatDay(fecha)}.`}
          detail={
            <p className="type-panel-body text-on-surface-variant">
              {parcial
                ? `Cubre parte de ${cuantas === 1 ? 'la liquidación marcada' : `las ${cuantas} liquidaciones marcadas`}, de la más antigua a la más nueva. La última que alcance queda parcial y los ${formatUsd(monto.diferenciaUsd)} que faltan se suman al próximo pago.`
                : `Cubre ${cuantas} ${cuantas === 1 ? 'liquidación' : 'liquidaciones'} por completo.`}{' '}
              {adelantos.length > 0 &&
                (adelantos.length === cuantas
                  ? `${cuantas === 1 ? 'Se paga' : 'Todas se pagan'} por adelantado: todavía no tocaba${cuantas === 1 ? '' : 'n'}. `
                  : `${adelantos.length === 1 ? 'Una de ellas se paga' : `${adelantos.length} de ellas se pagan`} por adelantado: todavía no tocaba${adelantos.length === 1 ? '' : 'n'}. `)}
              {deMas &&
                `Sobran ${formatUsd(monto.diferenciaUsd)}: quedan como saldo a favor de ${merchantName} y se descuentan solos de sus próximos pagos. `}
              {monto.origen === 'de_los_bolivares' &&
                `Los dólares salen de los bolívares escritos, a la tasa del dólar de ese día. `}
              {desglose &&
                !parcial &&
                `Son ${formatUsd(desglose.consultasUsd)} de consultas y ${formatUsd(desglose.comisionesUsd)} de comisiones del personal, que la clínica le entrega a quien registró cada financiamiento. `}
              {conBolivares && lasPartes && `En bolívares van ${lasPartes}. `}
              Al confirmar se escribe el asiento en el libro y baja «Por pagar a clínicas».
              {comprobante && ' El comprobante se guarda con el pago.'}
            </p>
          }
          nivel="sensible"
          reasonLabel="Motivo"
          reasonPlaceholder="Pago de hoy, desde la cuenta del banco"
          confirmLabel={`Registrar ${formatUsd(dolares)}`}
          busy={mutation.isPending}
          error={mutation.isError ? describeError(mutation.error) : undefined}
          onConfirm={(motivo) => mutation.mutate(motivo)}
          onClose={() => {
            setConfirmando(false)
            mutation.reset()
          }}
        />
      )}
    </Card>
  )
}
