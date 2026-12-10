import {
  BarChart3,
  Building2,
  FilePlus2,
  FileText,
  HandCoins,
  Landmark,
  Stethoscope,
  UserCog,
} from 'lucide-react'

import type { NavGroup, NavItem } from '@/config/navigation'

import { canSeeCenter } from './permissions'
import type { CenterAcceso, CenterSection } from './permissions'

type CenterNavItem = NavItem & { section: CenterSection }
type CenterNavGroup = { title?: string; items: CenterNavItem[] }

/**
 * Navegación del panel del centro médico (`/centro/*`).
 *
 * Mantiene el mismo lenguaje de recepción que el panel del especialista:
 * registrar primero, luego especialistas, órdenes registradas, comisiones,
 * ingresos consolidados, métricas y personal.
 */
export const centerNavGroups: CenterNavGroup[] = [
  {
    items: [
      {
        label: 'Nuevo pago en cuotas',
        path: '/centro/registrar',
        icon: FilePlus2,
        section: 'registrar',
        destacado: true,
        corto: 'Nuevo',
      },
      {
        label: 'Especialistas',
        path: '/centro/medicos',
        icon: Stethoscope,
        section: 'medicos',
        corto: 'Médicos',
      },
      {
        label: 'Pagos en cuotas',
        path: '/centro/financiamientos',
        icon: FileText,
        section: 'financiamientos',
        corto: 'Cuotas',
      },
      {
        label: 'Comisiones',
        path: '/centro/comisiones',
        icon: HandCoins,
        section: 'comisiones',
      },
      {
        label: 'Lo que recibo',
        path: '/centro/pagos',
        icon: Landmark,
        section: 'pagos',
      },
      {
        label: 'Métricas',
        path: '/centro/metricas',
        icon: BarChart3,
        section: 'metricas',
      },
      {
        label: 'Personal',
        path: '/centro/personal',
        icon: UserCog,
        section: 'personal',
      },
    ],
  },
]

/** Enlace discreto al pie del menú para abrir la ficha y cambiar de panel si aplica. */
export const centerNavPie: NavItem[] = [
  {
    label: 'Cuenta del centro',
    path: '/centro/cuenta',
    icon: Building2,
  },
]

export function centerNavGroupsFor(acceso: CenterAcceso): NavGroup[] {
  return centerNavGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => canSeeCenter(acceso, item.section)),
    }))
    .filter((group) => group.items.length > 0)
}

const PREFERENCIA_EN_LA_BARRA: ReadonlyArray<string> = [
  '/centro/registrar',
  '/centro/medicos',
  '/centro/financiamientos',
  '/centro/comisiones',
]

const HUECOS_DE_LA_BARRA = 3

export function centerBarraInferiorFor(acceso: CenterAcceso): NavItem[] {
  const visibles = centerNavGroupsFor(acceso).flatMap((g) => g.items)
  return PREFERENCIA_EN_LA_BARRA.map((path) => visibles.find((i) => i.path === path))
    .filter((i): i is NavItem => i !== undefined)
    .slice(0, HUECOS_DE_LA_BARRA)
}
