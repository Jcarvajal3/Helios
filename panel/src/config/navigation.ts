import type { LucideIcon } from 'lucide-react'
import { BarChart3, FilePlus2, FileText, FlaskConical, HandCoins, Landmark, UserCog } from 'lucide-react'

import { canSee } from '@/features/auth/permissions'
import type { Acceso, MerchantSection } from '@/features/auth/permissions'
import { pantalla } from '@/features/admin/catalogo'
import type { Ambito, IdPantalla } from '@/features/admin/catalogo'

export type NavItem = {
  label: string
  path: string
  icon: LucideIcon
  /** Igual que en el grupo, pero para un ítem suelto dentro de uno mixto. */
  superAdminOnly?: boolean
  /**
   * Solo en el super admin: de qué área es la pantalla. Da el tono de la raya
   * del ítem activo (`data-area`), que así es el de su área y no el de la
   * pantalla en la que se está.
   */
  espacio?: Ambito
  /**
   * La acción principal del panel, pintada como botón y no como enlace. Solo
   * la lleva «Nuevo pago en cuotas» de la clínica: es lo que se hace veinte
   * veces al día, y tiene que encontrarse sin leer el menú.
   */
  destacado?: boolean
  /**
   * El nombre en la barra de abajo del teléfono, si el de siempre no cabe en
   * un cuarto de pantalla: «Nuevo» por «Nuevo pago en cuotas».
   */
  corto?: string
  /**
   * Se abre en otra pestaña (`<a target="_blank">`) y no con el router: «Helios
   * Lab» es otro marco, con su propio menú, que no debe pisar el del panel.
   */
  nuevaPestana?: boolean
  /** Solo está activo con la ruta exacta: la raíz de un marco (`/lab`) es prefijo de todo lo suyo. */
  exacto?: boolean
}

/**
 * Un bloque del sidebar. Sin `title` se pinta como una lista suelta — es lo
 * que quiere el panel de la clínica, que tiene seis ítems y ninguno necesita
 * explicación. Con `title`, el rótulo es un botón que pliega el bloque.
 *
 * `superAdminOnly` esconde el grupo al operador: firmar clínicas es del
 * super admin (README §Separación de poderes). Es solo la UI; la barrera de
 * verdad la ponen las RPC contra `is_platform_admin()`.
 */
export type NavGroup = {
  title?: string
  items: NavItem[]
  superAdminOnly?: boolean
  /**
   * Solo en el super admin: el espacio de trabajo, o el bloque fijo, del
   * grupo. Da el punto de color de su cabecera.
   */
  espacio?: Ambito
}

/** Navegación del panel de la clínica: un solo grupo, sin título. */
export const merchantNavGroups: MerchantNavGroup[] = [
  {
    items: [
      // Los nombres son los de la recepción, no los del sistema: se
      // «registra» un pago en cuotas; lo que Helios le transfiere a la
      // clínica son «Lo que recibo» (antes «Pagos», que con «Pagos en cuotas»
      // justo encima se confundía). En el orden del trabajo: registrar, mirar
      // lo registrado y lo ganado, y después el dinero de la clínica.
      {
        label: 'Nuevo pago en cuotas',
        path: '/registrar',
        icon: FilePlus2,
        section: 'registrar',
        destacado: true,
        corto: 'Nuevo',
      },
      {
        label: 'Pagos en cuotas',
        path: '/financiamientos',
        icon: FileText,
        section: 'financiamientos',
        corto: 'Cuotas',
      },
      {
        label: 'Comisiones',
        path: '/comisiones',
        icon: HandCoins,
        section: 'comisiones',
      },
      {
        label: 'Lo que recibo',
        path: '/pagos',
        icon: Landmark,
        section: 'pagos',
      },
      {
        label: 'Métricas',
        path: '/metricas',
        icon: BarChart3,
        section: 'metricas',
      },
      {
        label: 'Personal',
        path: '/personal',
        icon: UserCog,
        section: 'personal',
      },
      // Helios Lab: solo si la clínica está habilitada (`merchantNavGroupsFor`).
      {
        label: 'Laboratorio',
        path: '/laboratorio',
        icon: FlaskConical,
        section: 'laboratorio',
      },
      // Cuenta no está en la barra: quién eres y cómo salir viven en el
      // bloque del pie del sidebar. La ruta sigue existiendo.
    ],
  },
]

/** Cada pantalla de la clínica lleva la sección que decide quién la ve. */
type MerchantNavItem = NavItem & { section: MerchantSection }
type MerchantNavGroup = { title?: string; items: MerchantNavItem[] }

/**
 * El sidebar de la clínica solo enseña lo que ese rol puede usar.
 *
 * No es cosmético. Una secretaria que entrara a Pagos no vería un error:
 * vería **cero**, porque la RLS le devuelve una lista vacía. Es el fallo más
 * peligroso que hay — el que parece una respuesta legítima (el mismo que
 * documenta la migración 20260822123000).
 */
export function merchantNavGroupsFor(acceso: Acceso, labHabilitado = false): NavGroup[] {
  return merchantNavGroups
    .map((group) => ({
      ...group,
      // Laboratorio solo sale si Helios lo habilitó para la clínica.
      items: group.items.filter(
        (i) => canSee(acceso, i.section) && (i.section !== 'laboratorio' || labHabilitado),
      ),
    }))
    .filter((group) => group.items.length > 0)
}

/**
 * Qué pantallas lleva cada bloque del menú del super admin, en orden.
 *
 * Solo ids: el rótulo, la ruta y el icono salen del catálogo
 * (`features/admin/catalogo`), así que cada nombre se escribe en un solo
 * sitio. Un id que no existe no compila.
 *
 * Arriba y sueltas, las dos puertas de todos: Inicio (lo que hay que hacer
 * hoy) y Métricas (cómo va el negocio; todas las cifras en una pantalla).
 * Debajo, el trabajo de cada día en dos bloques: «Cobranza y riesgo» (a quién
 * cobrar, qué pagó, qué avisos mandar y qué alerta mirar) y «Caja y
 * contabilidad». Después, «Seguimiento»: el contacto con los médicos y su
 * personal, y el inbox de WhatsApp. Al final, Directorio y Ajustes. Gerencia y Riesgo ya no son
 * bloques: su análisis vive en Métricas y su trabajo diario en «Cobranza y
 * riesgo». Los tonos siguen siendo los de cada pantalla (Alertas, en el de
 * Riesgo); el punto del bloque es el de su `espacio`.
 *
 * No son permisos: **los dos roles ven todas las pantallas**. Lo que separa a
 * los roles es qué botones puede pulsar dentro; el corte de verdad lo ponen
 * las RPC contra `is_platform_admin()`, y cada pantalla apaga con una
 * explicación lo que ese rol no puede hacer.
 *
 * El orden es el mismo para todo el mundo. Cada bloque con título se pliega a
 * mano desde su rótulo, y eso es lo único que cada persona cambia.
 */
const MENU_ADMIN: ReadonlyArray<{
  /** El punto de color del rótulo y la clave con la que se recuerda plegado. */
  espacio: Ambito
  /** Sin título, el bloque es una lista suelta que no se pliega. */
  titulo?: string
  pantallas: ReadonlyArray<IdPantalla>
}> = [
  // Inicio es por donde se entra, y desde ella se salta a lo que toca.
  // Métricas, justo debajo: es la otra pregunta de cada mañana. Y la Agenda:
  // los médicos por afiliar y sus reuniones.
  { espacio: 'inicio', pantallas: ['inicio', 'metricas', 'agenda'] },
  // El dinero que entra, de punta a punta, y a quién se le da crédito.
  // Promesas es una pestaña de Por cobrar, y Abonos sin dueño una de Pagos
  // reportados.
  {
    espacio: 'cobranza',
    titulo: 'Cobranza y riesgo',
    pantallas: ['cartera-vencida', 'pagos-reportados', 'avisos', 'alertas'],
  },
  {
    espacio: 'caja',
    titulo: 'Caja y contabilidad',
    pantallas: ['pagos-a-locales', 'libro-y-cierre'],
  },
  // El contacto con los médicos y su personal: a quién llamar y qué se habló
  // (Seguimiento), el inbox donde se les contesta (WhatsApp) y las compras
  // Amazon de insumos y equipos médicos.
  { espacio: 'seguimiento', titulo: 'Seguimiento', pantallas: ['seguimiento', 'whatsapp', 'compras-amazon'] },
  // Lo que se busca: un directorio. Se entra con un nombre o un teléfono en
  // la cabeza, no con una tarea.
  // Al final del bloque, la página pública de médicos (`/directorio`).
  {
    espacio: 'directorio',
    titulo: 'Directorio',
    pantallas: ['personas', 'centros-medicos', 'locales', 'consumos', 'directorio-de-medicos'],
  },
  { espacio: 'ajustes', titulo: 'Ajustes', pantallas: ['ajustes'] },
]

/**
 * «Helios Lab»: la otra vertical de Helios (docs/09-HELIOS-LAB.md), con su
 * propio marco en `/lab`. Se abre en otra pestaña, y por eso NO es una
 * pantalla del catálogo: el catálogo solo habla de rutas `/admin/...` (menú,
 * paleta y mapa del asistente lo suponen). La paleta y el asistente no la
 * listan; el menú Pro (en el pie, junto a la cuenta) y el de Lite sí.
 */
export const ENLACE_LAB: NavItem = {
  label: 'Helios Lab',
  path: '/lab',
  icon: FlaskConical,
  nuevaPestana: true,
}

/**
 * Lo que va al pie del menú, junto a la cuenta y fuera de los bloques. Hoy
 * nada.
 */
const PIE_ADMIN: ReadonlyArray<IdPantalla> = []

/** Un ítem del menú a partir de su pantalla del catálogo. */
function itemDePantalla(id: IdPantalla): NavItem {
  const p = pantalla(id)
  return { label: p.titulo, path: p.destino.to, icon: p.icono, espacio: p.espacio }
}

/** Navegación del super admin (el equipo de Helios), un bloque por fila de `MENU_ADMIN`. */
export const superAdminNavGroups: NavGroup[] = MENU_ADMIN.map((bloque) => ({
  espacio: bloque.espacio,
  title: bloque.titulo,
  items: bloque.pantallas.map(itemDePantalla),
}))

/**
 * El menú del rol de la agenda: la Agenda y nada más. Las demás pantallas
 * le dirían que no a todo (`is_platform_admin()` lo deja fuera), así que no
 * se le enseñan.
 */
export const agendaNavGroups: NavGroup[] = [{ espacio: 'seguimiento', items: [itemDePantalla('agenda')] }]

/**
 * El menú del capacitador: la Agenda y Clínicas, donde afilia médicos y
 * aprueba solicitudes (20261102130100). Lo demás le diría que no.
 */
export const capacitadorNavGroups: NavGroup[] = [
  {
    espacio: 'seguimiento',
    items: [itemDePantalla('agenda'), itemDePantalla('centros-medicos'), itemDePantalla('locales')],
  },
]

/**
 * El menú de cobranza: Por cobrar y nada más (20261118120100). Lo demás le
 * diría que no.
 */
export const cobranzaNavGroups: NavGroup[] = [{ espacio: 'cobranza', items: [itemDePantalla('cartera-vencida')] }]

/** El pie del menú del super admin. */
export const superAdminNavPie: NavItem[] = [...PIE_ADMIN.map(itemDePantalla), ENLACE_LAB]

/**
 * Quita del sidebar lo que este rol no puede usar.
 *
 * Hoy no esconde nada del super admin —los dos roles entran a todas las
 * pestañas— y se queda por el panel de la clínica y por si vuelve a hacer
 * falta: esconder una pantalla es más barato que descubrirla vacía.
 */
export function visibleGroups(
  groups: NavGroup[],
  isSuperAdmin: boolean,
): NavGroup[] {
  if (isSuperAdmin) return groups

  return groups
    .filter((group) => !group.superAdminOnly)
    .map((group) => ({
      ...group,
      items: group.items.filter((i) => !i.superAdminOnly),
    }))
    .filter((group) => group.items.length > 0)
}

/**
 * Lo que va en la barra de abajo del teléfono, en este orden de preferencia.
 *
 * Caben tres y el botón del menú. Cada rol se queda con lo que más usa: la
 * secretaria registra, mira lo registrado y sus comisiones; el administrador
 * cambia sus comisiones por los pagos de Helios, que es el dinero de la
 * clínica. El resto sigue en el menú, a un toque.
 */
const PREFERENCIA_EN_LA_BARRA: ReadonlyArray<string> = [
  '/registrar',
  '/financiamientos',
  '/pagos',
  '/comisiones',
]

/** Hasta tres: con el menú son cuatro huecos de 94 px, donde cabe «Comisiones» (y «Cuotas»). */
const HUECOS_DE_LA_BARRA = 3

export function merchantBarraInferiorFor(acceso: Acceso): NavItem[] {
  const visibles = merchantNavGroupsFor(acceso).flatMap((g) => g.items)
  return PREFERENCIA_EN_LA_BARRA.map((path) => visibles.find((i) => i.path === path))
    .filter((i): i is NavItem => i !== undefined)
    .slice(0, HUECOS_DE_LA_BARRA)
}
