import { useState } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, CircleCheck, RefreshCw } from 'lucide-react'

import { CampoDocumento } from '@/components/CampoDocumento'
import { LogoPicker } from '@/components/LogoPicker'
import { Credenciales } from '@/components/PersonalDelLocal'
import { VolverA } from '@/components/admin/ficha'
import { Button, Card, Checkbox, ErrorBox, Input, Select } from '@/components/ui'
import { BANKS } from '@/features/admin/banks'
import {
  CLAVE_CENTROS,
  agregarPersonalCentro,
  crearCentroMedico,
  enviarBienvenidaCentro,
} from '@/features/admin/centros/api'
import {
  ALTA_CENTRO_VACIA,
  MINIMO_CONTRASENA_CENTRO,
  motivoDeAdminInicial,
  motivoDeAltaCentro,
} from '@/features/admin/centros/centros'
import type { AdminInicialDeCentro, AltaDeCentro, ResultadoBienvenidaCentro } from '@/features/admin/centros/centros'
import { REDES_SOCIALES, digitosDeCuenta, formatoCuenta } from '@/features/admin/clinicas/clinicas'
import type { RedSocial } from '@/features/admin/clinicas/clinicas'
import { generatePassword } from '@/features/admin/password'
import { SOLO_QUIEN_CREA_CENTROS, usePuedeAfiliar } from '@/features/admin/role'
import { bancoDeCuenta } from '@/features/afiliacion/pasos'
import { LETRAS_RIF, LETRAS_TITULAR } from '@/lib/documento'
import { describeError } from '@/lib/supabase'

const OPCIONES_BANCO = BANKS.map((b) => ({ value: b.name, label: b.name }))

type DespuesDeCrearCentro = {
  centerId: string
  usuario: { email: string; password: string } | { error: string } | null
  correo: ResultadoBienvenidaCentro | { status: 'error'; error: string } | null
}

/**
 * Alta de un centro médico (`/admin/centros/alta`): datos del centro, teléfono
 * de contacto heredado en el directorio, cuenta de pago compartida y usuario
 * administrador inicial con contraseña y envío de bienvenida.
 */
export function PaginaDeAltaCentro() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const puedeCrear = usePuedeAfiliar()

  const [logoFolder] = useState(() => `centro-${crypto.randomUUID()}`)
  const [alta, setAlta] = useState<AltaDeCentro>(ALTA_CENTRO_VACIA)
  const [admin, setAdmin] = useState<AdminInicialDeCentro>(() => ({
    crearUsuario: true,
    fullName: '',
    email: '',
    password: generatePassword(),
    enviarBienvenida: true,
  }))
  const [adminEmailEditado, setAdminEmailEditado] = useState(false)
  const [conRed, setConRed] = useState(false)
  const [conLogo, setConLogo] = useState(false)
  const [conPagoMovil, setConPagoMovil] = useState(false)
  const [despues, setDespues] = useState<DespuesDeCrearCentro | null>(null)

  function actualizarAlta(siguiente: AltaDeCentro) {
    const banco = bancoDeCuenta(siguiente.accountNumber)
    setAlta({
      ...siguiente,
      bank: banco || (digitosDeCuenta(siguiente.accountNumber).length >= 4 ? '' : siguiente.bank),
    })
  }

  const campo = (k: keyof AltaDeCentro) => (v: string) => {
    actualizarAlta({ ...alta, [k]: v })
    if (k === 'email' && !adminEmailEditado) {
      setAdmin((prev) => ({ ...prev, email: v }))
    }
  }

  const mutation = useMutation({
    mutationFn: async (): Promise<DespuesDeCrearCentro> => {
      const centerId = await crearCentroMedico(alta)
      const resultado: DespuesDeCrearCentro = { centerId, usuario: null, correo: null }
      if (!admin.crearUsuario) return resultado

      const email = admin.email.trim().toLowerCase()
      let userId: string
      try {
        userId = await agregarPersonalCentro({
          centerId,
          email,
          password: admin.password,
          fullName: admin.fullName,
          role: 'gerente',
          soloRegistra: false,
        })
        resultado.usuario = { email, password: admin.password }
      } catch (e) {
        resultado.usuario = { error: describeError(e) ?? 'No se pudo crear' }
        return resultado
      }

      if (admin.enviarBienvenida) {
        try {
          resultado.correo = await enviarBienvenidaCentro({
            centerId,
            userId,
            password: admin.password,
          })
        } catch (e) {
          resultado.correo = { status: 'error', error: describeError(e) ?? 'No se pudo enviar' }
        }
      }
      return resultado
    },
    onSuccess: (resultado) => {
      void queryClient.invalidateQueries({ queryKey: CLAVE_CENTROS })
      setDespues(resultado)
      window.scrollTo({ top: 0 })
    },
  })

  const volver = <VolverA link={{ to: '/admin/centros' }}>Centros médicos</VolverA>

  if (despues) {
    return (
      <>
        {volver}
        <div className="flex flex-col gap-5">
          <h2 className="type-panel-section text-on-surface">{alta.name.trim()} ya está dado de alta</h2>

          {despues.usuario && 'password' in despues.usuario && (
            <>
              <p className="type-panel-body text-on-surface-variant">
                {admin.fullName.trim()} entra al panel del centro médico como administrador con estos datos:
              </p>
              <Credenciales email={despues.usuario.email} password={despues.usuario.password} />
            </>
          )}

          <ResumenDespuesDeCrear despues={despues} />

          <div className="flex flex-wrap items-start gap-3">
            <Button
              size="md"
              onClick={() =>
                void navigate({
                  to: '/admin/clinicas/alta',
                  search: { centro: despues.centerId },
                })
              }
            >
              Afiliar primer especialista
            </Button>
            <Button
              size="md"
              variant="tonal"
              onClick={() =>
                void navigate({
                  to: '/admin/centros/$id',
                  params: { id: despues.centerId },
                })
              }
            >
              Ir a la ficha del centro
            </Button>
          </div>
        </div>
      </>
    )
  }

  const banco = bancoDeCuenta(alta.accountNumber)
  const digitos = digitosDeCuenta(alta.accountNumber).length
  const red = alta.socialNetwork === 'otra' ? null : REDES_SOCIALES.find((r) => r.value === alta.socialNetwork)?.label
  const bloqueo = !puedeCrear
    ? SOLO_QUIEN_CREA_CENTROS
    : (motivoDeAltaCentro(alta) ?? motivoDeAdminInicial(admin) ?? undefined)

  return (
    <>
      {volver}
      <div className="flex flex-col gap-6">
        <Bloque titulo="1. Datos del centro médico">
          <Input
            id="centro-nombre"
            label="Nombre del centro médico"
            value={alta.name}
            onChange={campo('name')}
            placeholder="Centro Médico La Trinidad"
            autoFocus
            className="sm:col-span-2"
          />
          <Input
            id="centro-razon"
            label="Razón social (opcional)"
            value={alta.legalName}
            onChange={campo('legalName')}
            placeholder="Policlínica La Trinidad C.A."
          />
          <CampoDocumento
            id="centro-rif"
            label="RIF (opcional)"
            value={alta.taxId}
            onChange={campo('taxId')}
            letras={LETRAS_RIF}
          />
          <Input
            id="centro-telefono"
            label="Teléfono / WhatsApp de contacto (directorio)"
            value={alta.phone}
            onChange={campo('phone')}
            inputMode="tel"
            placeholder="0414 1234567"
            hint="Los especialistas de este centro heredarán este número en el directorio público."
          />
          <Input
            id="centro-correo"
            label="Correo del centro médico"
            type="email"
            value={alta.email}
            onChange={campo('email')}
            placeholder="administracion@centro.com"
          />
          <Input
            id="centro-direccion"
            label="Dirección"
            value={alta.address}
            onChange={campo('address')}
            placeholder="Av. Principal, Torre Médica, piso 2"
            className="sm:col-span-2"
          />
          <Input
            id="centro-ciudad"
            label="Ciudad (opcional)"
            value={alta.city}
            onChange={campo('city')}
            placeholder="Caracas"
          />
          <span className="hidden sm:block" />

          <Opcional abierto={conRed} onAbrir={() => setConRed(true)} texto="Añadir red social">
            <Select<RedSocial>
              id="centro-red-social"
              label="Red social (opcional)"
              value={alta.socialNetwork}
              placeholder="Ninguna"
              options={[...REDES_SOCIALES]}
              onChange={(v) => actualizarAlta({ ...alta, socialNetwork: v })}
            />
            <Input
              id="centro-red-usuario"
              label={red ? `Usuario o enlace en ${red} (opcional)` : 'Usuario o enlace (opcional)'}
              value={alta.socialUser}
              onChange={campo('socialUser')}
              autoComplete="off"
              placeholder="@centromedico"
            />
          </Opcional>

          <Opcional abierto={conLogo} onAbrir={() => setConLogo(true)} texto="Subir logo del centro médico">
            <div className="sm:col-span-2">
              <LogoPicker
                folder={logoFolder}
                label="Logo del centro médico (opcional)"
                value={alta.logoUrl}
                onChange={(logoUrl) => setAlta((prev) => ({ ...prev, logoUrl }))}
              />
            </div>
          </Opcional>
        </Bloque>

        <Bloque titulo="2. Cuenta de pago compartida">
          <p className="type-panel-caption text-on-surface-variant sm:col-span-2">
            Todas las consultas de los especialistas afiliados a este centro se liquidarán en esta cuenta.
          </p>
          <Input
            id="centro-titular"
            label="Titular de la cuenta"
            value={alta.accountHolder}
            onChange={campo('accountHolder')}
            placeholder="Policlínica La Trinidad C.A."
          />
          <CampoDocumento
            id="centro-titular-doc"
            label="Cédula o RIF del titular"
            value={alta.holderDocument}
            onChange={campo('holderDocument')}
            letras={LETRAS_TITULAR}
          />
          <div className="sm:col-span-2">
            <Input
              id="centro-cuenta"
              label="Número de cuenta"
              value={formatoCuenta(alta.accountNumber)}
              onChange={(v) => actualizarAlta({ ...alta, accountNumber: digitosDeCuenta(v) })}
              inputMode="numeric"
              placeholder="0134 0000 0000 0000 0000"
              error={digitos >= 4 && !banco}
            />
            <p className={`mt-1 type-panel-caption ${digitos >= 4 && !banco ? 'text-error' : 'text-on-surface-variant'}`}>
              {banco ? (
                <span className="flex flex-wrap items-center justify-between gap-x-3">
                  <span className="inline-flex items-center gap-1.5 font-medium text-on-surface">
                    <CircleCheck size={13} aria-hidden className="text-primary" /> {banco}
                  </span>
                  <span className="tabular-nums">{digitos} de 20 dígitos</span>
                </span>
              ) : digitos >= 4 ? (
                'No reconocemos el banco por sus 4 primeros dígitos.'
              ) : (
                'Los 20 dígitos: el banco se reconoce por los 4 primeros.'
              )}
            </p>
          </div>
          <Opcional abierto={conPagoMovil} onAbrir={() => setConPagoMovil(true)} texto="Añadir Pago Móvil (opcional)">
            <Select
              id="centro-pm-banco"
              label="Banco del Pago Móvil"
              value={alta.pagoMovilBank}
              placeholder="Sin Pago Móvil"
              options={OPCIONES_BANCO}
              onChange={campo('pagoMovilBank')}
            />
            <Input
              id="centro-pm-telefono"
              label="Teléfono del Pago Móvil"
              value={alta.pagoMovilPhone}
              onChange={campo('pagoMovilPhone')}
              inputMode="tel"
              placeholder="0414 1234567"
            />
          </Opcional>
        </Bloque>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 type-panel-section text-on-surface">3. Acceso inicial al panel del centro</legend>
          <Card className="flex flex-col gap-4">
            <Checkbox
              id="centro-crear-admin"
              label="Crear usuario administrador inicial para entrar al panel del centro médico"
              checked={admin.crearUsuario}
              onChange={(crearUsuario) => setAdmin((prev) => ({ ...prev, crearUsuario }))}
            />

            {admin.crearUsuario && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  id="centro-admin-nombre"
                  label="Nombre y apellido del administrador"
                  value={admin.fullName}
                  onChange={(fullName) => setAdmin((prev) => ({ ...prev, fullName }))}
                  placeholder="María González"
                />
                <Input
                  id="centro-admin-correo"
                  label="Correo para iniciar sesión"
                  type="email"
                  value={admin.email}
                  onChange={(email) => {
                    setAdminEmailEditado(true)
                    setAdmin((prev) => ({ ...prev, email }))
                  }}
                  placeholder="administracion@centro.com"
                />
                <div className="sm:col-span-2">
                  <div className="flex items-end gap-2">
                    <Input
                      id="centro-admin-clave"
                      label="Contraseña inicial"
                      value={admin.password}
                      onChange={(password) => setAdmin((prev) => ({ ...prev, password }))}
                      placeholder={`Al menos ${MINIMO_CONTRASENA_CENTRO} caracteres`}
                      autoComplete="off"
                      error={admin.password.length < MINIMO_CONTRASENA_CENTRO}
                      className="flex-1"
                    />
                    <Button
                      size="md"
                      variant="tonal"
                      onClick={() => setAdmin((prev) => ({ ...prev, password: generatePassword() }))}
                      title="Generar una contraseña nueva"
                    >
                      <RefreshCw size={16} />
                      Generar
                    </Button>
                  </div>
                  <p
                    className={`mt-1.5 type-panel-caption ${
                      admin.password.length < MINIMO_CONTRASENA_CENTRO ? 'text-warning' : 'text-on-surface-variant'
                    }`}
                  >
                    {admin.password.length < MINIMO_CONTRASENA_CENTRO
                      ? `Muy corta: necesita al menos ${MINIMO_CONTRASENA_CENTRO} caracteres.`
                      : 'Se mostrará una sola vez al terminar para que puedas copiarla.'}
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <Checkbox
                    id="centro-admin-bienvenida"
                    label="Enviarle por correo sus datos de acceso (con copia a Helios)"
                    checked={admin.enviarBienvenida}
                    onChange={(enviarBienvenida) => setAdmin((prev) => ({ ...prev, enviarBienvenida }))}
                  />
                </div>
              </div>
            )}
          </Card>
        </fieldset>

        {mutation.isError && <ErrorBox title="No se pudo crear el centro médico" detail={describeError(mutation.error)} />}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <Button
            size="md"
            className="w-full sm:w-auto"
            disabled={!!bloqueo || mutation.isPending}
            motivoApagado={mutation.isPending ? undefined : bloqueo}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? 'Creando…' : 'Crear centro médico'}
          </Button>
          <Button
            variant="text"
            size="md"
            className="w-full sm:w-auto"
            onClick={() => void navigate({ to: '/admin/centros' })}
          >
            Cancelar
          </Button>
        </div>

        <p className="type-panel-caption text-on-surface-variant">
          El centro médico nace activo y con su cuenta de pago lista para afiliar especialistas.
        </p>
      </div>
    </>
  )
}

function ResumenDespuesDeCrear({ despues }: { despues: DespuesDeCrearCentro }) {
  const lineas: Array<{ ok: boolean; texto: string }> = []
  const u = despues.usuario

  if (u && 'error' in u) {
    lineas.push({
      ok: false,
      texto: `No se creó el administrador inicial: ${u.error}. Puedes darle su acceso desde la ficha del centro.`,
    })
  }

  const c = despues.correo
  if (c) {
    if (c.status === 'enviado') {
      lineas.push({ ok: true, texto: 'Le enviamos sus datos de acceso por correo, con copia a Helios.' })
    } else if (c.status === 'sin_configurar') {
      lineas.push({
        ok: false,
        texto: 'No se envió el correo: el envío de correos no está configurado. Pásale los datos por otro canal.',
      })
    } else {
      const detalle = 'reason' in c ? c.reason : c.error
      lineas.push({
        ok: false,
        texto: `No se pudo enviar el correo${detalle ? ` (${detalle})` : ''}. Pásale los datos por otro canal.`,
      })
    }
  }

  if (lineas.length === 0) return null
  return (
    <ul className="flex flex-col gap-1">
      {lineas.map((l) => (
        <li key={l.texto} className={`type-panel-body ${l.ok ? 'text-on-surface-variant' : 'text-warning'}`}>
          {l.texto}
        </li>
      ))}
    </ul>
  )
}

function Bloque({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-3 type-panel-section text-on-surface">{titulo}</legend>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  )
}

function Opcional({
  abierto,
  onAbrir,
  texto,
  children,
}: {
  abierto: boolean
  onAbrir: () => void
  texto: string
  children: ReactNode
}) {
  if (abierto) return <>{children}</>
  return (
    <button
      type="button"
      onClick={onAbrir}
      className="inline-flex items-center gap-1 justify-self-start type-panel-caption font-medium text-primary underline-offset-4 hover:underline sm:col-span-2"
    >
      <ChevronDown size={14} aria-hidden /> {texto}
    </button>
  )
}
