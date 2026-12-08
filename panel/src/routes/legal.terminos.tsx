import { createFileRoute, Link } from '@tanstack/react-router'

import { HeliosLogo } from '@/components/HeliosLogo'
import { Lista, P } from '@/components/prose'
import { Card } from '@/components/ui'
import { operador } from '@/config/legal'
import { cabeceraPublica } from '@/config/sitio'

export const Route = createFileRoute('/legal/terminos')({
  head: () =>
    cabeceraPublica({
      titulo: 'Términos y condiciones · Helios',
      descripcion: 'Las condiciones del pago en cuotas de Helios para pacientes y para médicos y centros de salud: inicial, cuotas, Comisión Helios, límite y pagos.',
      ruta: '/legal/terminos',
      migas: [{ nombre: 'Términos y condiciones', ruta: '/legal/terminos' }],
      aspecto: 'panel',
    }),
  component: Terminos,
})

/**
 * TÉRMINOS Y CONDICIONES — `/legal/terminos`.
 *
 * Las reglas del servicio que ya están decididas (Javier, 2026-10-06), dichas
 * en claro para el paciente y para el médico o centro. No inventa cláusulas:
 * lo que todavía no está decidido (RIF, domicilio, jurisdicción) no aparece.
 * Las mismas condiciones del paciente van en su comprobante
 * (`terms_versions`), y el centro firma además su contrato de afiliación.
 *
 * Mismo vocabulario que la portada: «pago en cuotas» y «Comisión
 * Helios», nunca «préstamo» ni «financiamiento».
 */
function Terminos() {
  return (
    <div className="pagina-sencilla min-h-screen px-6 py-12 sm:py-16">
      <div className="mx-auto w-full max-w-3xl">
        <header className="flex flex-col items-start">
          <Link to="/" aria-label="Helios, ir a la portada">
            <HeliosLogo height={32} />
          </Link>
          <h1 className="mt-[var(--spacing-shell-gap-block)] pagina-sencilla-titulo text-on-surface">
            Términos y condiciones
          </h1>
          <p className="mt-2 type-body-small text-on-surface-faint">
            Vigentes desde el 17 de noviembre de 2026.
          </p>
        </header>

        <Card className="mt-[var(--spacing-shell-gap-block)]">
          <h2 className="type-title-medium text-on-surface">El servicio</h2>
          <P>
            Helios es una forma de pagar consultas y tratamientos de salud privada
            en cuotas, en los consultorios y centros afiliados de medicina,
            odontología y cosmetología. {operador()} opera Helios.
          </P>
        </Card>

        <Card className="mt-[var(--spacing-shell-gap-block)]">
          <h2 className="type-title-medium text-on-surface">Para pacientes</h2>
          <Lista>
            <li>
              El médico o el centro registra la consulta. Recibes un WhatsApp con
              el monto, la Comisión Helios, la inicial y tus dos cuotas con sus
              fechas, y el pago en cuotas solo existe si lo confirmas: respondiendo
              «Sí» y, cuando te lo pidamos, completando la verificación de tu
              identidad.
            </li>
            <li>
              Al confirmar, pagas la inicial ese mismo día. Tu pago en cuotas
              queda activo cuando se aprueba el pago de la inicial, y entonces te
              llega el comprobante por correo. Si no la pagas en las 2 horas
              siguientes a confirmar, el pago en cuotas se anula y te avisamos a
              ti y a tu médico. Basta con que nos envíes el pago (la captura o sus
              datos) dentro de ese plazo: si su aprobación tarda, esperamos.
            </li>
            <li>
              En tu primer pago en cuotas (y si aún no tenemos tu verificación),
              te enviamos por WhatsApp un enlace seguro para verificar tu
              identidad con tu cédula y una selfie, y al completarlo confirmas
              tu pago en cuotas. Guardamos esa verificación y sus imágenes para
              identificarte y gestionar el cobro de tus cuotas. Solo tiene
              acceso el equipo de Helios: ningún médico ni centro las ve.
            </li>
            <li>
              Pagas el 50% del total el día de la consulta (la inicial) y el
              resto en dos cuotas, a los 14 y a los 28 días de la consulta. Los
              pagos en cuotas registrados antes de que entraran en vigor estas
              condiciones conservan las suyas: sin inicial y con las fechas de su
              comprobante.
            </li>
            <li>
              La Comisión Helios es del 12% del monto de la consulta, más el
              IVA de esa comisión, y va incluida en la inicial y en las cuotas.
              Por ejemplo, en una consulta de $100 la Comisión Helios es de $12 y
              su IVA de $1,92: pagas $113,92, con una inicial de $56,96 el día de
              la consulta y dos cuotas de $28,48.
            </li>
            <li>
              Los montos están en la moneda de la consulta, dólares o euros. Se
              pagan en bolívares a la tasa oficial del BCV para esa moneda del día
              del pago, por Pago Móvil o transferencia a las
              cuentas que indica Helios. El comprobante del pago se envía por
              WhatsApp a Helios.
            </li>
            <li>
              El límite inicial es de $150: es lo máximo que puedes tener en
              cuotas a la vez, contando la consulta entera (la inicial no lo
              amplía). Lo que usaste vuelve a estar disponible cuando terminas de
              pagar esa consulta.
            </li>
            <li>
              Si una cuota vence sin pagarse, no puedes registrar otro pago en
              cuotas hasta ponerte al día. Con 30 días de atraso la cuenta se
              suspende, y con 60 se cierra.
              {/* Sin cargos por mora desde el 2026-10-07 (`late_fee_usd` = 0).
                  Si se retoman, aquí iba: «Tras 3 días de gracia se suma un
                  cargo de $2 por cada cuota vencida.» */}
            </li>
            <li>
              El servicio es solo para mayores de 18 años con cédula. Si quien se
              atiende es menor de edad, el pago en cuotas va a nombre de su
              representante.
            </li>
            <li>
              Ningún médico ni centro ve tus cuotas ni si estás al día: solo sabe
              si puedes pagar esa consulta en cuotas.
            </li>
          </Lista>
        </Card>

        <Card className="mt-[var(--spacing-shell-gap-block)]">
          <h2 className="type-title-medium text-on-surface">
            Para médicos y centros
          </h2>
          <Lista>
            <li>
              Helios le paga al médico o centro el 100% del precio de la consulta
              en dos partes: la mitad a los 8 días y la otra mitad a los 15 días
              de la consulta.
            </li>
            <li>
              El pago está garantizado desde que el paciente paga la inicial y su
              pago en cuotas queda activo: se hace aunque el paciente no pague sus
              cuotas. El cobro al paciente es responsabilidad de Helios. Si el
              paciente no paga la inicial a tiempo, el pago en cuotas se anula y
              se le avisa al médico o centro.
            </li>
            <li>
              Afiliarse no tiene costo: la Comisión Helios la paga el
              paciente. Al médico o centro no se le descuenta nada.
            </li>
            <li>
              Las consultas se registran desde la plataforma de Helios o por
              WhatsApp.
            </li>
            <li>
              No hay permanencia: el médico o centro puede cancelar su afiliación
              con aviso previo.
            </li>
          </Lista>
        </Card>

        <div className="mt-[var(--spacing-shell-gap-block)] flex flex-wrap gap-x-6 gap-y-2">
          <Link
            to="/legal/privacidad"
            className="type-body-small text-on-surface-variant underline-offset-4 hover:underline"
          >
            Política de privacidad
          </Link>
          <Link
            to="/soporte"
            className="type-body-small text-on-surface-variant underline-offset-4 hover:underline"
          >
            Soporte
          </Link>
        </div>
      </div>
    </div>
  )
}
