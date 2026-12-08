import { useEffect, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react'

import { HeliosLogo } from '@/components/HeliosLogo'
import { P } from '@/components/prose'
import { Card, claseDeBoton } from '@/components/ui'
import { cabeceraPublica } from '@/config/sitio'

type VerificacionSearch = {
  verificationSessionId?: string
  session_id?: string
  status?: string
}

function leerParametro(valor: unknown): string | undefined {
  if (typeof valor !== 'string') return undefined
  const limpio = valor.trim()
  return limpio !== '' ? limpio : undefined
}

export const Route = createFileRoute('/verificacion')({
  validateSearch: (search: Record<string, unknown>): VerificacionSearch => ({
    verificationSessionId: leerParametro(search.verificationSessionId),
    session_id: leerParametro(search.session_id),
    status: leerParametro(search.status),
  }),
  head: () => {
    const base = cabeceraPublica({
      titulo: 'Verificación de identidad | Helios',
      descripcion:
        'Confirmación de tu verificación de identidad para continuar con tu pago en cuotas en Helios.',
      ruta: '/verificacion',
      aspecto: 'panel',
      indexar: false,
    })
    return {
      ...base,
      meta: base.meta.map((m) =>
        m.name === 'robots' ? { name: 'robots', content: 'noindex, nofollow' } : m,
      ),
    }
  },
  component: Verificacion,
})

type EstadoPantalla = 'cargando' | 'verificada' | 'fallida' | 'recibida'

function resolverEstado(
  sincronizando: boolean,
  syncStatus: string | null,
  statusParam: string | undefined,
): EstadoPantalla {
  if (sincronizando) return 'cargando'

  const s = syncStatus?.trim().toLowerCase() ?? ''
  if (s === 'aprobado' || s === 'en_revision') return 'verificada'
  if (s === 'rechazado' || s === 'abandonado' || s === 'error_proveedor') return 'fallida'

  const p = statusParam?.trim().toLowerCase() ?? ''
  if (p === 'approved' || p === 'in review' || p === 'in_review') return 'verificada'
  if (p === 'declined' || p === 'abandoned' || p === 'expired' || p === 'kyc expired') {
    return 'fallida'
  }

  return 'recibida'
}

const MENSAJES: Record<
  EstadoPantalla,
  { titulo: string; detalle: string }
> = {
  cargando: {
    titulo: 'Confirmando tu verificación…',
    detalle:
      'Estamos confirmando el resultado para enviarte los siguientes pasos por WhatsApp y continuar con tu pago en cuotas.',
  },
  verificada: {
    titulo: '¡Identidad verificada!',
    detalle:
      'Ya te enviamos los siguientes pasos por WhatsApp para continuar con tu pago en cuotas.',
  },
  fallida: {
    titulo: 'No pudimos completar la verificación',
    detalle:
      'Vuelve a la conversación de WhatsApp con Helios para intentarlo de nuevo o escribirnos.',
  },
  recibida: {
    titulo: 'Verificación recibida',
    detalle:
      'Vuelve a la conversación de WhatsApp con Helios para continuar con tu pago en cuotas.',
  },
}

/**
 * VERIFICACIÓN DE IDENTIDAD — `/verificacion`.
 *
 * Página de retorno desde Didit. No se enlaza ni se indexa (`noindex, nofollow`
 * y fuera de `PAGINAS_PUBLICAS`): el paciente llega solo tras completar o
 * cerrar el flujo de cámara enviado por WhatsApp. Al montar en el cliente llama
 * a `didit-sync` una sola vez para sincronizar el resultado y recuperar el
 * enlace directo al WhatsApp de Helios.
 */
function Verificacion() {
  const { verificationSessionId, session_id, status: statusParam } = Route.useSearch()
  const sessionId = verificationSessionId ?? session_id ?? ''

  const [sincronizando, setSincronizando] = useState(true)
  const [syncStatus, setSyncStatus] = useState<string | null>(null)
  const [whatsappUrl, setWhatsappUrl] = useState<string | null>(null)
  const [errorSync, setErrorSync] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const baseUrl = import.meta.env.VITE_SUPABASE_URL
    const apiKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

    if (!baseUrl || !apiKey) {
      setSincronizando(false)
      setErrorSync(true)
      return () => controller.abort()
    }

    async function sincronizar() {
      try {
        const res = await fetch(`${baseUrl}/functions/v1/didit-sync`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: apiKey,
          },
          body: JSON.stringify({ session_id: sessionId }),
          signal: controller.signal,
        })
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`)
        }
        const data = (await res.json()) as {
          ok?: boolean
          synced?: boolean
          status?: string | null
          whatsapp_url?: string | null
        }
        if (controller.signal.aborted) return
        setSyncStatus(typeof data.status === 'string' && data.status ? data.status : null)
        setWhatsappUrl(
          typeof data.whatsapp_url === 'string' && data.whatsapp_url ? data.whatsapp_url : null,
        )
        if (data.ok === false) {
          setErrorSync(true)
        }
      } catch {
        if (controller.signal.aborted) return
        setErrorSync(true)
      } finally {
        if (!controller.signal.aborted) {
          setSincronizando(false)
        }
      }
    }

    void sincronizar()
    return () => controller.abort()
  }, [sessionId])

  const estado = resolverEstado(sincronizando, syncStatus, statusParam)
  const mensaje = MENSAJES[estado]

  return (
    <div className="pagina-sencilla min-h-screen px-6 py-12 sm:py-16">
      <div className="mx-auto w-full max-w-3xl">
        <header className="flex flex-col items-start">
          <HeliosLogo height={32} />
          <h1 className="mt-[var(--spacing-shell-gap-block)] pagina-sencilla-titulo text-on-surface">
            Verificación de identidad
          </h1>
        </header>

        <Card className="mt-[var(--spacing-shell-gap-block)]">
          <div className="flex items-start gap-3">
            {estado === 'cargando' ? (
              <Loader2 className="mt-1 size-6 shrink-0 animate-spin text-primary" aria-hidden />
            ) : estado === 'verificada' ? (
              <CheckCircle2 className="mt-1 size-6 shrink-0 text-success" aria-hidden />
            ) : estado === 'fallida' ? (
              <AlertCircle className="mt-1 size-6 shrink-0 text-warning" aria-hidden />
            ) : (
              <CheckCircle2 className="mt-1 size-6 shrink-0 text-primary" aria-hidden />
            )}
            <div>
              <h2 className="type-title-medium text-on-surface" role="status">
                {mensaje.titulo}
              </h2>
              <P>{mensaje.detalle}</P>
              {errorSync && !sincronizando && (
                <P>
                  Si todavía no ves la confirmación en el chat, vuelve a escribirnos por WhatsApp y
                  te ayudamos a continuar con tu pago en cuotas.
                </P>
              )}
            </div>
          </div>

          <div className="mt-6">
            <a
              href={whatsappUrl ?? 'https://wa.me/'}
              target="_blank"
              rel="noopener noreferrer"
              className={claseDeBoton('filled', 'md')}
            >
              Volver a WhatsApp
            </a>
          </div>
        </Card>

        <div className="mt-[var(--spacing-shell-gap-block)] flex flex-wrap gap-x-6 gap-y-2">
          <Link
            to="/legal/terminos"
            className="type-body-small text-on-surface-variant underline-offset-4 hover:underline"
          >
            Términos y condiciones
          </Link>
          <Link
            to="/legal/privacidad"
            className="type-body-small text-on-surface-variant underline-offset-4 hover:underline"
          >
            Política de privacidad
          </Link>
        </div>
      </div>
    </div>
  )
}
