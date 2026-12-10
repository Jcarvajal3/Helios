import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Pencil, RefreshCw, Trash2, UserPlus, Users } from 'lucide-react'

import { Credenciales } from '@/components/PersonalDelLocal'
import { useToast } from '@/components/Toast'
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorBox,
  IconButton,
  Input,
  Select,
  SkeletonList,
  formatDateTime,
} from '@/components/ui'
import { generatePassword } from '@/features/admin/password'
import type { MerchantRole } from '@/features/auth/session'
import {
  addCenterStaff,
  fetchCenterStaff,
  removeCenterStaff,
  sendCenterStaffWelcome,
  setCenterStaffPassword,
  updateCenterStaff,
} from '@/features/centro/api'
import type { CenterStaffMember } from '@/features/centro/api'
import {
  CENTER_ROL,
  CENTER_ROLES,
  queHaceEnCentro,
} from '@/features/centro/session'
import type { ResultadoBienvenida } from '@/features/merchant/staff'
import { describeError } from '@/lib/supabase'

const MINIMO = 8
const NO_A_SI_MISMO =
  'No puedes darte de baja a ti mismo: que lo haga otro administrador o el equipo de Helios.'

/**
 * Gestión del personal del centro médico (`/centro/personal`).
 *
 * Replica exactamente el flujo y la ergonomía de `PersonalDelLocal`:
 * roles Administrador / Secretaria / Solo registra, contraseña generada
 * mostrada una sola vez con botón de copiar y envío de correo de bienvenida.
 */
export function PersonalDelCentro({ centerId }: { centerId: string }) {
  const queryClient = useQueryClient()
  const [anadiendo, setAnadiendo] = useState(false)
  const [editando, setEditando] = useState<CenterStaffMember | null>(null)
  const [reseteando, setReseteando] = useState<CenterStaffMember | null>(null)
  const [quitando, setQuitando] = useState<CenterStaffMember | null>(null)

  const query = useQuery({
    queryKey: ['center-staff', centerId],
    queryFn: () => fetchCenterStaff(centerId),
  })

  function refrescar() {
    void queryClient.invalidateQueries({ queryKey: ['center-staff', centerId] })
  }

  if (query.isLoading) return <SkeletonList rows={3} />

  if (query.isError) {
    return (
      <ErrorBox
        title="No se pudo leer el personal"
        detail={describeError(query.error)}
      />
    )
  }

  const personal = query.data ?? []

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose type-panel-body text-on-surface-variant">
          Quién puede entrar al panel de este centro médico y qué puede hacer dentro. Cada cuenta
          es personal: por ella se sabe quién registró cada pago en cuotas y a quién corresponden
          sus comisiones.
        </p>
        <Button size="md" onClick={() => setAnadiendo(true)}>
          <UserPlus size={16} aria-hidden />
          Añadir
        </Button>
      </div>

      {personal.length === 0 ? (
        <EmptyState
          icon={<Users size={44} />}
          title="Todavía no hay personal"
          description="Añade cuentas de administración o secretaria para que puedan operar el panel del centro médico."
        />
      ) : (
        <div className="flex flex-col gap-2">
          {personal.map((s) => (
            <Fila
              key={s.userId}
              miembro={s}
              onEditar={() => setEditando(s)}
              onResetear={() => setReseteando(s)}
              onQuitar={() => setQuitando(s)}
            />
          ))}
        </div>
      )}

      {anadiendo && (
        <Alta
          centerId={centerId}
          onDone={refrescar}
          onClose={() => setAnadiendo(false)}
        />
      )}

      {editando && (
        <Edicion
          centerId={centerId}
          miembro={editando}
          onDone={refrescar}
          onClose={() => setEditando(null)}
        />
      )}

      {reseteando && (
        <Reseteo
          centerId={centerId}
          miembro={reseteando}
          onClose={() => setReseteando(null)}
        />
      )}

      {quitando && (
        <Baja
          centerId={centerId}
          miembro={quitando}
          onDone={refrescar}
          onClose={() => setQuitando(null)}
        />
      )}
    </div>
  )
}

function Fila({
  miembro,
  onEditar,
  onResetear,
  onQuitar,
}: {
  miembro: CenterStaffMember
  onEditar: () => void
  onResetear: () => void
  onQuitar: () => void
}) {
  const rol = CENTER_ROL[miembro.role]
  const quien = miembro.fullName ?? miembro.email ?? 'esta persona'

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-(--radius-panel-card) bg-shell-card p-4">
      <div className="min-w-48 flex-1">
        <p className="flex flex-wrap items-center gap-2 type-panel-body font-semibold text-on-surface">
          {miembro.fullName ?? 'Sin nombre'}
          {miembro.isSelf && <Badge tone="brand">Tú</Badge>}
        </p>
        <p className="type-panel-body text-on-surface-variant">
          {miembro.email ?? 'Sin correo'}
        </p>
      </div>

      <div className="min-w-48 flex-1">
        <p className="type-panel-body text-on-surface">
          {rol.label}
          {miembro.role === 'cajero' && miembro.soloRegistra && (
            <Badge tone="neutral" className="ml-2 align-middle">
              Solo registra
            </Badge>
          )}
        </p>
        <p className="type-panel-body text-on-surface-variant">
          {queHaceEnCentro({ role: miembro.role, soloRegistra: miembro.soloRegistra })}
        </p>
      </div>

      <p className="hidden type-panel-body text-on-surface-variant lg:block">
        Desde {formatDateTime(miembro.createdAt)}
      </p>

      <div className="flex items-center gap-1">
        <IconButton variant="text" label={`Editar a ${quien}`} onClick={onEditar}>
          <Pencil size={18} />
        </IconButton>

        <IconButton
          variant="text"
          label={`Contraseña nueva para ${quien}`}
          onClick={onResetear}
        >
          <KeyRound size={18} />
        </IconButton>

        <IconButton
          variant="danger"
          label={`Dar de baja a ${quien}`}
          disabled={miembro.isSelf}
          title={miembro.isSelf ? NO_A_SI_MISMO : undefined}
          onClick={onQuitar}
        >
          <Trash2 size={18} />
        </IconButton>
      </div>

      {miembro.isSelf && (
        <p className="w-full text-right type-label-medium text-on-surface-variant">
          {NO_A_SI_MISMO}
        </p>
      )}
    </div>
  )
}

function CampoContrasena({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  const corta = value.length < MINIMO

  return (
    <div>
      <div className="flex items-end gap-2">
        <Input
          id={id}
          label="Contraseña"
          value={value}
          onChange={onChange}
          placeholder={`Al menos ${MINIMO} caracteres`}
          autoComplete="off"
          error={corta}
          className="flex-1"
        />
        <Button
          size="md"
          variant="tonal"
          onClick={() => onChange(generatePassword())}
          title="Genera una contraseña nueva en el campo"
        >
          <RefreshCw size={16} aria-hidden />
          Generar
        </Button>
      </div>

      <p
        className={`mt-2 type-panel-body ${
          corta ? 'text-warning' : 'text-on-surface-variant'
        }`}
      >
        {corta
          ? `Muy corta: necesita al menos ${MINIMO} caracteres.`
          : 'Escríbela o genera una. Al terminar se enseña para copiarla.'}
      </p>
    </div>
  )
}

function CasillaSoloRegistra({
  id,
  checked,
  onChange,
}: {
  id: string
  checked: boolean
  onChange: (marcada: boolean) => void
}) {
  return (
    <div>
      <Checkbox
        id={id}
        label="Ocultarle el historial de pagos en cuotas y sus montos"
        checked={checked}
        onChange={onChange}
      />
      <p className="mt-1 pl-7 type-panel-body text-on-surface-variant">
        {checked
          ? 'No verá la pestaña Pagos en cuotas ni el listado de especialistas: solo registrará órdenes y consultará sus comisiones.'
          : 'Verá el listado de especialistas y las órdenes que ella misma registró.'}
      </p>
    </div>
  )
}

type DespuesDelAlta = {
  correo: ResultadoBienvenida | { status: 'error'; error: string } | null
}

function Alta({
  centerId,
  onDone,
  onClose,
}: {
  centerId: string
  onDone: () => void
  onClose: () => void
}) {
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<MerchantRole>('cajero')
  const [soloRegistra, setSoloRegistra] = useState(true)
  const [password, setPassword] = useState(() => generatePassword())
  const [mandarCorreo, setMandarCorreo] = useState(true)
  const [despues, setDespues] = useState<DespuesDelAlta | null>(null)

  const mutation = useMutation({
    mutationFn: async (): Promise<DespuesDelAlta> => {
      const userId = await addCenterStaff({
        centerId,
        email,
        password,
        fullName,
        role,
        soloRegistra,
      })

      let correo: DespuesDelAlta['correo'] = null
      if (mandarCorreo) {
        try {
          correo = await sendCenterStaffWelcome({ centerId, userId, password })
        } catch (e) {
          correo = { status: 'error', error: describeError(e) ?? 'No se pudo enviar' }
        }
      }
      return { correo }
    },
    onSuccess: (resultado) => {
      setDespues(resultado)
      onDone()
    },
  })

  const correoOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())

  if (despues) {
    const c = despues.correo
    return (
      <ConfirmDialog
        title="Cuenta creada"
        summary={`${fullName || email} ya puede entrar al panel del centro médico como ${CENTER_ROL[role].label.toLowerCase()}.`}
        detail={
          <div className="flex flex-col gap-3">
            <Credenciales email={email.trim()} password={password} />
            {c?.status === 'enviado' && (
              <p className="type-panel-body text-on-surface-variant">
                Le enviamos sus datos de acceso a {email.trim()}, con copia a Helios.
              </p>
            )}
            {c?.status === 'sin_configurar' && (
              <p className="type-panel-body text-warning">
                No se envió el correo: el envío de correos de Helios no está configurado. Pásale
                los datos por otro canal.
              </p>
            )}
            {c && c.status !== 'enviado' && c.status !== 'sin_configurar' && (
              <p className="type-panel-body text-warning">
                No se pudo enviar el correo{c.error ? ` (${c.error})` : ''}. Pásale los datos por
                otro canal.
              </p>
            )}
          </div>
        }
        confirmLabel="Listo"
        onConfirm={onClose}
        onClose={onClose}
      />
    )
  }

  return (
    <ConfirmDialog
      title="Añadir personal"
      summary="Se crea una cuenta con este correo y la contraseña que pongas aquí. Después no vuelve a mostrarse."
      detail={
        <div className="flex flex-col gap-3">
          <Input
            id="centro-alta-nombre"
            label="Nombre y apellido"
            value={fullName}
            onChange={setFullName}
            placeholder="María González"
            autoFocus
          />
          <Input
            id="centro-alta-correo"
            label="Correo"
            value={email}
            onChange={setEmail}
            placeholder="maria@centro.com"
            type="email"
            error={email !== '' && !correoOk}
          />
          <Select
            id="centro-alta-rol"
            label="Rol"
            value={role}
            options={CENTER_ROLES}
            onChange={setRole}
          />
          <p className="type-panel-body text-on-surface-variant">
            {queHaceEnCentro({ role, soloRegistra })}
          </p>
          {role === 'cajero' && (
            <CasillaSoloRegistra
              id="centro-alta-solo-registra"
              checked={soloRegistra}
              onChange={setSoloRegistra}
            />
          )}

          <CampoContrasena id="centro-alta-clave" value={password} onChange={setPassword} />

          <Checkbox
            id="centro-alta-bienvenida"
            label="Enviarle por correo sus datos de acceso al panel del centro (con copia a Helios)"
            checked={mandarCorreo}
            onChange={setMandarCorreo}
          />
        </div>
      }
      confirmLabel="Crear la cuenta"
      bloqueo={
        fullName.trim() === ''
          ? 'Falta el nombre'
          : !correoOk
            ? 'El correo no es válido'
            : password.length < MINIMO
              ? `La contraseña necesita al menos ${MINIMO} caracteres`
              : undefined
      }
      busy={mutation.isPending}
      error={mutation.isError ? describeError(mutation.error) : undefined}
      onConfirm={() => mutation.mutate()}
      onClose={onClose}
    />
  )
}

function Edicion({
  centerId,
  miembro,
  onDone,
  onClose,
}: {
  centerId: string
  miembro: CenterStaffMember
  onDone: () => void
  onClose: () => void
}) {
  const avisar = useToast()
  const [fullName, setFullName] = useState(miembro.fullName ?? '')
  const [role, setRole] = useState<MerchantRole>(miembro.role)
  const [soloRegistra, setSoloRegistra] = useState(miembro.soloRegistra)

  const cambioDeRol = role !== miembro.role
  const cambioDeNombre = fullName.trim() !== (miembro.fullName ?? '')
  const cambioDeAcceso = (role === 'cajero' && soloRegistra) !== miembro.soloRegistra

  const mutation = useMutation({
    mutationFn: () =>
      updateCenterStaff({
        centerId,
        userId: miembro.userId,
        fullName,
        role,
        soloRegistra,
      }),
    onSuccess: () => {
      avisar(`${fullName || 'La cuenta'} guardada`)
      onDone()
      onClose()
    },
  })

  return (
    <ConfirmDialog
      title="Editar"
      summary={`${miembro.email ?? 'Esta cuenta'} entra al panel del centro médico.`}
      detail={
        <div className="flex flex-col gap-3">
          <Input
            id="centro-editar-nombre"
            label="Nombre y apellido"
            value={fullName}
            onChange={setFullName}
            autoFocus
          />

          <Select
            id="centro-editar-rol"
            label="Rol"
            value={role}
            options={CENTER_ROLES}
            onChange={setRole}
          />
          <p className="type-panel-body text-on-surface-variant">
            {queHaceEnCentro({ role, soloRegistra })}
          </p>
          {role === 'cajero' && (
            <CasillaSoloRegistra
              id="centro-editar-solo-registra"
              checked={soloRegistra}
              onChange={setSoloRegistra}
            />
          )}

          {miembro.isSelf && cambioDeRol && (
            <p className="type-panel-body text-warning">
              No puedes cambiarte el rol a ti mismo. Que lo haga otro administrador o el equipo de
              Helios.
            </p>
          )}
        </div>
      }
      confirmLabel="Guardar"
      bloqueo={
        fullName.trim() === ''
          ? 'Falta el nombre'
          : miembro.isSelf && cambioDeRol
            ? 'No puedes cambiarte el rol a ti mismo'
            : !cambioDeRol && !cambioDeNombre && !cambioDeAcceso
              ? 'No has cambiado nada'
              : undefined
      }
      busy={mutation.isPending}
      error={mutation.isError ? describeError(mutation.error) : undefined}
      onConfirm={() => mutation.mutate()}
      onClose={onClose}
    />
  )
}

function Reseteo({
  centerId,
  miembro,
  onClose,
}: {
  centerId: string
  miembro: CenterStaffMember
  onClose: () => void
}) {
  const [password, setPassword] = useState(() => generatePassword())
  const [hecho, setHecho] = useState(false)

  const mutation = useMutation({
    mutationFn: () =>
      setCenterStaffPassword({ centerId, userId: miembro.userId, password }),
    onSuccess: () => setHecho(true),
  })

  const quien = miembro.fullName ?? miembro.email ?? 'Esta persona'

  if (hecho) {
    return (
      <ConfirmDialog
        title="Contraseña cambiada"
        summary={`La anterior ya no sirve. ${quien} entra con esta.`}
        detail={<Credenciales email={miembro.email} password={password} />}
        confirmLabel="Ya la copié"
        onConfirm={onClose}
        onClose={onClose}
      />
    )
  }

  return (
    <ConfirmDialog
      title="Cambiar la contraseña"
      summary={`${quien} dejará de poder entrar con la que tiene.`}
      detail={
        <div className="flex flex-col gap-3">
          <p className="type-panel-body leading-5 text-on-surface-variant">
            No hace falta saber la contraseña anterior: al guardar, la nueva entra en vigor de
            inmediato.
          </p>
          <CampoContrasena id="centro-reset-clave" value={password} onChange={setPassword} />
        </div>
      }
      confirmLabel="Cambiar la contraseña"
      bloqueo={
        password.length < MINIMO
          ? `La contraseña necesita al menos ${MINIMO} caracteres`
          : undefined
      }
      busy={mutation.isPending}
      error={mutation.isError ? describeError(mutation.error) : undefined}
      onConfirm={() => mutation.mutate()}
      onClose={onClose}
    />
  )
}

function Baja({
  centerId,
  miembro,
  onDone,
  onClose,
}: {
  centerId: string
  miembro: CenterStaffMember
  onDone: () => void
  onClose: () => void
}) {
  const avisar = useToast()
  const quien = miembro.fullName ?? miembro.email ?? 'Esta persona'

  const mutation = useMutation({
    mutationFn: () => removeCenterStaff({ centerId, userId: miembro.userId }),
    onSuccess: () => {
      avisar(`${quien} ya no entra al panel del centro médico`)
      onDone()
      onClose()
    },
  })

  return (
    <ConfirmDialog
      title="Dar de baja"
      summary={`${quien} deja de poder entrar al panel de este centro médico, con efecto inmediato.`}
      detail={
        <p className="type-panel-body leading-5 text-on-surface-variant">
          La cuenta no se borra: las órdenes que registró siguen conservando su nombre en el
          historial y en las comisiones. Si vuelve, se puede dar de alta otra vez.
        </p>
      }
      confirmLabel="Dar de baja"
      danger
      busy={mutation.isPending}
      error={mutation.isError ? describeError(mutation.error) : undefined}
      onConfirm={() => mutation.mutate()}
      onClose={onClose}
    />
  )
}
