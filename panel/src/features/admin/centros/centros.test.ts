/**
 * Pruebas de los centros médicos.
 *
 *   npx tsx src/features/admin/centros/centros.test.ts
 */
import {
  ALTA_CENTRO_VACIA,
  borradorDePerfilCentro,
  cambiosDePerfilCentro,
  casaCentroConLaBusqueda,
  datosDeAltaCentro,
  filtrarCentros,
  leerCentros,
  leerDetalleCentro,
  leerPersonalCentro,
  leerResultadoAsignarCentro,
  leerResultadoBienvenidaCentro,
  motivoDeAdminInicial,
  motivoDeAltaCentro,
  motivoDePerfilCentro,
  queHaceEnCentro,
} from './centros'
import type { AltaDeCentro } from './centros'

let fallos = 0
function igual(nombre: string, obtenido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtenido) === JSON.stringify(esperado)
  if (!ok) {
    fallos++
    console.error(`✗ ${nombre}\n  esperado: ${JSON.stringify(esperado)}\n  obtenido: ${JSON.stringify(obtenido)}`)
  } else {
    console.log(`✓ ${nombre}`)
  }
}

// ── Alta de centro médico ──────────────────────────────────────────────────

const altaValida: AltaDeCentro = {
  ...ALTA_CENTRO_VACIA,
  name: 'Centro Médico La Trinidad',
  legalName: 'Policlínica La Trinidad C.A.',
  taxId: 'J123456789',
  phone: '0212 949 6411',
  email: 'admin@latrinidad.com',
  address: 'Av. Intercomunal La Trinidad, Baruta',
  city: 'Caracas',
  accountHolder: 'Policlínica La Trinidad C.A.',
  holderDocument: 'J123456789',
  bank: 'Banesco',
  accountNumber: '01340000000000000001',
}

igual('un alta válida con cuenta bancaria pasa', motivoDeAltaCentro(altaValida), null)
igual('sin nombre no pasa', motivoDeAltaCentro({ ...altaValida, name: 'A' }) !== null, true)
igual('sin teléfono venezolano no pasa', motivoDeAltaCentro({ ...altaValida, phone: '12345' }) !== null, true)
igual('sin correo válido no pasa', motivoDeAltaCentro({ ...altaValida, email: 'mal' }) !== null, true)
igual('sin dirección no pasa', motivoDeAltaCentro({ ...altaValida, address: 'abc' }) !== null, true)
igual('RIF corto no pasa', motivoDeAltaCentro({ ...altaValida, taxId: 'J123' }) !== null, true)
igual('RIF solo letra cuenta como vacío', motivoDeAltaCentro({ ...altaValida, taxId: 'J' }), null)
igual('cuenta de otro banco no pasa', motivoDeAltaCentro({ ...altaValida, accountNumber: '01050000000000000001' }) !== null, true)
igual('sin cuenta ni Pago Móvil no pasa', motivoDeAltaCentro({ ...altaValida, bank: '', accountNumber: '' }) !== null, true)
igual(
  'solo Pago Móvil pasa',
  motivoDeAltaCentro({
    ...altaValida,
    bank: '',
    accountNumber: '',
    pagoMovilBank: 'Mercantil',
    pagoMovilPhone: '0414 1234567',
  }),
  null,
)
igual(
  'Pago Móvil con fijo no pasa',
  motivoDeAltaCentro({
    ...altaValida,
    bank: '',
    accountNumber: '',
    pagoMovilBank: 'Mercantil',
    pagoMovilPhone: '0212 5551234',
  }) !== null,
  true,
)

const payload = datosDeAltaCentro({ ...altaValida, email: ' Admin@LaTrinidad.COM ', socialNetwork: 'instagram', socialUser: ' @ la.trinidad ' })
igual('el payload limpia correo, RIF y red social', [payload.email, payload.tax_id, payload.social_user, payload.account_number], [
  'admin@latrinidad.com',
  'J123456789',
  '@la.trinidad',
  '01340000000000000001',
])

// ── Admin inicial ──────────────────────────────────────────────────────────

igual(
  'si no crea usuario inicial, no exige datos',
  motivoDeAdminInicial({ crearUsuario: false, fullName: '', email: '', password: '', enviarBienvenida: false }),
  null,
)
igual(
  'si crea usuario inicial con datos completos, pasa',
  motivoDeAdminInicial({ crearUsuario: true, fullName: 'María Gómez', email: 'maria@centro.com', password: 'Password123', enviarBienvenida: true }),
  null,
)
igual(
  'si crea usuario inicial con contraseña corta, falla',
  motivoDeAdminInicial({ crearUsuario: true, fullName: 'María Gómez', email: 'maria@centro.com', password: '123', enviarBienvenida: true }) !== null,
  true,
)

// ── Lectura y búsqueda ─────────────────────────────────────────────────────

const lista = leerCentros([
  {
    id: 'c1',
    name: 'Centro Médico Ávila',
    legal_name: 'Inversiones Ávila C.A.',
    tax_id: 'J-40123456-7',
    status: 'active',
    is_test: false,
    phone: '+582125551234',
    email: 'hola@avila.com',
    address: 'Av. San Juan Bosco, Altamira',
    city: 'Caracas',
    doctors_count: 5,
    active_doctors_count: 4,
    staff_count: 2,
    sales_30d: 18,
    financed_30d: '1450.50',
    pending_usd: '320.00',
    created_at: '2026-12-01T10:00:00Z',
  },
  {
    id: 'c2',
    name: 'Policlínica del Norte',
    status: 'paused',
    is_test: true,
    phone: '+584141112233',
    address: 'Av. Bolívar',
    city: 'Valencia',
    doctors_count: 1,
    active_doctors_count: 0,
    staff_count: 1,
    sales_30d: 0,
    financed_30d: null,
    pending_usd: null,
    created_at: '2026-12-02T10:00:00Z',
  },
])

igual('lee lista de centros con montos y nulls del capacitador', [lista[0].financed30d, lista[1].financed30d, lista[0].activeDoctorsCount], [1450.5, null, 4])
igual('busca sin tilde', casaCentroConLaBusqueda(lista[0], 'avila'), true)
igual('busca por RIF sin guiones', casaCentroConLaBusqueda(lista[0], 'j401234567'), true)
igual('busca por teléfono local', casaCentroConLaBusqueda(lista[1], '04141112233'), true)
igual('filtra por estado', filtrarCentros(lista, { estado: 'paused' }).map((c) => c.id), ['c2'])

// ── Detalle y edición de perfil ────────────────────────────────────────────

const detalle = leerDetalleCentro({
  center: {
    id: 'c1',
    name: 'Centro Médico Ávila',
    legal_name: 'Inversiones Ávila C.A.',
    tax_id: 'J-40123456-7',
    status: 'active',
    is_test: false,
    phone: '+582125551234',
    email: 'hola@avila.com',
    address: 'Av. San Juan Bosco, Altamira',
    city: 'Caracas',
    logo_url: null,
    social_network: 'instagram',
    social_user: '@centroavila',
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-05T10:00:00Z',
  },
  payout_account: {
    medical_center_id: 'c1',
    bank: 'Banesco',
    account_holder: 'Inversiones Ávila C.A.',
    holder_document: 'J-40123456-7',
    account_number: '01340000000000000001',
    pago_movil_phone: null,
    pago_movil_bank: null,
    updated_at: '2026-12-01T10:00:00Z',
    updated_by_name: 'Javier',
  },
  doctors: [
    {
      id: 'm1',
      name: 'Dra. Ana Lara',
      owner_name: 'Ana Lara',
      doctor_title: 'Dra.',
      specialty: 'Cardiología',
      status: 'active',
      phone: '+584141234567',
      email: 'ana@lara.com',
      is_test: false,
      sales_30d: 6,
      financed_30d: 480,
      pending_usd: 120,
      has_access: true,
      has_bot: true,
    },
  ],
  staff: [
    {
      user_id: 'u1',
      name: 'María Gómez',
      email: 'maria@avila.com',
      role: 'gerente',
      solo_registra: false,
      created_at: '2026-12-01T10:00:00Z',
    },
  ],
  pending_usd: 120,
  stats: { sales_7d: 2, financed_7d: 160, sales_30d: 6, financed_30d: 480, sales_90d: 10, financed_90d: 820 },
})

igual('lee detalle con especialistas, cuenta y stats', [detalle.doctors.length, detalle.payoutAccount?.bank, detalle.stats?.financed90d], [1, 'Banesco', 820])

const borrador = borradorDePerfilCentro(detalle.center)
igual('el borrador sin cambios no genera diff', cambiosDePerfilCentro(detalle.center, borrador), null)
igual('el borrador inicial es válido', motivoDePerfilCentro(borrador), null)
igual(
  'un cambio en nombre y ciudad manda solo eso',
  cambiosDePerfilCentro(detalle.center, { ...borrador, name: 'Centro Ávila Plus', city: 'Baruta' }),
  { name: 'Centro Ávila Plus', city: 'Baruta' },
)

// ── Personal y asignación ──────────────────────────────────────────────────

const personal = leerPersonalCentro([
  { user_id: 'u1', full_name: 'María', email: 'm@c.com', role: 'cajero', solo_registra: true, is_active: true, is_self: false, created_at: '2026-12-01T00:00:00Z' },
])
igual('lee personal del centro con solo_registra', [personal[0].role, personal[0].soloRegistra], ['cajero', true])
igual('descripción de secretaria solo registra', queHaceEnCentro(personal[0]).includes('sin ver el historial'), true)
igual('lee resultado de bienvenida', leerResultadoBienvenidaCentro({ ok: true, sent: true, reason: null, status: 'enviado' }).status, 'enviado')
igual('lee resultado de asignar centro', leerResultadoAsignarCentro({ ok: true, medical_center_id: null, medical_center_name: null, has_own_payout_account: false }).hasOwnPayoutAccount, false)

if (fallos > 0) {
  console.error(`\n${fallos} ${fallos === 1 ? 'prueba falló' : 'pruebas fallaron'}`)
  process.exit(1)
}
console.log('\nTodo bien.')
