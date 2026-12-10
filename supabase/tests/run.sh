#!/usr/bin/env bash
# ============================================================================
# Helios — Corre todas las pruebas de humo del esquema contra el remoto
#
#   bash supabase/tests/run.sh                 # todas las suites
#   bash supabase/tests/run.sh ledger_smoke    # solo las que se nombren
#   HELIOS_PROJECT_REF=<ref> bash supabase/tests/run.sh   # otro proyecto
#   POR_LANZAR=1 bash supabase/tests/run.sh    # con supabase/por-lanzar/ aplicado
#
# `POR_LANZAR=1` (la inicial del 50%, docs/07): pega los ficheros de
# `supabase/por-lanzar/`, en orden, justo después del `begin;` de cada suite.
# Así se prueba lo que aún no se ha lanzado sin aplicarlo: el `rollback` final
# se lo lleva con todo lo demás. Ojo: `_ayudas.sql` fija `down_payment_pct` en
# 0 (las suites de siempre prueban las órdenes sin inicial); la inicial la
# prueba `inicial_smoke`, que solo corre con `POR_LANZAR=1`.
#
# Sin Docker: cada suite va por `supabase db query --linked --project-ref`,
# que usa la Management API (no hace falta la contraseña de la base). Por
# defecto contra el proyecto Helios (ahyfbnfsbyzdoyjzjvfb).
#
# Cada suite abre una transacción, ejerce el sistema y hace ROLLBACK, así que
# no deja nada escrito. Antes del rollback fuerza `set constraints all
# immediate` para que los constraint triggers DIFERIDOS del ledger (el cuadre
# de partida doble) sí lleguen a dispararse. Este script se NIEGA a correr una
# suite que no empiece con `begin;` y termine con `rollback;`.
#
# Las suites que necesitan crear deuda llevan la línea `-- @ayudas` justo
# después de su `begin;`: aquí se sustituye por `_ayudas.sql`
# (`pg_temp.prueba_cobro`, `pg_temp.prueba_saldo`), que vive en la misma
# transacción y se va con el rollback. Ver tests/README.md.
#
# ⚠️ La Management API devuelve solo el ÚLTIMO resultado y no devuelve los
# NOTICE: no hay recuento de asserts. Una suite está en verde si no hay ningún
# `ERROR:` en la salida (cada assert fallido es un RAISE EXCEPTION).
# ============================================================================
set -uo pipefail

REF="${HELIOS_PROJECT_REF:-ahyfbnfsbyzdoyjzjvfb}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAIZ="$(cd "$DIR/../.." && pwd)"

# Las suites de la clase A que corren en Helios. Las que esperan a una fase
# posterior están en tests/README.md («Pendientes»).
SUITES=(
  ledger_smoke
  mora_smoke
  payment_smoke
  admin_smoke
  admin_merchants_smoke
  merchant_payout_smoke
  statement_smoke
  edit_merchants_smoke
  consultorio_smoke
  level_promotion_smoke
  due_dates_smoke
  saldo_smoke
  fx_rate_smoke
  helios_cimientos_smoke
  patient_charge_smoke
  patient_confirmation_smoke
  eligibility_smoke
  staff_commission_smoke
  proximos_pagos_smoke
  plazo_de_cuotas_smoke
  metricas_cimientos
  metricas_general
  metricas_semana
  metricas_semana_resumen
  metricas_juan_pablo
  metricas_momentos
  metricas_locales
  metricas_cobranza
  email_dispatch_smoke
  whatsapp_dispatch_smoke
  whatsapp_webhook_smoke
  numero_del_bot_o_paciente_smoke
  bot_smoke
  paciente_bot_smoke
  reminders_smoke
  register_payment_smoke
  risk_alerts_smoke
  recorrido_completo_smoke
  moneda_smoke
  sin_mora_smoke
  afiliacion_smoke
  bienvenida_personal_smoke
  aviso_transferencia_smoke
  bienvenida_medico_whatsapp_smoke
  pago_masivo_smoke
  registro_pago_masivo_smoke
  pago_anticipado_y_saldo_smoke
  bank_sms_smoke
  lector_comprobantes_smoke
  margen_de_pago_smoke
  pago_duplicado_smoke
  datos_de_contrato_smoke
  demo_smoke
  mensajes_paciente_smoke
  id_photo_smoke
  kyc_didit_smoke
  avisos_con_vencidas_smoke
  seguimiento_smoke
  agenda_smoke
  agenda_fases_smoke
  agenda_encargados_smoke
  agenda_qr_smoke
  capacitador_smoke
  rol_del_equipo_smoke
  directorio_smoke
  directorio_interesados_smoke
  directorio_ab_smoke
  directorio_especialidades_smoke
  whatsapp_inbox_quien_smoke
  rx_smoke
  rx_precios_smoke
  rx_catalogo_smoke
  inicial_smoke
  compras_amazon_smoke
  lab_smoke
  direccion_paciente_smoke
  # Requiere POR_LANZAR=1 hasta aplicar las migraciones de centros médicos.
  centros_medicos_smoke
)
if [ "$#" -gt 0 ]; then SUITES=("$@"); fi

run_suite() {
  local archivo="$1" tmp salida intento
  tmp="$(mktemp "${TMPDIR:-/tmp}/helios-suite-XXXXXX.sql")"
  # `-- @ayudas` → contenido de _ayudas.sql; con POR_LANZAR=1, tras el
  # primer `begin;`, los ficheros de supabase/por-lanzar/ (en orden).
  local lanzar=""
  if [ "${POR_LANZAR:-0}" = "1" ]; then
    lanzar="$(ls "$RAIZ"/supabase/por-lanzar/*.sql 2>/dev/null | sort | tr '\n' '|')"
  fi
  awk -v ayudas="$DIR/_ayudas.sql" -v lanzar="$lanzar" '
    BEGIN { hecho = 0 }
    /^begin;[[:space:]]*$/ && !hecho {
      print; hecho = 1
      n = split(lanzar, fs, "|")
      for (k = 1; k <= n; k++) if (fs[k] != "") { while ((getline l < fs[k]) > 0) print l; close(fs[k]) }
      next
    }
    /^-- @ayudas[[:space:]]*$/ { while ((getline l < ayudas) > 0) print l; close(ayudas); next }
    { print }
  ' "$archivo" > "$tmp"

  # Un fallo de CONEXIÓN del CLI (su rol temporal de login a veces no entra)
  # no es un fallo de la suite: se reintenta. Un error del SQL no.
  for intento in 1 2 3; do
    # `--yes`: desde la CLI 3.x, sin él no corre nada en un proyecto de
    # producción (contesta HostedMutationConsentRequiredError). La suite va en
    # begin/rollback, así que no escribe.
    salida="$(cd "$RAIZ" && supabase db query --linked --project-ref "$REF" --yes -f "$tmp" 2>&1)"
    if echo "$salida" | grep -q 'failed to connect' && ! echo "$salida" | grep -q 'Failed to run sql query'; then
      sleep $((intento * 3)); continue
    fi
    break
  done
  rm -f "$tmp"
  echo "$salida"
}

failed=0
for suite in "${SUITES[@]}"; do
  archivo="$DIR/$suite.sql"
  if [ ! -f "$archivo" ]; then
    printf '✗ %-28s no existe\n' "$suite"; failed=1; continue
  fi
  # Nunca dejar datos de prueba: la suite tiene que ir en begin/rollback.
  if ! grep -qx 'begin;' "$archivo" || ! grep -qx 'rollback;' "$archivo"; then
    printf '✗ %-28s no va en begin/rollback: no se corre\n' "$suite"; failed=1; continue
  fi

  output="$(run_suite "$archivo")"
  # Un error de la CLI (sin sesión, sin permiso, una opción que no conoce)
  # también es rojo: antes salía verde sin haber corrido nada.
  if echo "$output" | grep -q 'ERROR:\|failed to connect\|"_tag":"Error"\|unknown flag'; then
    failed=1
    printf '✗ %s\n' "$suite"
    echo "$output" | grep 'ERROR:\|failed to connect\|"_tag":"Error"\|unknown flag' | sed 's/^/    /'
  else
    printf '✓ %s\n' "$suite"
  fi
done

echo
if [ "$failed" = "0" ]; then
  echo "TODO VERDE — ${#SUITES[@]} suites contra $REF (sin recuento de asserts: los NOTICE no vuelven por la Management API)"
else
  echo "HAY FALLOS"
fi
exit $failed
