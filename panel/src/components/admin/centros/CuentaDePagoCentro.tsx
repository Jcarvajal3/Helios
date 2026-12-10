import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'

import { CampoDocumento } from '@/components/CampoDocumento'
import { DatosParaCopiar } from '@/components/admin/ficha-local/CuentaDePago'
import { useToast } from '@/components/Toast'
import {
  Button,
  Callout,
  Card,
  ConfirmDialog,
  ErrorBox,
  Input,
  Seccion,
  Select,
  formatDateTime,
} from '@/components/ui'
import { BANKS } from '@/features/admin/banks'
import { CLAVE_CENTROS, claveDetalleCentro, guardarCuentaDePagoCentro } from '@/features/admin/centros/api'
import type { CuentaDePagoDeCentro } from '@/features/admin/centros/centros'
import { borradorDeCuenta, cambioDeCuenta } from '@/features/admin/clinicas/clinicas'
import type { BorradorDeCuenta } from '@/features/admin/clinicas/clinicas'
import { SOLO_SUPER_ADMIN, useIsSuperAdmin } from '@/features/admin/role'
import { LETRAS_TITULAR } from '@/lib/documento'
import { describeError } from '@/lib/supabase'

const OPCIONES_BANCO = BANKS.map((b) => ({ value: b.name, label: b.name }))

/**
 * Cuenta bancaria o Pago Móvil compartida del centro médico
 * (`medical_center_payout_accounts`). Todas las liquidaciones de los
 * especialistas del centro se consolidan y transfieren a esta cuenta.
 */
export function CuentaDePagoCentro({
  centerId,
  centerName,
  cuenta,
}: {
  centerId: string
  centerName: string
  cuenta: CuentaDePagoDeCentro | null
}) {
  const [editando, setEditando] = useState(false)
  const isSuperAdmin = useIsSuperAdmin()

  return (
    <Seccion
      titulo="Cuenta de pago compartida"
      info="A dónde transfiere Helios las consultas de todos los especialistas afiliados a este centro médico."
      controles={
        !editando ? (
          <Button
            size="sm"
            variant="tonal"
            disabled={!isSuperAdmin}
            motivoApagado={isSuperAdmin ? undefined : SOLO_SUPER_ADMIN}
            onClick={() => setEditando(true)}
          >
            {cuenta ? 'Cambiar la cuenta' : 'Poner la cuenta'}
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <Callout tone="info" titulo="Cuenta compartida de todos los especialistas">
          Los pagos consolidados de los especialistas de {centerName} se transfieren a esta cuenta. Al cambiarla aquí
          se actualiza automáticamente para todos ellos.
        </Callout>

        {editando ? (
          <EditarCuentaCentro centerId={centerId} actual={cuenta} onClose={() => setEditando(false)} />
        ) : cuenta ? (
          <Card>
            <DatosParaCopiar cuenta={cuenta} />
            {cuenta.updatedAt && (
              <p className="mt-4 type-panel-caption text-on-surface-variant">
                Cambiada el {formatDateTime(cuenta.updatedAt)}
                {cuenta.updatedByName ? ` por ${cuenta.updatedByName}` : ''}.
              </p>
            )}
          </Card>
        ) : (
          <Callout tone="warning" titulo="Este centro médico no tiene cuenta de pago">
            Sin una cuenta configurada no se pueden afiliar especialistas ni transferir liquidaciones.
          </Callout>
        )}
      </div>
    </Seccion>
  )
}

function EditarCuentaCentro({
  centerId,
  actual,
  onClose,
}: {
  centerId: string
  actual: CuentaDePagoDeCentro | null
  onClose: () => void
}) {
  const client = useQueryClient()
  const avisar = useToast()
  const [b, setB] = useState<BorradorDeCuenta>(() => borradorDeCuenta(actual))
  const [confirmando, setConfirmando] = useState(false)
  const cambio = cambioDeCuenta(b)
  const campo = (k: keyof BorradorDeCuenta) => (v: string) => setB((prev) => ({ ...prev, [k]: v }))

  const guardar = useMutation({
    mutationFn: () => {
      if (!cambio.ok) throw new Error(cambio.motivo)
      return guardarCuentaDePagoCentro({ centerId, payload: cambio.payload })
    },
    onSuccess: () => {
      avisar('Cuenta de pago del centro guardada')
      void client.invalidateQueries({ queryKey: claveDetalleCentro(centerId) })
      void client.invalidateQueries({ queryKey: CLAVE_CENTROS })
      setConfirmando(false)
      onClose()
    },
  })

  return (
    <Card className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Input
          id={`centro-cuenta-titular-${centerId}`}
          label="Titular"
          value={b.accountHolder}
          onChange={campo('accountHolder')}
          placeholder="Centro Médico Demo C.A."
        />
        <CampoDocumento
          id={`centro-cuenta-doc-${centerId}`}
          label="Cédula o RIF del titular"
          value={b.holderDocument}
          onChange={campo('holderDocument')}
          letras={LETRAS_TITULAR}
        />
        <Select
          id={`centro-cuenta-banco-${centerId}`}
          label="Banco de la cuenta"
          value={b.bank}
          placeholder="Sin cuenta bancaria"
          options={OPCIONES_BANCO}
          onChange={campo('bank')}
        />
        <Input
          id={`centro-cuenta-numero-${centerId}`}
          label="Número de cuenta (20 dígitos)"
          value={b.accountNumber}
          onChange={campo('accountNumber')}
          inputMode="numeric"
          placeholder="0134 0000 0000 0000 0000"
        />
        <Input
          id={`centro-cuenta-pm-${centerId}`}
          label="Teléfono del Pago Móvil"
          value={b.pagoMovilPhone}
          onChange={campo('pagoMovilPhone')}
          inputMode="tel"
          placeholder="0414 1234567"
        />
        <Select
          id={`centro-cuenta-pm-banco-${centerId}`}
          label="Banco del Pago Móvil"
          value={b.pagoMovilBank}
          placeholder="Sin Pago Móvil"
          options={OPCIONES_BANCO}
          onChange={campo('pagoMovilBank')}
        />
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <Button
          size="md"
          disabled={!cambio.ok}
          motivoApagado={cambio.ok ? undefined : cambio.motivo}
          onClick={() => setConfirmando(true)}
        >
          Revisar y guardar
        </Button>
        <Button size="md" variant="text" onClick={onClose}>
          Cancelar
        </Button>
      </div>
      {guardar.isError && !confirmando && <ErrorBox title="No se pudo guardar" detail={describeError(guardar.error)} />}

      {confirmando && cambio.ok && (
        <ConfirmDialog
          confirmWord={actual ? 'CAMBIAR' : undefined}
          danger={actual !== null}
          title={actual ? 'Cambiar la cuenta de pago del centro' : 'Poner la cuenta de pago del centro'}
          summary="Desde que confirmes, las transferencias consolidadas de este centro médico irán a esta cuenta."
          detail={
            <DatosParaCopiar
              cuenta={{
                bank: cambio.payload.bank ?? null,
                accountHolder: cambio.payload.account_holder ?? null,
                holderDocument: cambio.payload.holder_document ?? null,
                accountNumber: cambio.payload.account_number ?? null,
                pagoMovilPhone: cambio.payload.pago_movil_phone ?? null,
                pagoMovilBank: cambio.payload.pago_movil_bank ?? null,
              }}
            />
          }
          confirmLabel="Guardar la cuenta"
          busy={guardar.isPending}
          error={guardar.isError ? describeError(guardar.error) : undefined}
          onConfirm={() => guardar.mutate()}
          onClose={() => {
            setConfirmando(false)
            guardar.reset()
          }}
        />
      )}
    </Card>
  )
}
