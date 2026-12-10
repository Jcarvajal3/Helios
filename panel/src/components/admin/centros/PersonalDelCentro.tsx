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
import {
  CLAVE_CENTROS,
  actualizarPersonalCentro,
  agregarPersonalCentro,
  cambiarContrasenaPersonalCentro,
  claveDetalleCentro,
  clavePersonalCentro,
  consultaPersonalCentro,
  enviarBienvenidaCentro,
  quitarPersonalCentro,
} from '@/features/admin/centros/api'
import {
  MINIMO_CONTRASENA_CENTRO,
  ROLES_CENTRO,
  ROL_CENTRO,
  queHaceEnCentro,
} from '@/features/admin/centros/centros'
import type { PersonalDelCentro, ResultadoBienvenidaCentro } from '@/features/admin/centros/centros'
import { generatePassword } from '@/features/admin/password'
import type { MerchantRole } from '@/features/auth/session'
import { describeError } from '@/lib/supabase'

const NO_A_SI_MISMO = 'No puedes darte de baja a ti mismo: que lo haga otro administrador o el equipo de Helios.'

/**
 * Personal del centro médico (`medical_center_users`): quién entra al panel
 * consolidado del centro (`/centro/*`) y con qué permisos.
 *
 * La autorización real la decide el servidor (`helios_assert_center_staff_manager`:
 * equipo de Helios o administrador activo del centro).
 */
export function GestionPersonalCentro({ centerId }: { centerId: string }) {
  const queryClient = useQueryClient()
  const [anadiendo, setAnadiendo] = useState(false)
  const [editando, setEditando] = useState<PersonalDelCentro | null>(null)
  const [reseteando, setReseteando] = useState<PersonalDelCentro | null>(null)
  const [quitando, setQuitando] = useState<PersonalDelCentro | null>(null)

  const query = useQuery(consultaPersonalCentro(centerId))

  function refrescar() {
    void queryClient.invalidateQueries({ queryKey: clavePersonalCentro(centerId) })
    void queryClient.invalidateQueries({ queryKey: claveDetalleCentro(centerId) })
    void queryClient.invalidateQueries({ queryKey: CLAVE_CENTROS })
  }

  if (query.isLoading) return <SkeletonList rows={3} />

  if (query.isError) {
    return <ErrorBox title="No se pudo leer el personal del centro" detail={describeError(query.error)} />
  }

  const personal = query.data ?? []

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose type-panel-body text-on-surface-variant">
          Quién puede entrar al panel de este centro médico y qué puede hacer dentro. Cada cuenta es personal: por ella
          se sabe quién registró cada pago en cuotas.
        </p>
        <Button size="md" onClick={() => setAnadiendo(true)}>
          <UserPlus size={16} />
          Añadir personal
        </Button>
      </div>

      {personal.length === 0 ? (
        <EmptyState
          icon={<Users size={44} />}
          title="Todavía no hay personal"
          description="Añade al menos un administrador para que el centro médico pueda entrar a su panel y gestionar sus especialistas y pagos en cuotas."
        />
      ) : (
        <div className="flex flex-col gap-2">
          {personal.map((s) => (
            <FilaPersonal
              key={s.userId}
              miembro={s}
              onEditar={() => setEditando(s)}
              onResetear={() => setReseteando(s)}
              onQuitar={() => setQuitando(s)}
            />
          ))}
        </div>
      )}

      {anadiendo && <AltaPersonal centerId={centerId} onDone={refrescar} onClose={() => setAnadiendo(false)} />}

      {editando && (
        <EdicionPersonal
          centerId={centerId}
          miembro={editando}
          onDone={refrescar}
          onClose={() => setEditando(null)}
        />
      )}

      {reseteando && (
        <ReseteoContrasena centerId={centerId} miembro={reseteando} onClose={() => setReseteando(null)} />
      )}

      {quitando && (
        <BajaPersonal centerId={centerId} miembro={quitando} onDone={refrescar} onClose={() => setQuitando(null)} />
      )}
    </div>
  )
}

function FilaPersonal({
  miembro,
  onEditar,
  onResetear,
  onQuitar,
}: {
  miembro: PersonalDelCentro
  onEditar: () => void
  onResetear: () => void
  onQuitar: () => void
}) {
  const rol = ROL_CENTRO[miembro.role]
  const quien = miembro.fullName || miembro.email || 'esta persona'

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[var(--radius-panel-card)] bg-shell-card p-4">
      <div className="min-w-48 flex-1">
        <p className="flex flex-wrap items-center gap-2 type-panel-body font-semibold text-on-surface">
          {miembro.fullName || 'Sin nombre'}
          {miembro.isSelf && <Badge tone="brand">Tú</Badge>}
        </p>
        <p className="type-panel-body text-on-surface-variant">{miembro.email ?? 'Sin correo'}</p>
      </div>

      <div className="min-w-48 flex-1">
        <p className="type-panel-body text-on-surface">{rol.label}</p>
        <p className="type-panel-body text-on-surface-variant">{queHaceEnCentro(miembro)}</p>
      </div>

      <p className="hidden type-panel-body text-on-surface-variant lg:block">
        Desde {formatDateTime(miembro.createdAt)}
      </p>

      <div className="flex items-center gap-1">
        <IconButton variant="text" label={`Editar a ${quien}`} onClick={onEditar}>
          <Pencil size={18} />
        </IconButton>

        <IconButton variant="text" label={`Contraseña nueva para ${quien}`} onClick={onResetear}>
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
  const corta = value.length < MINIMO_CONTRASENA_CENTRO
  return (
    <div>
      <div className="flex items-end gap-2">
        <Input
          id={id}
          label="Contraseña"
          value={value}
          onChange={onChange}
          placeholder={`Al menos ${MINIMO_CONTRASENA_CENTRO} caracteres`}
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
          <RefreshCw size={16} />
          Generar
        </Button>
      </div>
      <p className={`mt-2 type-panel-body ${corta ? 'text-warning' : 'text-on-surface-variant'}`}>
        {corta
          ? `Muy corta: necesita al menos ${MINIMO_CONTRASENA_CENTRO} caracteres.`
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
  onChange: (v: boolean) => void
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
          ? 'No verá la pestaña Pagos en cuotas: ni los pacientes que registró antes ni el monto de cada consulta.'
          : 'Verá la pestaña Pagos en cuotas con los pacientes que registró y el monto de cada consulta.'}
      </p>
    </div>
  )
}

function AltaPersonal({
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
  const [role, setRole] = useState<MerchantRole>('gerente')
  const [soloRegistra, setSoloRegistra] = useState(true)
  const [password, setPassword] = useState(() => generatePassword())
  const [mandarCorreo, setMandarCorreo] = useState(true)
  const [correoResultado, setCorreoResultado] = useState<
    ResultadoBienvenidaCentro | { status: 'error'; error: string } | null
  >(null)
  const [creada, setCreada] = useState(false)

  const correoOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())

  const mutation = useMutation({
    mutationFn: async () => {
      const userId = await agregarPersonalCentro({
        centerId,
        email,
        password,
        fullName,
        role,
        soloRegistra,
      })

      let correo: ResultadoBienvenidaCentro | { status: 'error'; error: string } | null = null
      if (mandarCorreo) {
        try {
          correo = await enviarBienvenidaCentro({ centerId, userId, password })
        } catch (e) {
          correo = { status: 'error', error: describeError(e) ?? 'No se pudo enviar' }
        }
      }
      return correo
    },
    onSuccess: (correo) => {
      setCorreoResultado(correo)
      setCreada(true)
      onDone()
    },
  })

  if (creada) {
    return (
      <ConfirmDialog
        title="Cuenta creada"
        summary={`${fullName || email} ya puede entrar al panel del centro médico como ${ROL_CENTRO[role].label.toLowerCase()}.`}
        detail={
          <div className="flex flex-col gap-3">
            <Credenciales email={email.trim()} password={password} />
            {correoResultado && (
              <p
                className={`type-panel-body ${
                  correoResultado.status === 'enviado' ? 'text-on-surface-variant' : 'text-warning'
                }`}
              >
                {correoResultado.status === 'enviado'
                  ? `Le enviamos sus datos de acceso a ${email.trim()}, con copia a Helios.`
                  : correoResultado.status === 'sin_configurar'
                    ? 'No se envió el correo: el envío de correos no está configurado. Pásale los datos por otro canal.'
                    : `No se pudo enviar el correo${'reason' in correoResultado && correoResultado.reason ? ` (${correoResultado.reason})` : 'error' in correoResultado && correoResultado.error ? ` (${correoResultado.error})` : ''}. Pásale los datos por otro canal.`}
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
      title="Añadir personal del centro"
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
          <Select id="centro-alta-rol" label="Rol" value={role} options={ROLES_CENTRO} onChange={setRole} />
          <p className="type-panel-body text-on-surface-variant">{queHaceEnCentro({ role, soloRegistra })}</p>
          {role === 'cajero' && (
            <CasillaSoloRegistra id="centro-alta-solo-registra" checked={soloRegistra} onChange={setSoloRegistra} />
          )}

          <CampoContrasena id="centro-alta-clave" value={password} onChange={setPassword} />

          <Checkbox
            id="centro-alta-bienvenida"
            label="Enviarle por correo sus datos de acceso (con copia a Helios)"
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
            : password.length < MINIMO_CONTRASENA_CENTRO
              ? `La contraseña necesita al menos ${MINIMO_CONTRASENA_CENTRO} caracteres`
              : undefined
      }
      busy={mutation.isPending}
      error={mutation.isError ? describeError(mutation.error) : undefined}
      onConfirm={() => mutation.mutate()}
      onClose={onClose}
    />
  )
}

function EdicionPersonal({
  centerId,
  miembro,
  onDone,
  onClose,
}: {
  centerId: string
  miembro: PersonalDelCentro
  onDone: () => void
  onClose: () => void
}) {
  const avisar = useToast()
  const [fullName, setFullName] = useState(miembro.fullName)
  const [role, setRole] = useState<MerchantRole>(miembro.role)
  const [soloRegistra, setSoloRegistra] = useState(miembro.soloRegistra)

  const cambioDeRol = role !== miembro.role
  const cambioDeNombre = fullName.trim() !== miembro.fullName
  const cambioDeAcceso = (role === 'cajero' && soloRegistra) !== miembro.soloRegistra

  const mutation = useMutation({
    mutationFn: () =>
      actualizarPersonalCentro({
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
      title="Editar personal"
      summary={`${miembro.email ?? 'Sin correo'} entra al panel de este centro médico.`}
      detail={
        <div className="flex flex-col gap-3">
          <Input
            id="centro-editar-nombre"
            label="Nombre y apellido"
            value={fullName}
            onChange={setFullName}
            autoFocus
          />
          <Select id="centro-editar-rol" label="Rol" value={role} options={ROLES_CENTRO} onChange={setRole} />
          <p className="type-panel-body text-on-surface-variant">{queHaceEnCentro({ role, soloRegistra })}</p>
          {role === 'cajero' && (
            <CasillaSoloRegistra id="centro-editar-solo-registra" checked={soloRegistra} onChange={setSoloRegistra} />
          )}
          {miembro.isSelf && cambioDeRol && (
            <p className="type-panel-body text-warning">
              No puedes cambiarte el rol a ti mismo. Que lo haga otro administrador o el equipo de Helios.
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

function ReseteoContrasena({
  centerId,
  miembro,
  onClose,
}: {
  centerId: string
  miembro: PersonalDelCentro
  onClose: () => void
}) {
  const [password, setPassword] = useState(() => generatePassword())
  const [hecho, setHecho] = useState(false)

  const mutation = useMutation({
    mutationFn: () =>
      cambiarContrasenaPersonalCentro({
        centerId,
        userId: miembro.userId,
        password,
      }),
    onSuccess: () => setHecho(true),
  })

  const quien = miembro.fullName || miembro.email || 'Esta persona'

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
      detail={<CampoContrasena id="centro-reset-clave" value={password} onChange={setPassword} />}
      confirmLabel="Cambiar la contraseña"
      bloqueo={
        password.length < MINIMO_CONTRASENA_CENTRO
          ? `La contraseña necesita al menos ${MINIMO_CONTRASENA_CENTRO} caracteres`
          : undefined
      }
      busy={mutation.isPending}
      error={mutation.isError ? describeError(mutation.error) : undefined}
      onConfirm={() => mutation.mutate()}
      onClose={onClose}
    />
  )
}

function BajaPersonal({
  centerId,
  miembro,
  onDone,
  onClose,
}: {
  centerId: string
  miembro: PersonalDelCentro
  onDone: () => void
  onClose: () => void
}) {
  const avisar = useToast()
  const quien = miembro.fullName || miembro.email || 'Esta persona'

  const mutation = useMutation({
    mutationFn: () => quitarPersonalCentro({ centerId, userId: miembro.userId }),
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
          La cuenta no se borra: los pagos en cuotas que registró siguen apuntando a ella para conservar el historial.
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
