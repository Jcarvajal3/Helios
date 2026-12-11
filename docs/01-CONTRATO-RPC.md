# Helios — Contrato de las RPC nuevas

> Fuente de verdad entre la base (fase 1) y el panel (fases 2 y 3), para que
> se construyan en paralelo. Si una firma cambia, **se cambia aquí primero**.
>
> Las RPC heredadas de Ronda (`merchant_*`, `admin_*`) conservan su nombre y
> su forma. Solo cambia el prefijo `ronda_` → `helios_`. Este documento cubre
> lo **nuevo** y lo que **cambia de forma**.

## Convenciones (las de Ronda)

- Todas son `security definer`, `set search_path = public, ledger, audit, pg_temp`,
  y tienen `grant execute … to authenticated`. La autorización va dentro de la
  función.
- Los errores se lanzan con **texto en español para mostrar tal cual** y un
  `errcode`. El panel los enseña con `describeError`.

  | errcode | Significado |
  |---|---|
  | `28000` | No autenticado |
  | `42501` | Sin permiso: no es personal de esa clínica, no es admin, o le falta MFA |
  | `22023` | Dato inválido o regla de negocio |
  | `P0002` | No encontrado |
  | `55000` | Estado que no lo permite (mantenimiento, clínica pausada) |

- Dinero en USD como `numeric` y fechas como `date` (`YYYY-MM-DD`, día de
  Caracas). Los timestamps son `timestamptz`.
- Las respuestas `jsonb` usan **claves en snake_case en inglés** cuando son
  columnas del dominio (`amount_usd`, `due_date`), igual que en Ronda.
- **Nunca** se devuelve a la clínica un total que sume el fee: se devuelve el
  desglose y las cuotas.

---

## 1. Panel de la clínica

### 1.1 `helios_patient_eligibility(p_merchant_id uuid, p_document text) → jsonb`

Paso 1 de "Nuevo financiamiento". Puede llamarla el personal activo de la
clínica (`gerente` o `cajero`).

- `p_document`: `"V12345678"` o `"E12345678"`. Si viene `"12345678"` se toma
  como V. Se normaliza con `normalize_document`.
- Límite: `eligibility_lookups_per_staff_day` (60) por usuario y día operativo.
  Pasado el límite lanza `22023` "Llegaste al límite de consultas de hoy.
  Inténtalo mañana." (implementado en 20261003000400).
- Cada llamada que responde queda en `eligibility_lookups` (`result` =
  `nuevo` | `disponible` | `no_disponible`, `document_key` normalizada). La
  rechazada por el límite **no** queda anotada (el error deshace la
  transacción): la alerta `consultas_de_cedula_excesivas` se dispara cuando
  alguien **llega** al límite (`count >= helios_eligibility_lookups_per_staff_day()`).
- Otros errores: `22023` "Cédula inválida" (lo que no sea V/E + 6-9 dígitos);
  `42501` "No tienes permiso para consultar en esta clínica".
- `disponible` exige además que el disponible sea ≥ `min_charge_usd`; si no, es
  `no_disponible` (cupo agotado, sin decirlo). **(2026-10-05)** El disponible
  descuenta también las **órdenes pendientes vigentes** del paciente
  (`helios_credit_reserved_usd`, §5.1 del plan). `no_disponible` trae siempre
  exactamente esas tres claves y el mismo texto, sea cual sea el motivo. Sin
  WhatsApp configurado: "Esta persona no puede pagar en cuotas con Helios. Si
  tiene dudas, puede escribir a Helios." (hasta el 2026-10-05, "No podemos
  financiar a esta persona…") y `whatsapp_helios` null. El error de cupo de
  `create_patient_charge` es exactamente "El monto supera lo disponible ($X)."

```jsonc
// Paciente nuevo
{ "estado": "nuevo", "min_charge_usd": 10, "limite_usd": 150 }

// Paciente conocido, puede financiar
{ "estado": "disponible",
  "disponible_usd": 212.40,
  "min_charge_usd": 10,
  "nombre": "José Pérez",             // (2026-10-21) completos: la secretaria
  "telefono": "0414-1234567",         // se los lee al paciente para confirmar
  "email": "jose@gmail.com",          // que es él. Null si no los tiene.
  // Obsoletas: siguen mientras el panel y el bot desplegados las lean.
  "nombre_enmascarado": "J*** P***",
  "telefono_enmascarado": "0414-***-**67",
  "email_enmascarado": "j***@gmail.com" }

// No puede financiar. NUNCA dice por qué (mora, lista negra, bloqueo, cupo…)
{ "estado": "no_disponible",
  "mensaje": "No podemos financiar a esta persona. Puede escribir a Helios al 0414-…",
  "whatsapp_helios": "+58414…"   // null si aún no está configurado
}
```

Si la plataforma está en **mantenimiento** o la clínica **no está activa**,
lanza `55000` con el texto de `helios_spend_block` ("La clínica está pausada"
/ "La clínica ya no opera con Helios" si está terminada).

### 1.2 `preview_patient_charge(p_merchant_id uuid, p_document text, p_amount numeric, p_currency text default 'USD') → jsonb` (desde el 2026-10-07, ver §7)

Vista previa sin efectos. Valida el monto (≥ `min_charge_usd`, ≤ 2 decimales)
y, si el paciente existe, que quepa en su disponible.

- Anti-enumeración: si viene `p_document`, quien llama tiene que haber
  consultado esa cédula en esa clínica (`helios_patient_eligibility`) en las
  últimas 24 h; si no, `22023` "Primero consulta la cédula del paciente".
  `p_document` null = paciente nuevo.
- Un conocido que no puede financiar devuelve `disponible_usd` 0 y `cabe`
  false (nunca el motivo). Un nuevo trae además `limite_usd`.

```jsonc
{
  "base_usd": 100.00,               // lo que vale la consulta (lo que cobra la clínica)
  "consumer_fee_pct": 20,
  "consumer_fee_usd": 20.00,
  "consumer_fee_vat_usd": 3.20,
  "business_date": "2026-10-01",
  "installments": [
    { "sequence": 1, "due_date": "2026-10-08", "amount_usd": 61.60, "financed_usd": 50.00 },
    { "sequence": 2, "due_date": "2026-10-15", "amount_usd": 61.60, "financed_usd": 50.00 }
  ],
  "late_fee_usd": 2, "late_fee_grace_days": 3,
  "cabe": true,                     // false si no cabe en el disponible del paciente conocido
  "disponible_usd": 212.40          // null si es nuevo (usa limite_usd)
}
```

**(2026-11-06)** Cada `installments[].due_date` = `business_date` + el intervalo
vigente ese día × secuencia: +14 y +28 en una orden desde el 2026-11-06. El
ejemplo, del 2026-10-01, es de antes del corte.

Regla de presentación: la clínica muestra `base_usd` y las dos cuotas. La
comisión de servicio va solo como línea del desglose ("Comisión de servicio
12% + IVA", leyendo `consumer_fee_pct`).

### 1.3 `create_patient_charge(...) → jsonb`

```sql
create_patient_charge(
  p_merchant_id      uuid,
  p_branch_id        uuid,        -- null = sede por defecto (gerente); cajero: la suya
  p_patient          jsonb,       -- ver abajo
  p_amount_usd       numeric,     -- monto de la consulta, sin fee
  p_concept          text,        -- opcional, ≤ 80 caracteres, p. ej. "Consulta"
  p_beneficiary_name text,        -- opcional: quién se atendió, si no es el titular
  p_idempotency_key  text         -- uuid generado al abrir el formulario, estable
)
```

`p_patient`. Si el paciente ya existe (por cédula) **solo se usa `document`**:
el resto se compara, y si difiere se crea una `profile_change_requests`, sin
sobrescribir nada.

```jsonc
{
  "document": "V12345678",
  "first_name": "José", "last_name": "Pérez",
  "birth_date": "1990-04-12",          // ≥ 18 años → si no: 22023 "El titular debe ser mayor de edad…"
  "sex": "M",                          // "F" | "M"
  "phone": "04141234567",              // móvil VE: 0412/0414/0416/0422/0424/0426 → se guarda E.164
  "email": "jose@gmail.com",
  "state": "Miranda", "city": "Caracas", "address": "Los Palos Grandes, …",
  "occupation": null                   // opcional
}
```

Implementado en 20261003000400 (+ 000500). Precisiones:

- Sede: el `gerente` registra en cualquier sede activa de su clínica (null =
  la principal); el `cajero`, solo en la suya (null = la suya; otra → `42501`
  "No tienes permiso para registrar en esa sede"). Una sede de otra clínica o
  inactiva → `22023`.
- Igual que la vista previa, exige haber consultado la cédula en las últimas
  24 h ("Primero consulta la cédula del paciente").
- **Sin contacto de referencia** desde 20261013000100 (Javier, 2026-10-13):
  `reference_name`, `reference_phone` y `reference_relationship` son
  opcionales y ni el panel ni el bot los piden. Si llegan, `reference_phone`
  acepta móvil **o fijo** venezolano (02XX…), se guarda en E.164 y no puede
  ser el teléfono del paciente. `sex` admite minúsculas.
- `p_concept` vacío → se guarda "Consulta" (es también el nombre de la única
  línea de `charge_items`).
- La misma clave usada en otra clínica → `22023`.
- Al crear: comprobante (correo) + `bienvenida` (WhatsApp manual) encolados,
  comisión devengada, bitácora `charge.created`.

Respuesta: `helios_charge_for_staff(id)` (también se puede llamar sola: el
gerente ve los de su clínica, la secretaria los suyos, el equipo todos; si no,
`P0002`). Además de lo de abajo trae `confirmed_at`, `merchant_id`,
`merchant_name`, `branch_id`, `branch_name`, `breakdown.consumer_fee_pct` y
`receipt.{sent_at, last_event, email_enmascarado}`. `receipt.status` añade
`fallido` (el despacho se rindió o se canceló); `rebotado` cubre también «el
paciente no tiene correo» o «su correo ya había rebotado». `registered_by` es
"Nombre (Secretaria)" o "Nombre (Administrador)". `staff_commission_usd` es
null si no hubo comisión.

```jsonc
{
  "id": "uuid", "order_number": 1042, "status": "confirmed",
  "created_at": "…", "business_date": "2026-10-01",
  "merchant_sale_usd": 100.00,         // base: lo que se le paga a la clínica
  "concept": "Consulta", "beneficiary_name": null,
  "patient": { "nombre": "José Pérez", "documento_enmascarado": "V-****5678", "email_enmascarado": "j***@gmail.com" },
  "installments": [ { "sequence": 1, "due_date": "…", "amount_usd": 61.60 }, { "sequence": 2, … } ],
  "breakdown": { "base_usd": 100, "consumer_fee_usd": 20, "consumer_fee_vat_usd": 3.20 },
  "receipt": { "status": "pendiente" }, // pendiente | enviado | entregado | rebotado | sin_configurar
  "registered_by": "Ana (Secretaria)",
  "staff_commission_usd": 0.50
}
```

Errores típicos (`22023` salvo que se indique):

| Mensaje | Cuándo |
|---|---|
| "No podemos financiar a esta persona…" | Paciente con mora, bloqueo, lista negra o expulsado. Mismo texto neutro que la elegibilidad |
| "El monto supera lo disponible para financiar ($X)" | No cabe en el cupo |
| "El monto mínimo es $10" | Por debajo de `min_charge_usd` |
| "El titular debe ser mayor de edad. Si el paciente es menor, registra a su representante" | Menor de 18 |
| "Teléfono móvil inválido" / "Correo inválido" | Datos del paciente |
| `42501` "No tienes permiso para registrar en esta clínica" | Sin permiso |
| `55000` texto de mantenimiento / "La clínica está pausada" | Plataforma o clínica sin poder operar |

Idempotente: la misma `p_idempotency_key` devuelve el mismo financiamiento.

#### 1.3.1 Con la confirmación del paciente (2026-10-05)

Implementado en 20261005000200 (los estados `declined` y `expired`) y
20261005000300. Precisiones de la implementación:

- La reserva de cupo vive en `helios_credit_used_usd`, que ahora suma
  `helios_credit_reserved_usd` (la consulta de las órdenes `pending` con
  `expires_at > now()`). Así la elegibilidad, la vista previa, el alta,
  `available_usd` y `helios_assign_debt` la respetan sin cambios.
- La respuesta añade también `channel` (`panel` | `whatsapp`),
  `decline_reason` (`paciente` | `no_disponible` | null) y `decline_message`
  (el texto para mostrar: «El paciente rechazó el financiamiento» o el texto
  neutro de «no disponible»).
- `charges.channel` sale de la variable de sesión `helios.canal` (la pone el
  bot); por defecto `panel`.
- Lo que creaba la deuda vive ahora en `helios_finalize_charge` (interna) y lo
  usan los dos caminos: el interruptor en 0 y el «Sí».

Con `patient_confirmation_required = 1` (el parámetro arranca en 0 y entonces
todo sigue como arriba). La firma **no cambia**. Lo que cambia:

- Crea la orden en **`status = 'pending'`** con `expires_at` (+120 min) y
  encola la plantilla `confirmar_financiamiento` (canal `whatsapp`). **No**
  crea deuda, comisión, comprobante ni bienvenida: eso pasa con el "Sí" del
  paciente (`helios_patient_decision`, §5).
- El paciente nuevo **sí** se crea aquí. Al conocido se le escribe a su
  teléfono **registrado**.
- La respuesta (`helios_charge_for_staff`) trae `status` = `pending` y añade:

  ```jsonc
  "expires_at": "2026-10-05T16:40:00-04:00",
  "confirmation": {
    "status": "enviada",            // por_enviar | enviada | entregada | leida | fallida | aceptada | rechazada | vencida
    "telefono_enmascarado": "0414-***-**67",
    "sent_at": "…", "answered_at": null,
    "resends_today": 0
  }
  ```
  `installments` ya viene con las fechas y montos que vio el paciente;
  `receipt.status` es `sin_enviar` hasta que acepte.
- Errores nuevos (`22023`):

  | Mensaje | Cuándo |
  |---|---|
  | "Este paciente tiene otra solicitud esperando su respuesta. Inténtalo cuando la responda o venza" | Ya tiene una orden `pending` vigente (en cualquier clínica; no se dice cuál) |
  | "No podemos escribirle a este paciente por WhatsApp. Escribe a Helios" | La API de WhatsApp no está configurada (con el interruptor en 1) |

- **Estados de `charges.status`:** `pending` (esperando al paciente),
  `confirmed`, `declined` (dijo No, o la revalidación al aceptar falló),
  `expired` (venció sin respuesta), `voided`, `reverted`. Se añaden al enum
  `declined` y `expired`.
- `helios_charge_for_staff(id)` se puede llamar sola para refrescar la
  pantalla "Esperando al paciente" (el panel la consulta cada pocos segundos
  mientras esté `pending`).

#### 1.3.2 `staff_resend_confirmation(p_charge_id uuid) → jsonb` (2026-10-05)

Reenvía al paciente la plantilla de confirmación. Mismos permisos que
`staff_resend_receipt` (el gerente, cualquiera de su clínica; la secretaria,
las que registró; si no, `P0002`).

- Orden **`pending`**: solo reenvía el mensaje, **sin** alargar el plazo.
- Orden **`expired`**: revalida elegibilidad y cupo (con el mismo texto neutro
  si ya no se puede), recalcula `business_date` y las fechas de las cuotas,
  pone `expires_at` = ahora + 120 min y vuelve a `pending`.
- Otro estado → `22023` "Este financiamiento ya no se puede reenviar".
- Límite `confirmation_resends_per_day` (3) por orden y día: `22023` "Ya
  reenviaste esta solicitud 3 veces hoy".
- Devuelve `helios_charge_for_staff(id)`. Bitácora `charge.confirmation_resent`.

### 1.4 `staff_resend_receipt(p_charge_id uuid) → jsonb`

Solo personal de esa clínica, 3 veces al día por financiamiento. Encola otro
`comprobante_financiamiento` al correo **registrado** del paciente.

```jsonc
{ "ok": true, "email_enmascarado": "j***@gmail.com", "status": "pendiente" }
```

El gerente reenvía cualquiera de su clínica; la secretaria, los que registró
(si no, `P0002`). Pasado el límite: `22023` "Ya reenviaste este comprobante 3
veces hoy. Inténtalo mañana" (cuentan los reenvíos del día, no el original).
Queda en la bitácora (`charge.receipt_resent`).

### 1.5 Cambian de forma (heredadas)

Implementado en 20261003000500 y 000600.

- `merchant_transactions(p_from date, p_to date, p_limit int default 500)`:
  cada fila añade `concept`, `beneficiary_name`, `receipt_status`,
  `staff_commission_usd` y `registered_by_name`. `merchant_sale_usd` sigue
  siendo la base sin fee. Desaparece `payer_count` (era de grupos).
  **(2026-10-05)** Añade `status` y `expires_at`: el historial muestra también
  las órdenes pendientes, rechazadas y vencidas. Los totales del día, las
  métricas, las comisiones y la exportación cuentan **solo** las confirmadas.
  **(2026-11-06)** `cuota_N_due` es la fecha del paciente y `cuota_N_run`, el
  día en que se le paga a la clínica. En una orden nueva, el pago va antes que
  el vencimiento: `cuota_1_run` el día 8 y `cuota_1_due` el 14; `cuota_2_run` el
  15 y `cuota_2_due` el 28.
- `merchant_charge_detail(p_charge_id uuid)`: añade `concept`,
  `beneficiary_name`, `receipt` (`{status, sent_at, last_event, email_enmascarado}`),
  `staff_commission_usd`, `commission_staff_name` e `installments`
  (`[{sequence, due_date, run_date, paid_to_merchant_on}]`; **(2026-11-06)**
  `due_date` es la fecha del paciente y `run_date` =
  `helios_settlement_run_for(settlement_due_date)`, los días 8 y 15 de la
  consulta (antes, `due_date` + 1): **no** incluye el
  estado de pago ni el monto de las cuotas del paciente). `payouts` añade
  `kind` = `staff_commission` (su monto lo ve también la secretaria).
  **(2026-11-06)** En `payouts`, `due_date` es la fecha de la clínica
  (`settlement_due_date`, días 7 y 14) y `run_date`, el día siguiente.
- `merchant_settlement_outlook()` añade `next_run_consultas_usd`,
  `next_run_comisiones_usd`, `consultas_usd` y `comisiones_usd` (lo devengado
  y sin transferir, partido), `last_payout_on`, `last_payout_usd`.
- Las transferencias recibidas se siguen leyendo de las tablas (RLS del
  gerente): `merchant_payouts` gana las columnas `consultas_usd` y
  `comisiones_usd`; cada `merchant_payout_items` → `settlements.reason` ∈
  {`advance`, `scheduled_installment`, `staff_commission`}.
- `merchant_sales_by_staff(p_from, p_to)`: se mantiene y añade
  `commission_usd`.
- `merchant_sales_export` / `merchant_sales_export_items`: las columnas
  `*_eur` pasan a `*_usd` (`base_usd`, `vat_usd`, `sale_usd`,
  `consumer_fee_usd`, `consumer_fee_vat_usd`, `charged_to_customer_usd`,
  `merchant_fee_usd`, `merchant_fee_vat_usd`, `net_to_merchant_usd`,
  `settled_usd`, `paid_usd`; `unit_price_usd`, `line_total_usd`), y el export
  añade al final `concept`, `beneficiary_name`, `staff_commission_usd`.
  `settled_usd`/`paid_usd` no cuentan la comisión. `cuota_N_due` y
  `cuota_N_run`, como en `merchant_transactions` (2026-11-06).

### 1.6 Comisiones (nuevas)

`merchant_commissions(p_from date, p_to date) → table`

| columna | tipo | nota |
|---|---|---|
| staff_user_id | uuid | |
| staff_name | text | |
| charge_count | int | financiamientos confirmados en el rango |
| amount_usd | numeric | devengado |
| paid_usd | numeric | ya incluido en una transferencia a la clínica |
| pending_usd | numeric | por pagar (se paga el día siguiente a su devengo; hasta el 2026-10-05, el lunes siguiente) |

El `gerente` ve todas; el `cajero`, solo su fila.

`merchant_commission_items(p_from date, p_to date, p_staff_user_id uuid default null) → table`:
`charge_id, order_number, created_at, amount_usd, status ('devengada'|'pagada'|'revertida'), payout_id, paid_on, staff_user_id, staff_name, business_date, confirmed_at, pay_date`.

Implementado en 20261003000500. El rango es el día operativo del
financiamiento. `merchant_commissions` no cuenta las revertidas; `paid_usd`
cuenta también lo pagado en transferencias parciales. Una comisión pasa a
`pagada` cuando su liquidación queda pagada entera. `paid_on` solo viene si
está `pagada`. `pay_date` (20261021190000) es el día del pago que la lleva:
la comisión vence con la primera mitad de la consulta (no con la cuota del
paciente, 2026-11-06) y sale sumada a ella (día 8 de la orden); `null` si está
revertida.

---

## 2. Superadmin

Todas exigen `is_platform_admin()`. Las que escriben exigen además
`helios_assert_super_admin()`, salvo donde se indica que un `operador` puede.

### 2.1 Registrar un pago recibido por WhatsApp

`admin_register_payment(...) → jsonb`. Operador o super_admin.

```sql
admin_register_payment(
  p_user            uuid,       -- profiles.id del paciente
  p_installment_ids uuid[],     -- mismas reglas que la cotización de Ronda (lo vencido primero)
  p_method          text,       -- pago_movil | transferencia | zelle | usdt | efectivo
  p_bank            text,       -- null si no aplica
  p_reference       text,
  p_paid_on         date,
  p_amount_ves      numeric,    -- lo que dice el comprobante (null si fue en USD)
  p_receipt_path    text,       -- ruta en el bucket payment-receipts (subida previa desde el panel)
  p_note            text
)
```

```jsonc
{ "report_id": "uuid", "quote_id": "uuid",
  "amount_usd": 63.60, "late_fee_usd": 2.00, "fx_rate": 184.52, "amount_ves": 11735.47,
  "status": "reported",
  "candidatos_extracto": 1 }   // cuántas líneas del extracto casan (referencia + monto + fecha)
```

Queda en la cola de "Pagos reportados" y se aprueba con
`admin_reconcile_payment` (heredada). Si `payment_four_eyes = 1`, quien
registró no puede aprobarlo (`42501`, el mensaje dice «doble control»), salvo
un `super_admin`.

Implementado en 20261004000300. Además de lo de arriba devuelve
`installments_usd`, `installment_count`, `declared_amount_ves` (= `p_amount_ves`)
y `diferencia_ves` (declarado − esperado; null sin monto en Bs). La cotización
en Bs va **a la tasa BCV del día `p_paid_on`**, y el cruce con el extracto mira
±5 días alrededor de `p_paid_on`. `p_bank` y `p_amount_ves` son obligatorios
para `pago_movil` y `transferencia`; la referencia, salvo en `efectivo`.
`p_receipt_path` es la ruta dentro del bucket privado `payment-receipts` (solo el
equipo sube y lee). Cada ítem de `admin_payment_queue` / `admin_payment_report`
añade `registered_by`, `registered_by_name`, `paid_on`, `declared_amount_ves`,
`note`, `receipt_path`, `receipt` (`{bucket, path}` para `createSignedUrl`, o
null), `four_eyes` y `can_approve` (si quien mira puede aprobarlo).

### 2.2 Avisos (cola de WhatsApp manual + correos)

`admin_outbound_queue(p_day date default hoy, p_channel text default 'whatsapp_manual') → table`

| columna | nota |
|---|---|
| id, channel, template_key, template_label | |
| profile_id, patient_name, phone_e164 | |
| charge_id, order_number, due_date | |
| rendered_text | texto final para pegar o abrir con `wa.me` |
| status | `pendiente`, `enviado`, `omitido`, `fallido` |
| created_at, sent_at, sent_by_name | |
| whatsapp_url, recipient, last_error | (además) el `wa.me` con el texto, el destinatario al encolar y el motivo de omitido/cancelado |

Con `p_day` null = hoy, y hoy incluye además lo que siga `pendiente` de días
anteriores. `p_channel` null = todos.

`admin_mark_outbound(p_id uuid, p_status text, p_note text default null) → void`.
Operador o super_admin. `enviado` también escribe en `collection_contacts`
(canal whatsapp, `outcome = mensaje_enviado`). `omitido` exige nota. Solo desde
`pendiente` (marcar lo que ya está así no hace nada); `enviado` solo en
WhatsApp (los correos los manda el sistema).

`admin_outbound_history(p_channel text, p_status text, p_q text, p_limit int, p_offset int) → table`.
Incluye los correos: `email`, `provider_id`, `last_event`, `attempts` (y
`subject`, `last_event_at`, `next_attempt_at`, `last_error`), y `total_count` en
cada fila para paginar. Defaults: todo null, `p_limit` 50, `p_offset` 0.
`p_status` acepta además `rebotado` (last_event bounced/complained) y
`entregado` (delivered/opened/clicked).

`admin_resend_receipt(p_charge_id uuid, p_email text default null) → jsonb`.
Si viene `p_email`, además corrige el correo del paciente (queda en la
bitácora) y limpia `email_invalid_at`. Operador o super_admin. Devuelve
`{ok, message_id, status, email_enmascarado, email_changed, last_error}`
(`status` `omitido` si el paciente no tiene correo o el suyo rebotó).

### 2.3 Contacto de Helios y cuentas de cobro

- `admin_platform_contact() → jsonb`: devuelve `{whatsapp_number, support_email, support_hours, sender_name, sender_email, updated_at, updated_by_name}`.
- `admin_set_platform_contact(p jsonb) → jsonb`. Solo super_admin; queda en la bitácora.
  `whatsapp_number` se guarda en E.164 (un móvil VE se normaliza: `0414…` →
  `+58414…`). Solo cambian las claves presentes en `p`; `null` o `''` borra.
- `admin_payment_destinations() → table` (heredada): añade las columnas
  `method`, `account_number`, `email`, `sort_order` al final. Orden:
  activas primero, por `sort_order`.
- `admin_set_payment_destination(...) → uuid` (implementada en 20261002000600).
  La de Ronda más `p_sort_order` y `p_is_active`, y además `p_id` (sin él se
  crea otra cuenta; con él se edita o se apaga esa), `p_method`,
  `p_account_number` y `p_email`. Crear una ya **no** apaga las demás.

  ```sql
  admin_set_payment_destination(
    p_bank_name text, p_rif text, p_phone text,
    p_holder_name text default null, p_note text default null,
    p_sort_order int default null, p_is_active boolean default true,
    p_id uuid default null,
    p_method text default 'pago_movil',   -- pago_movil | transferencia | zelle
    p_account_number text default null,   -- transferencia: 20 dígitos
    p_email text default null             -- zelle
  ) returns uuid
  ```
  Datos obligatorios por método: Pago Móvil banco + RIF/C.I. + teléfono;
  transferencia banco + RIF/C.I. + cuenta + titular; Zelle correo + titular.
- `helios_config_status() → jsonb`: `{whatsapp: bool, cuentas_de_cobro: int, resend: bool, remitente: bool}`. **(2026-10-05)** Añade `whatsapp_api: bool` (existen en Vault `d360_api_key` y `d360_base_url`) y `whatsapp_sandbox: bool` (la URL es la del sandbox). La usa el aviso de "configuración incompleta" del Inicio. Exige `is_platform_admin()`. `resend` = existe en Vault un secreto llamado `resend_api_key` (no lee su valor); `remitente` = hay `sender_name` y `sender_email`.

### 2.4 Pacientes

- `admin_user_detail(p_user)` (heredada): cambia la pestaña "identidad" por
  **`datos`**:
  - `document`, `birth_date`, `age`, `sex`, `phone_e164`, `email`, `email_invalid_at`;
  - `state`, `city`, `address`, `occupation`;
  - `reference_{name,phone,relationship}`;
  - `registered_by_name`, `registered_merchant_name`, `created_at`.
- `admin_update_patient_contact(p_user uuid, p jsonb, p_reason text) → jsonb`.
  Campos editables: phone, email, state, city, address, occupation y
  reference_*. El motivo es obligatorio y queda en la bitácora. Operador o
  super_admin.
- `admin_profile_change_requests(p_status text default 'pendiente') → table`
  y `admin_resolve_profile_change(p_id uuid, p_approve boolean, p_note text default null)`.

Implementado en 20261003000700 y 000800. Precisiones:

- `admin_user_detail(p_user_id)` conserva el nombre heredado del parámetro.
  `datos` es un objeto; además de lo de arriba trae `document_key`,
  `first_name`, `last_name`, `full_name`, `registered_by`,
  `registered_merchant_id` y `pending_change_requests` (int).
- `admin_update_patient_contact`: solo las claves que vienen; `null`/`''`
  borra los opcionales; `phone` y `email` no se borran; la referencia no puede
  ser el teléfono del paciente; un correo nuevo borra `email_invalid_at`.
  Motivo < 3 caracteres → `22023`; clave no editable → `22023`. Devuelve
  `{ok, changes: {campo: {antes, despues}}, datos}`. Bitácora
  `patient.contact_updated`.
- `admin_profile_change_requests` (null = todas): `id, profile_id,
  patient_name, document_number, merchant_id, merchant_name, requested_by,
  requested_by_name, field_changes ({campo: {antes, propuesto}}), proposed
  ({campo: valor}), current ({campo: valor de hoy}), status, reviewed_by,
  reviewed_by_name, reviewed_at, resolved_at, resolved_by_name, note,
  created_at`. Los campos usan las claves de `p_patient` (`phone`, no
  `phone_e164`).
- `admin_resolve_profile_change`: aprobar aplica lo propuesto con las mismas
  validaciones del registro; una ya revisada → `22023`. Devuelve
  `{ok, id, status, changes}`. Bitácora `patient.change_request_approved` /
  `_rejected`.
- `admin_user_directory(...)` (heredada) añade al final
  `registered_merchant_name` y `email_invalid_at`.

**La foto de la cédula** (2026-11-02, 20261102233000, docs/00 §15.11). Solo el
equipo de Helios (`is_platform_admin()`; si no, `42501`):

- `admin_patient_id_photo(p_user uuid) → jsonb`: `{has_photo, needs_photo}` y,
  si alguna vez mandó una, la de su perfil (o la última): `photo_id,
  received_at, stored, mime, status (pendiente|leyendo|coincide|no_coincide|
  no_es_cedula|no_se_pudo_leer|no_se_pudo_bajar), reason (numero|nombre|
  numero_y_nombre), read_number, read_name, reviewed_at, order_number`. No deja
  bitácora. Paciente que no existe → `P0002`.
- `admin_open_patient_id_photo(p_user uuid) → jsonb`: `{bucket: 'patient-ids',
  path, mime}` de la foto guardada, que el panel firma por diez minutos (el
  bucket solo deja leer al equipo). Deja `patient.id_photo_viewed` en la
  bitácora (`{photo_id, path}`). Sin foto guardada → `P0002`.

### 2.5 Clínicas

**El alta y la solicitud de afiliación (20261009000200).** El alta pide los
datos del médico titular, del consultorio y su Pago Móvil; el médico manda los
mismos desde la portada (`/afiliacion`) y quedan pendientes hasta que un super
admin los aprueba. `p` (jsonb) lleva siempre las mismas claves, validadas por
`helios_datos_de_alta` (errores `22023` legibles para el médico):
`owner_name`, `owner_document` (cédula o pasaporte), `tax_id` (opcional),
`specialty`, `college_number` (opcional), `mpps_number` (opcional),
`clinic_name`, `address`, `phone` (VE, E.164), `email`, `pago_movil_bank`,
`pago_movil_document` (cédula o RIF), `pago_movil_phone` (celular VE).

**Desde 20261009000500** el pago del alta son las claves de
`merchant_payout_accounts`: `account_holder` y `holder_document` (titular,
obligatorios), `bank` + `account_number` (transferencia, 20 dígitos) y/o
`pago_movil_bank` + `pago_movil_phone`; hace falta al menos uno. Ya no existe
`pago_movil_document`. La solicitud de la portada exige la transferencia e
ignora el Pago Móvil. Los documentos pasan por `helios_documento(valor,
letras)`: el panel manda la letra pegada al número (`V12345678`,
`J123456789`, `PAB1234567`) y se guardan como cédula `V12345678` o RIF
`J-123456789`; sin letra válida, `22023`.

**Desde 20261023130000** `p` lleva también la red social, opcional:
`social_network` (`instagram`, `tiktok`, `facebook`, `x`, `linkedin`,
`youtube` u `otra`: `helios_redes_sociales()`) y `social_user` (usuario o
enlace, hasta 150). Van las dos o ninguna (`22023`). Se guardan en
`merchant_applications` y, al crear la clínica, en `merchants`
(`social_network`, `social_user`); `merchants.social_url`, heredada de
Ronda, no se toca.

**Desde 20261028120000** `p` lleva también `doctor_title`: `Dr.`, `Dra.`,
`Lcdo.`, `Lcda.` u `Od.` (`helios_titulos_del_medico()`; «Od.» desde
20261028130000). **Desde 20261028130000 es obligatorio** en el alta (portada,
equipo y aprobación); sin él u otro valor, `22023`. En la ficha
(`admin_set_merchant_owner`) se puede seguir dejando vacío. Se guarda en
`merchant_applications.doctor_title`, `admin_merchant_applications` lo
devuelve y, al crear la clínica, pasa a `merchants.doctor_title` (el de la
ficha, que va delante del nombre en los mensajes al paciente).

- **Al aprobar (20261013000400)**, el panel encadena, si se deja marcado:
  `merchant_staff_add` (administrador, con el correo y el nombre de la
  solicitud y una contraseña generada) → `admin_set_staff_whatsapp` (su
  teléfono, si es celular) → `merchant_staff_send_welcome` →
  `admin_send_staff_whatsapp_welcome(p_merchant_id uuid, p_user_id uuid) →
  {status: 'en_cola' | 'sin_numero' | 'sin_plantilla' | 'ya_enviado', via:
  'texto' | 'plantilla', phone}`. Esta última (super admin) encola el
  WhatsApp de bienvenida: texto libre con la ventana de 24 h abierta, o la
  plantilla de Meta de `notification_templates.bienvenida_medico`
  (`helios_cuenta_activa` desde 20261013000500: {{1}} nombre, {{2}} clínica,
  {{3}} correo; el texto libre lleva el botón «Empezar», `menu:empezar`). Sin plantilla
  conectada y con la ventana cerrada no encola nada. Una vez por persona y
  clínica (`dedupe_key`). Bitácora `merchant.staff_whatsapp_welcome`.
  La llaman al aprobar la solicitud y, desde el 2026-10-15, al **añadir
  personal** en la ficha de la clínica (superadmin) cuando se le registra el
  WhatsApp del bot y se deja marcada la bienvenida.
- `admin_create_clinic(p jsonb) → {merchant_id}`: super admin. Crea la
  clínica (categoría sacada de la especialidad: odontología, cosmetología o
  consultorio), su cuenta de Pago Móvil (titular: el médico si va con cédula,
  la clínica si va con RIF) y las dos líneas de bitácora (`merchant.created`,
  `merchant.payout_account_set`). El RIF ya no es obligatorio; si viene, sigue
  siendo único (`23505`).
- `helios_solicitar_afiliacion(p jsonb) → {ok}`: **anon**. `p.sitio_web`
  relleno (campo trampa) contesta ok sin guardar. Frenos: una pendiente por
  cédula, correo o teléfono (`23505`); 5 al día por IP y 60 por hora en total
  (`54000`). Guarda en `merchant_applications` (RLS sin lecturas directas).
- `admin_merchant_applications(p_status text default 'pending') → jsonb[]`
  (equipo; `null` = todas): las claves de `p` más `id`, `status`,
  `created_at`, `merchant_id`, `reviewed_at`, `reviewed_by_name`,
  `reject_reason`.
- `admin_approve_merchant_application(p_id uuid, p jsonb default null) →
  {merchant_id}`: super admin. `p` = lo que el equipo corrigió (se mezcla con
  la solicitud). Bitácora `merchant_application.approved` (target: la clínica).
- `admin_reject_merchant_application(p_id uuid, p_reason text)`: super admin,
  motivo obligatorio. Bitácora `merchant_application.rejected` (target: la
  solicitud). Una solicitud revisada no se vuelve a revisar (`22023`).
- `admin_set_merchant_owner(p_merchant_id uuid, p jsonb)`: super admin;
  `owner_name`, `owner_document`, `college_number` (null = no tocar, '' =
  borrar; el nombre vacío no se toca). Bitácora `merchant.set_owner`.
- `admin_merchant_detail.profile` añade `owner_name`, `owner_document`,
  `college_number`.

- `admin_create_merchant(...)` (heredada) añade `p_specialty`, `p_mpps_number`,
  `p_phone`, `p_email` y `p_address`. `p_category` usa los valores nuevos
  `clinica | consultorio | odontologia | laboratorio | imagenes | otros`
  (`discoteca`/`conciertos` se rechazan con `22023`). Firma final
  (20261002000500), los nuevos al final y con default:

  ```sql
  admin_create_merchant(p_name text, p_legal_name text default null, p_tax_id text default null,
    p_category merchant_category default null, p_city text default null, p_handle text default null,
    p_logo_url text default null, p_social_url text default null,
    p_specialty text default null, p_mpps_number text default null, p_phone text default null,
    p_email text default null, p_address text default null) returns merchants
  ```
- `admin_set_merchant_profile(...)` (heredada) añade al final los mismos cinco
  (`p_specialty`, `p_mpps_number`, `p_phone`, `p_email`, `p_address`, default
  null). Para ellos `null` = no tocar y `''` = borrar.
- `admin_merchant_detail(p_merchant_id)` (heredada): `profile` añade
  `specialty`, `mpps_number`, `phone`, `email`, `address`, y la respuesta
  añade `payout_account` (lo mismo que `admin_merchant_payout_account`, o null).
- `admin_merchant_payout_account(p_merchant_id) → jsonb` y
  `admin_set_merchant_payout_account(p_merchant_id, p jsonb) → jsonb`
  (`bank`, `account_holder`, `holder_document`, `account_number`, `pago_movil_phone`, `pago_movil_bank`).
  Devuelven `{merchant_id, bank, account_holder, holder_document, account_number,
  pago_movil_phone, pago_movil_bank, updated_at, updated_by_name}` (null si no
  hay). Escribir: solo super_admin, con bitácora (`merchant.payout_account_set`).
  Obligatorios titular y documento, y al menos cuenta (20 dígitos) o Pago
  Móvil (móvil VE; se guarda en E.164). El `gerente` de la clínica puede leer
  su fila directamente en `merchant_payout_accounts` (RLS).
- `admin_merchant_contract_data(p_merchant_id uuid default null) → jsonb`
  (20261014000300, 2026-10-14): los datos de alta para redactar el contrato.
  Solo lectura, `is_platform_admin()` (`42501`); un id que no existe, `P0002`.
  Sin argumento (o `null`), todas las clínicas, ordenadas por nombre; con él,
  solo esa. Devuelve un array de `{merchant_id, name, legal_name, tax_id,
  category, specialty, mpps_number, phone, email, address, city, status,
  is_test, created_at, owner_name, owner_document, college_number, bank,
  account_holder, holder_document, account_number, pago_movil_bank,
  pago_movil_phone, applied_at, approved_at}`. Los de la cuenta de pago van en
  null si no tiene; `applied_at`/`approved_at` son los de la solicitud de la
  portada aprobada de la que nació (null si se dio de alta desde el panel).
  El panel la baja en CSV desde la lista de Clínicas (las que se ven, con el
  filtro) y desde el «⋯» de la ficha (una).
- `merchant_directory` (vista, 20261014000300) añade al final `owner_name`: la
  columna «Médico titular» de la lista de Clínicas.
- **La clínica se llama como su médico** (20261029190000 y 20261029190100,
  Javier, 2026-10-29): `merchants.name` lo arma un trigger
  (`merchants_nombre_es_el_medico`) con el título y el nombre del titular
  («Dra. Ana Lara», sin «Consultorio» delante; interna
  `helios_nombre_del_medico(titulo, nombre)`). Lo que se escriba en `name`
  (el alta, `helios_crear_clinica`, `admin_create_merchant`) pasa a la
  columna nueva `merchants.consultorio`, salvo que empiece por un título
  («Dra. …»: es el médico, no un consultorio). Sin titular, `name` se queda
  como se escribió. `merchant_directory` añade al final `consultorio`,
  `admin_merchant_detail.profile` y `admin_merchant_contract_data` añaden
  `consultorio`, y `admin_set_merchant_profile` añade al final
  `p_consultorio text default null` (null = no tocar, '' = borrar). El panel
  enseña al médico primero (columna «Médico» de Clínicas, cabecera de la
  ficha) y el consultorio como dato secundario; la búsqueda lo encuentra
  también por consultorio.
- `merchant_staff_add` / `merchant_staff_update`: el rol `inventario` se
  rechaza (`22023`).
- **La secretaria que solo registra** (20261029160000): `merchant_users.solo_registra`
  (false por defecto; solo para `cajero`, lo exige un check).
  `merchant_staff_add(..., p_branch_id uuid default null, p_solo_registra boolean default false)`,
  `merchant_staff_update(..., p_branch_id uuid default null, p_solo_registra boolean default null)`
  (null conserva lo que tenía; pasar a administrador lo apaga) y
  `merchant_staff_list` devuelve `solo_registra` en cada fila. El panel lo
  manda marcado al crear una secretaria (se desmarca en el alta o en «Editar»).
  Quien solo registra no consulta el historial: `merchant_transactions`,
  `merchant_transactions_summary`, `merchant_sales_by_staff` y
  `merchant_charge_detail` le responden `42501`
  (`helios_assert_ve_el_historial`) y `merchant_charge_items` le sale vacía.
  Sí registra (`helios_charge_for_staff` de la orden recién registrada) y ve
  sus comisiones. «Mis pagos en cuotas» del bot (`bot_recent_charges`) le
  devuelve el mismo `42501`, que el bot enseña tal cual.
  `helios_solo_registra() → boolean` dice si quien llama lo es.
- `merchant_staff_send_welcome(p_merchant_id uuid, p_user_id uuid, p_password text) →
  {status: 'enviado' | 'sin_configurar' | 'fallido', error}` (20261009000300):
  quien gestiona el personal (equipo o gerente), justo después de
  `merchant_staff_add` (y de `admin_set_staff_whatsapp` si lleva bot, para que
  el correo diga su número). Manda al momento por Resend el correo de
  bienvenida (enlace del panel, correo, contraseña y cómo usar el bot), con
  copia oculta a `platform_contact.staff_welcome_copy`
  (`javier@conhelios.com`). La contraseña tiene que ser la de la cuenta
  (`22023` si no) y no se guarda: no pasa por `outbound_messages`. Bitácora
  `merchant.staff_welcome_sent` sin la contraseña. No lanza si el correo no
  sale.
- `admin_set_settlement_terms(...)` (heredada) añade
  `p_staff_commission_usd numeric default null`. `null` significa que usa el
  parámetro global.
- `admin_merchant_payables()` / `admin_payout_detail()` (heredadas): cada
  línea trae `reason`, y los totales se separan en `consultas_usd` y
  `comisiones_usd`.

Implementado en 20261003000500 y 000800. Precisiones:

- Firma final (va al final, con default; la vieja de 7 argumentos se borró, la
  de 5 con `settlement_policy` sigue delegando):
  `admin_set_settlement_terms(p_merchant_id uuid, p_upfront_pct numeric,
  p_per_installment_pct numeric, p_commission_pct numeric, p_policy text,
  p_effective_from date default null, p_note text default null,
  p_staff_commission_usd numeric default null) → jsonb`. Entre $0 y $100,
  como mucho 2 decimales (`22023`); 0 = sin comisión. Como cada fila de
  condiciones es completa, **llamarla sin `p_staff_commission_usd` deja la
  clínica con la comisión global**: el panel tiene que mandar el valor vigente
  si no quiere cambiarlo. Devuelve también `staff_commission_usd`.
- La comisión de un financiamiento: la pactada vigente el día del
  financiamiento (`merchant_terms.staff_commission_usd`) o, si es null, el
  parámetro global vigente ese día. Se guarda como instantánea en
  `charges.staff_commission_usd`.
- `admin_merchant_detail.terms` añade `staff_commission_usd` (pactada, null =
  global) y `staff_commission_effective_usd` (la de hoy).
  `admin_merchant_terms_history` añade `staff_commission_usd` por fila.
- `admin_merchant_payables()`: cada clínica trae `consultas_usd` /
  `comisiones_usd` (devengado sin transferir) y los
  `next_run_consultas_usd` / `next_run_comisiones_usd` de la previsión.
- `admin_payout_detail`: `consultas_usd`, `comisiones_usd`, y en cada ítem
  `reason`, `staff_user_id`, `staff_name` (las de comisión).
  `admin_merchant_payouts`: cada fila trae `consultas_usd`, `comisiones_usd`.
  `admin_report_merchant_payout` los guarda en la transferencia y los devuelve.
- `admin_reverse_charge` revierte también la comisión (asiento espejo,
  `staff_commissions.status = 'revertida'`, se borra su liquidación
  pendiente) y devuelve `staff_commission_reverted_usd`. Si ya se transfirió
  algo a la clínica (consultas o comisión) se sigue bloqueando.
- `admin_charge_detail` añade `concept`, `beneficiary_name`, `registered_by`,
  `registered_by_name`, `terms_version`, `receipt`, `staff_commission`
  (`{id, amount_usd, staff_user_id, staff_name, status, settlement_id, created_at}`
  o null), `messages` (la cola de ese financiamiento) y `user.document_number`
  / `user.email`. `admin_charges` añade al final `concept`,
  `beneficiary_name`, `registered_by_name`, `staff_commission_usd`,
  `document_number`.
- H9: `terms_versions` gana `id uuid` (único; la clave sigue siendo
  `version`); `charges.terms_version_id` apunta a la vigente al registrar. Se
  sembró la v1 (condiciones en USD) porque la tabla estaba vacía.

### 2.6 Alertas

`admin_risk_alerts(p_limit int default 200, p_kinds text[] default null, p_subject_id uuid default null)`
(heredada; `p_subject_id` filtra las de un paciente, clínica o persona del
personal) añade estos `kind` (`consumo_sobre_cupo` sigue; `cuenta_relacionada` se
va: la cédula ya es única):

- `telefono_repetido`, `correo_repetido`, `correo_rebotado`;
- `rafaga_de_altas`, `rafaga_de_pacientes_nuevos`, `secretaria_concentrada`;
- `impago_primera_cuota_clinica`, `exposicion_clinica`;
- `referencia_repetida`, `cupo_al_limite_al_estrenar`, `consultas_de_cedula_excesivas`;
- `cedula_no_coincide` (2026-11-02, 20261102233000): la foto de la cédula con la
  que confirmó no coincide con sus datos, no parece una cédula o no se pudo
  revisar o bajar. Clave `cedula_no_coincide:<paciente>:<foto>`; `detail`:
  `photo_id, status, reason, read_number, read_name, document, charge_id,
  order_number, merchant_name`.

Cada fila trae:
- `kind`, `severity` (`alta`/`media`), `subject_type` (`paciente`/`clinica`/`personal`), `subject_id`, `subject_name`;
- `detail jsonb`, `first_seen_at`;
- `reviewed`: se marca con `admin_review_risk_alert`, que es heredada.
- por compatibilidad: `alert_key` (lo que recibe `admin_review_risk_alert`),
  `user_id`, `full_name`, `user_status`, `detected_at`, `merchant_id`,
  `reviewed_at`, `reviewed_by_name`, `review_note`.

Claves de `detail` (donde aplican): `phone_e164`, `email`, `patient_count`,
`charge_count`, `threshold`, `share_pct`, `merchant_id`, `merchant_name`, `fpd_pct`,
`cases`, `exposure_usd`, `reference`, `used_pct`, `lookups`, `staff_name`. Las de
sujeto `personal` siempre traen `merchant_id`. La respuesta trae además
`thresholds`. Implementado en 20261004000400.

### 2.7 WhatsApp del personal (bot del médico, 2026-10-05)

Las escrituras usan `helios_assert_super_admin(p_what)` (rol y MFA).

Leer: `is_platform_admin()`. Escribir: `helios_assert_super_admin()`, con
bitácora.

- `admin_staff_whatsapp(p_merchant_id uuid default null) → jsonb` (un arreglo; implementado en 20261005000500 con el resto de esta sección):
  `id, phone_e164, user_id, staff_name, role, merchant_id, merchant_name,
  last_inbound_at, created_at, created_by_name,
  revoked_at, revoked_by_name, revoke_reason`. Null = todas las clínicas.
- `admin_set_staff_whatsapp(p_user_id uuid, p_merchant_id uuid, p_phone text) → jsonb`.
  La persona tiene que ser personal activo (`gerente` o `cajero`) de esa
  clínica. El teléfono es un móvil venezolano y se guarda en E.164. Si el
  número ya está activo para otra persona → `22023` "Ese número ya está
  registrado para {nombre}". Si el número es el teléfono de un paciente
  (`profiles.phone_e164`) → `22023` "Ese número es el teléfono de un paciente
  ({nombre})…" (20261130150000: el bot atiende ese número como personal y el
  paciente se queda sin su bot). Registrar otra vez a la misma persona con su
  mismo número devuelve su fila sin revisar nada. Una persona con un número
  activo que recibe otro: el anterior se revoca solo ("cambio de número").
  Bitácora `staff.whatsapp_set`.
- Al revés, cambiar el teléfono de un paciente a un número activo del bot
  (`helios_apply_patient_fields`: `admin_update_patient_contact` y las
  solicitudes de cambio) → `22023` "Ese teléfono es el número del bot de
  WhatsApp de una clínica…", sin decir de cuál. Solo se revisa si el teléfono
  cambia.
- `admin_revoke_staff_whatsapp(p_id uuid, p_reason text) → jsonb`. Motivo
  obligatorio. Borra la sesión del bot de ese número. Bitácora
  `staff.whatsapp_revoked`.
- ~~`admin_reset_staff_pin`~~: eliminada con el PIN (20261013000200). Las
  líneas viejas `staff.pin_reset` de la bitácora quedan.
- Dar de baja a una persona (`merchant_staff_update` → inactiva) revoca su
  número.

### 2.8 Seguimiento de las clínicas (2026-10-21, 20261021100000)

Superadmin › Seguimiento: el contacto del equipo con los médicos y su
personal. Leer y anotar: `is_platform_admin()` (los dos roles, como una
gestión de cobranza), con bitácora al anotar.

Tabla `merchant_followups` (solo se añade, sin RLS de lectura: solo por estas
RPC): `merchant_id, contact_user_id` (null = el consultorio), `channel`
(`llamada | whatsapp | visita | correo`), `topic` (`seguimiento | opinion |
soporte | capacitacion`), `note` (3–2000), `next_contact_on`, `actor`.

- `admin_followups_board() → jsonb` (un arreglo, una fila por clínica):
  `merchant_id, name, status, is_test, city, specialty, phone, email,
  owner_name, doctor_name, created_at, orders_confirmed, orders_30d,
  last_order_at, staff[], followups_count, last_followup, next_contact_on`.
  `staff[]` es el personal activo, quien más órdenes confirmadas tiene
  primero: `user_id, name, email, phone` (el número activo del bot; si no,
  el de auth), `role, branch, joined_at, last_sign_in_at, last_panel_at,
  last_bot_at, active_days_30d, orders_registered, orders_confirmed,
  orders_30d, orders_whatsapp, last_order_at`. `last_panel_at`,
  `last_bot_at` y `active_days_30d` (días con uso de cualquiera de los dos)
  salen de `staff_activity_days` (2026-10-26, ver abajo);
  `last_sign_in_at` solo cambia al iniciar sesión y ya no se enseña. Las
  órdenes son las de `charges.requested_by`, sin las de
  pacientes de prueba; 30 días = días operativos con hoy. `last_followup`:
  `created_at, channel, topic, note, actor_name, contact_name` o null.
  `next_contact_on` es la del último contacto (una nota nueva sin fecha la
  quita).
- `admin_merchant_followups(p_merchant_id uuid, p_limit int default 50) →
  table(id, created_at, channel, topic, note, next_contact_on,
  contact_user_id, contact_name, actor_name)`, el último primero (tope 200).
- `admin_log_merchant_followup(p_merchant_id uuid, p_channel text, p_topic
  text, p_note text, p_contact_user_id uuid default null, p_next_contact_on
  date default null) → uuid`. `P0002` si la clínica no existe; `22023` con
  canal o motivo desconocido, nota de menos de 3 o más de 2000 caracteres,
  una persona que nunca fue de esa clínica o una fecha anterior al día
  operativo. Bitácora `merchant.followup` (target: la clínica).

**El uso del panel y del bot** (2026-10-26, 20261026200000). Tabla
`staff_activity_days` (sin RLS de lectura): una fila por `user_id,
merchant_id, channel` (`panel | bot`) y `business_date`, con `first_at,
last_at, hits`. La historia anterior se rellenó con `auth.sessions`,
`auth.refresh_tokens`, `last_sign_in_at`, las órdenes con `channel = 'panel'`
y los mensajes del personal en `whatsapp_inbound`.

- `helios_staff_seen_in_panel(p_merchant_id uuid) → boolean` (authenticated):
  anota un uso del panel. `false`, sin error, si quien llama no es personal
  activo (`gerente | cajero`) de esa clínica. El panel la llama desde
  `_comercio` al abrirse, al navegar, al volver a la pestaña y al tocar o
  escribir, como mucho una vez cada 5 min (`features/auth/usoDelPanel.ts`).
- `helios_whatsapp_inbound` anota `bot` por cada mensaje nuevo de un número
  del personal (un reintento con el mismo wamid no cuenta).
- `helios_note_staff_activity(user, merchant, channel, at)`: interna, sin
  `grant`.

La prioridad de contacto (el semáforo de Seguimiento › Por persona) se
calcula en el panel (`prioridadDeContacto` en
`features/admin/seguimiento/seguimiento.ts`): órdenes confirmadas en 30 días
× días sin usar el panel ni el bot (≤ 7, 8–14, > 14 o nunca).

### 2.9 Agenda de médicos por afiliar (2026-10-22, 20261022200000)

Superadmin › Agenda: los médicos que el equipo quiere afiliar, sus gestiones y
sus reuniones. Todo con `is_platform_admin()` (los dos roles, como el
seguimiento) y bitácora en cada escritura.

Tablas (sin RLS de lectura: solo por estas RPC):

- `doctor_leads`: `name` (3–120; `name_key` generada para comparar), `clinic_name,
  specialty, phone` (E.164 venezolano), `email, address, city, source`
  (`referido | redes | visita | evento | base_de_datos | otro`), `notes`,
  `status` (`nuevo | contactado | respondio | no_respondio | reunion |
  convertido | descartado`), `meeting_at, meeting_mode` (`presencial |
  videollamada | llamada`), `meeting_place, next_contact_on, assigned_to`
  (alguien del equipo), y la afiliación: `merchant_application_id,
  merchant_id, converted_at, converted_via` (`formulario | alta | agenda |
  manual`), `match_reason` (`telefono | correo | nombre`).
- `doctor_lead_activities` (solo se añade; se borra con su lead): `kind`
  (`creado | gestion | conversion`), `channel` (`llamada | whatsapp | visita |
  correo | redes`), `status_from, status_to, meeting_at, note, actor` (null =
  el sistema).

El cruce con la afiliación (disparadores, nunca tumban la afiliación: si fallan
dejan un `warning`):

- Al insertar en `merchant_applications`, y al insertar una clínica que no es
  de prueba en `merchants`, los leads con el mismo teléfono, el mismo correo o
  el mismo nombre (`helios_lead_name_key`: sin tildes ni «Dr./Dra.», de al
  menos dos palabras) pasan a `convertido` y se enlazan con la solicitud o la
  clínica. Un lead ya enlazado con otra clínica no se toca.
- Al ponerle `merchant_id` a una solicitud (aprobación), sus leads quedan con
  esa clínica.
- Al apuntar o corregir un lead, si ya hay una clínica real o una solicitud no
  rechazada que coincide, sale afiliado (`converted_via = 'agenda'`).

**Desde 20261023140000** (la capacitación y los accesos):

- `helios_solicitar_afiliacion` acepta `p.training_at` (opcional): el día y
  la hora de la capacitación presencial con su desfase
  (`2026-10-30T10:00:00-04:00`), de mañana a 90 días (`22023`). Se guarda en
  `merchant_applications.training_at` y `admin_merchant_applications` lo
  devuelve.
- Toda solicitud entra a la agenda: los leads que coinciden se enlazan (la
  solicitud enlazada solo se cambia si la de antes se rechazó); si no hay
  ninguno, nace uno con `source = 'formulario'` (valor nuevo). Con
  capacitación, el lead queda `reunion` con `meeting_at = training_at`,
  presencial, en la dirección del consultorio; sin ella, queda `respondio`
  («Interesado»): el lead nuevo nace así (20261023150000) y uno que ya estaba
  pasa a ese estado si no estaba en una visita.
- **«Afiliado» (`convertido`) es que la clínica del lead tenga sus accesos**
  (`helios_clinica_tiene_accesos`: alguien activo en `merchant_users`). Llegar
  la solicitud, aprobarla o nacer la clínica solo enlazan (la historia dice
  «Falta darle sus accesos»); el disparador de `merchant_users` (alta o
  reactivación) lo pasa a afiliado con `converted_via` `formulario` (si tiene
  solicitud) o `alta`. Marcarlo a mano (`afiliado`) sigue igual.
- `admin_doctor_leads()` añade `application_training_at` y
  `merchant_has_access`.

RPC:

- `admin_doctor_leads() → jsonb` (un arreglo, el más nuevo primero): `id, name,
  clinic_name, specialty, phone, email, address, city, source, notes, status,
  meeting_at, meeting_mode, meeting_place, next_contact_on, assigned_to,
  assigned_name, converted_at, converted_via, match_reason, application_id,
  application_status, merchant_id, merchant_name, created_at, updated_at,
  activities_count, last_activity` (`created_at, kind, channel, status_to,
  note, actor_name` o null).
- `admin_doctor_lead_activities(p_lead_id uuid) → table(id, created_at, kind,
  channel, status_from, status_to, meeting_at, note, actor_name)`, la última
  primero (tope 200).
- `admin_save_doctor_lead(p_lead_id uuid, p jsonb) → jsonb {id, status,
  merchant_name}`. `p_lead_id` null crea; si no, reemplaza los datos (`name,
  clinic_name, specialty, phone, email, address, city, source, notes,
  assigned_to`). `22023` con un dato que no vale; `23505` si otro lead tiene
  ese teléfono o ese correo; `P0002` si el lead ya no existe. Bitácora
  `doctor_lead.created` / `doctor_lead.updated` (target: el lead).
- `admin_log_doctor_lead_contact(p_lead_id uuid, p_result text, p_channel text
  default null, p_note text default null, p_meeting_at timestamptz default
  null, p_meeting_mode text default null, p_meeting_place text default null,
  p_next_contact_on date default null) → uuid` (desde 20261022210000: recibe el
  resultado, no el estado). El árbol del equipo: mensaje (`mensaje_enviado`,
  contestó `interesado` / `no_interesado`, `no_contesto`), llamada
  (`interesado` / `no_interesado`, `no_contesto`, `ocupado`) y visita
  (`visita_agendada`, y con una agendada `visita_realizada`,
  `visita_pospuesta`, `visita_cancelada`); además `afiliado` y `nota`. El estado
  sale del resultado: `mensaje_enviado → contactado`, `interesado → respondio`,
  `no_interesado → descartado`, `no_contesto | ocupado → no_respondio`,
  `visita_agendada | visita_pospuesta → reunion`, `visita_realizada →
  visitado`, `visita_cancelada → respondio` (sin visita), `afiliado →
  convertido`, `nota` → el que tenía. `p_channel`: `mensaje | llamada | visita`
  (y los de antes). `visita_agendada` y `visita_pospuesta` piden `p_meeting_at`
  (de hoy en adelante; la pospuesta, distinta de la que había); realizada,
  pospuesta y cancelada piden una visita agendada; `nota` pide la nota; una
  fecha de visita con otro resultado, o volver a llamar antes de hoy, dan
  `22023`. Volver a un estado de antes de la visita mientras hay una por venir
  la anula (lo dice la nota). `next_contact_on` se reemplaza en cada gestión
  (y se borra al afiliar o con `no_interesado`). Bitácora `doctor_lead.contact`
  con `result`. Las líneas guardan `result`; el tablero lo devuelve en
  `last_activity.result` y la historia en su columna `result`. Estado nuevo
  `visitado` (visita realizada).
- El panel ya no pide el correo ni la ciudad (las columnas siguen; al
  corregir un lead desde el panel quedan vacías).
- `admin_delete_doctor_lead(p_lead_id uuid) → void`. Borra el lead y su
  historia; la bitácora `doctor_lead.deleted` guarda sus datos. `P0002` si ya
  no existe.

**El rol de la agenda** (2026-10-22, 20261022220000 y 20261022220100).
`platform_role` gana `agenda`: una cuenta del equipo que solo entra a
superadmin › Agenda.

- `is_platform_admin()` ahora es `helios_es_del_equipo(['super_admin',
  'operador'])`: el rol `agenda` no pasa ninguna RPC ni RLS del superadmin.
- `helios_puede_usar_la_agenda()` = `helios_es_del_equipo` con los tres roles
  (cuenta activa y, si se exige, sesión `aal2`). Es la guardia de las cinco
  RPC de la agenda y de `admin_agenda_team()`.
- `admin_agenda_team() → table(user_id, name, role)`: el equipo activo, para
  «Gestionado por» (`admin_platform_team` sigue siendo del superadmin).
- Se da desde Ajustes › Equipo (`admin_set_platform_admin` con `p_role =
  'agenda'`, super admin). En el panel, ese rol ve un menú con la Agenda sola;
  cualquier otra ruta de `/admin` lo lleva a ella, y la Agenda le esconde los
  enlaces al inbox y a la ficha de la clínica.

**El QR agenda la capacitación** (2026-10-26, 20261026233000). El QR impreso
(`/qr`) lleva a `/agenda`, una página pública de un solo paso.

- `helios_agendar_capacitacion(p jsonb) → jsonb {ok}` (anon): `name` (3–120),
  `phone` (venezolano, se guarda en E.164), `specialty` (≤80), `address`
  (5–300), `training_at` (obligatorio, con su desfase, de mañana a 90 días) y
  el campo trampa `sitio_web`. `22023` con un dato que no vale; `54000` con
  40 en la última hora.
- Si ya hay un lead con ese teléfono (o, si no, ese nombre), queda `reunion`
  con la visita a esa hora, presencial, en esa dirección; solo se completan
  los datos que le faltaban y la historia (`gestion`, `visita_agendada`)
  dice lo que dejó. Un lead `convertido` conserva su estado y su visita: la
  capacitación queda solo en su historia. Si no hay ninguno, nace con `source
  = 'qr'` (valor nuevo) y se cruza con las clínicas y las solicitudes
  (`helios_cruzar_lead`).
- `doctor_leads` gana `training_at` (la capacitación que pidió por el QR) y
  `training_requested_at`. `admin_doctor_leads()` devuelve en
  `application_training_at` la del QR o, si no hay, la del formulario: el
  calendario la enseña como «Capacitación».
- `admin_doctor_leads()` devuelve también `qr_at` (= `training_requested_at`):
  cuándo pidió su capacitación por el QR, en un médico nuevo o en uno que ya
  estaba (20261102120000). El panel los marca «QR», los pone primero a igual
  urgencia y los filtra con «Llegaron por el QR».
- **`/afiliacion` usa el mismo formulario** (2026-11-05, 20261105120000):
  `helios_agendar_capacitacion` acepta `origin` (`web` desde `/afiliacion`;
  cualquier otra cosa, o nada, es `qr`). `doctor_leads.training_requested_via`
  (`qr | web`) guarda por dónde la pidió, y un lead nuevo nace con ese `source`.
  `admin_doctor_leads()` devuelve `web_at`, y `qr_at` pasa a ser solo el de los
  del QR. El panel los marca «Web», los filtra con «Llegaron por la web» y los
  pone los primeros de la lista entre los abiertos, por encima de la urgencia y
  del QR. `helios_solicitar_afiliacion` sigue en la base, pero ya no la llama
  ninguna página pública.
- **Teléfono de contacto** (2026-11-06, 20261106210000): `admin_create_clinic`
  y `admin_approve_merchant_application` aceptan `contact_phone` (opcional,
  venezolano; `22023` si no vale), que queda en `merchants.contact_phone`. El
  WhatsApp del directorio (`helios_directorio_fichas`) es, en este orden: el de
  su ficha del directorio, `contact_phone` y `merchants.phone`. Las páginas
  públicas no lo piden.

**La agenda por fases** (2026-10-28, 20261028150000). La Agenda se trabaja en
tres fases, que son sus pestañas, y cada persona ve al entrar los médicos que
tiene asignados.

- `doctor_leads.stage` (`mensaje | llamada | visita`). La pone el disparador
  `helios_lead_fase()` a partir del estado, así que la mantienen todos los
  que lo cambian: `nuevo`, `contactado` → `mensaje`; `respondio` (en el panel,
  «Por llamar») → `llamada`; `reunion`, `convertido` → `visita`;
  `no_respondio` y `descartado` se quedan en la fase en que estaban. Los que ya
  había se rellenaron: un «no contestó» o «no interesado» que ya fue
  interesado o tuvo una llamada quedó en Llamada. `admin_doctor_leads()`
  devuelve `stage`.
- «Visita realizada» y «Afiliado» son lo mismo: `visita_realizada` deja el
  lead `convertido` con `converted_via = 'visita'` (valor nuevo). El estado
  `visitado` desaparece del `check`.
- `admin_assign_me_doctor_leads(p_cantidad integer default 20) → integer`
  (`helios_puede_usar_la_agenda()`): le asigna a quien llama hasta
  `p_cantidad` (1–100, `22023` fuera de eso) médicos al azar sin asignar y que
  no estén `convertido` ni `descartado`; dos personas a la vez no se llevan el
  mismo (`for update skip locked`). Devuelve cuántos (0 si no quedaba
  ninguno). Bitácora `doctor_lead.assigned` (target: quien se los asignó; en
  `detail`, `count` y `lead_ids`).
- En el panel, un médico nuevo queda a cargo de quien lo apunta.

**Un encargado por fase, con reparto automático** (2026-10-28,
20261028170000). Un médico lo trabajan varias personas, una por fase.

- `agenda_phase_members (user_id, stage)`: quién trabaja cada fase; una
  persona puede estar en varias. `admin_set_agenda_phases(p_user_id uuid,
  p_stages text[]) → void` (super admin; `22023` con alguien que no es del
  equipo o una fase desconocida; bitácora `agenda.phase_members`).
  `admin_agenda_team()` devuelve además `stages text[]`.
- `doctor_leads` gana `message_owner`, `call_owner` y `visit_owner`.
  `assigned_to` sigue siendo el encargado de la fase actual y su columna se
  mantiene igual a él (también al cambiarlo a mano). Los que había quedaron
  con su encargado en la columna de su fase.
- El reparto (`helios_lead_fase()`, que ahora salta también con `update of
  assigned_to`): al entrar en Llamada o Visita, el médico vuelve a quien ya
  llevó esa fase o, si nadie, pasa a alguien de su equipo, el que menos
  médicos abiertos lleva en ella (`helios_encargado_para`; a igualdad, al
  azar). Sin equipo en la fase, sigue con quien lo llevaba. Mensaje no
  reparte, y los `convertido` y `descartado` no se reparten.
- `admin_assign_me_doctor_leads` da solo médicos por contactar (`nuevo`) y
  sin encargado, a cualquiera del equipo, sin mirar sus fases (20261029120000,
  Javier: cualquiera puede escribir). Los de Llamada y Visita no se piden:
  llegan con el reparto. Tope (20261029140000): completa hasta 20 por
  contactar a cargo de quien lo pide; con 20 o más, `22023` («Ya tienes N
  médicos por contactar…»). Un `pg_advisory_xact_lock` por persona hace que
  dos clics a la vez se esperen. La bitácora guarda `had` (los que ya tenía).
- `admin_agenda_activity_by_person(p_desde date default null) →
  table(user_id, name, gestiones, mensajes, interesados, llamadas,
  visitas_agendadas, visitas_realizadas, ultima)`: lo que hizo cada persona,
  por el `actor` de cada gestión (no por quién lleva hoy al médico).
- `admin_doctor_leads()` devuelve `owners` y `owner_names` (`{mensaje,
  llamada, visita}`).

- `admin_set_doctor_lead_owner(p_lead_id uuid, p_stage text, p_user_id uuid) → jsonb {id, changed}`
  (20261102220000, `helios_puede_usar_la_agenda()`): cambia el encargado de una fase
  (`mensaje | llamada | visita`; `p_user_id` null = nadie; tiene que ser del equipo
  activo, si no `22023`). En la fase actual mueve también `assigned_to`; en otra,
  queda para cuando llegue. Bitácora `doctor_lead.assigned` con `{stage, from, to}`.
  La ficha del médico lo usa en «Cambiar», junto a los encargados.

### 2.10 Métricas › Juan Pablo (2026-10-23, 20261023160000)

La primera pestaña de Métricas (y la de por defecto): las cifras que mira Juan
Pablo para un periodo propio (un día, una semana, un mes o un rango; por
defecto, hoy). No se parte por clínica. Guardia: `is_platform_admin()`.

`admin_metricas_juan_pablo(p_desde date default null, p_hasta date default null) → jsonb`

- Sin fechas, hoy (`metricas.hoy()`). El `hasta` no pasa de hoy y el `desde`
  no pasa del `hasta`.
- `{ hoy, desde, hasta, dias, ordenes, gtv_usd, revenue_usd, revenue_pct,
  ticket_medio_usd, medicos: { afiliados, con_ordenes, con_ordenes_pct,
  ordenes_por_medico }, por_medico: [{ merchant_id, medico, clinica, ordenes,
  pct, gtv_usd, revenue_usd }] }`.
- Las órdenes son las de `metricas.consumos` (confirmadas, sin las de prueba,
  por su día operativo), las mismas que cuenta Semana. `gtv_usd` es lo que
  suman sus consultas sin la comisión (`financed_usd`); `revenue_usd` es la
  Comisión Helios sin IVA (`consumer_fee_usd`).
- Un médico es una clínica (`helios_doctor_name`). `afiliados`: activas, no de
  prueba, dadas de alta antes del cierre y con sus accesos
  (`helios_clinica_tiene_accesos`), más cualquiera con órdenes en el periodo.
  `con_ordenes_pct` = con órdenes ÷ afiliados; `ordenes_por_medico` = órdenes
  ÷ médicos con órdenes; cada `pct` de `por_medico` = sus órdenes ÷ las del
  periodo. Orden: más órdenes primero.
- En el panel: `?vista` se omite (es la de por defecto) y el periodo va en
  `?desde=…&hasta=…` (hoy no se escribe). Suite:
  `supabase/tests/metricas_juan_pablo.sql`.

### 2.11 Directorio de médicos (2026-10-26, 20261026190000)

La página pública `/directorio` (desde el 2026-10-30 sale en Google: está en
el sitemap y en `llms.txt`, con cada médico como `Physician` en el JSON-LD;
se llega por «Directorio» en el menú y el pie, o compartiendo la URL;
decisión de Javier) y
la pestaña superadmin › Directorio › Directorio de médicos
(`/admin/directorio`). Pestaña: `is_platform_admin()` (los dos roles), con
bitácora al guardar.

Tablas (sin RLS de lectura: solo por estas RPC):

- `directory_listings`: una fila por clínica que el equipo tocó.
  `is_visible` (por defecto **apagado**: nadie sale sin que el equipo lo
  encienda), `published_at` (la última vez que se encendió) y los datos de la
  tarjeta, cada uno null = el de la ficha: `display_name`
  (`helios_doctor_name`), `specialty` (`helios_directorio_texto(m.specialty)`:
  sin coma final, mayúscula inicial), `specialty_key`
  (`helios_directorio_especialidad_sugerida(m.specialty, m.category)`),
  `address`, `city`, `whatsapp` (`helios_normalize_ve_phone(m.phone)`, E.164)
  y, desde 20261026210000, `social_network` (de `helios_redes_sociales()`) y
  `social_user` (`merchants.social_network` y `social_user`; en la ficha van
  juntos o ninguno). El usuario se guarda sin ningún espacio, también los
  invisibles, en las tres tablas (trigger y `helios_usuario_de_red`,
  20261106230000), y `helios_datos_de_alta` rechaza con `22023` lo que no se
  puede enlazar (`helios_red_social_tiene_enlace`, la misma regla que
  `formaDelUsuarioDeRed` en el panel): lo que se anota tiene que salir.
- `directory_contact_clicks`: cada toque al botón de WhatsApp. `visitor_id`
  (aleatorio del navegador, `^[A-Za-z0-9-]{8,64}$` o null), `origin`
  (`publico | equipo | clinica`: quien llama está en `platform_admins` o es
  personal activo de una clínica). Solo cuentan los `publico`.

`specialty_key` es una de `helios_directorio_especialidades()`, 43 claves
por nombre y `otra` al final (2026-10-30, 20261030100000; antes 24):
`anatomia_patologica, angiologia, cardiologia, cirugia_cardiaca,
cirugia_craneofacial, cirugia_general, cirugia_oncologica,
cirugia_maxilofacial, cirugia_pediatrica, cirugia_plastica, cirugia_toracica,
coloproctologia, cosmetologia, dermatologia, endocrinologia, enfermeria,
fisioterapia, gastroenterologia, ginecologia, hematologia, hepatologia,
inmunologia, medicina_general, medicina_interna, nefrologia, neumologia,
neurocirugia, neurologia, nutricion, odontologia, oftalmologia, oncologia,
ortodoncia, otorrinolaringologia, pediatria, psicologia, psiquiatria,
radiologia, reumatologia, traumatologia, urologia, vacunacion, otra`.
`psicologia` es solo psicología (la psiquiatría tiene su clave);
`traumatologia` es «Traumatología y ortopedia» y `ginecologia`,
«Ginecología y obstetricia». El panel tiene la misma lista, en el mismo
orden, con su nombre, su icono y otras formas de decirla para el buscador
(`features/directorio/especialidades.ts`): añadir una es tocar las dos.

El alta de `/afiliacion` (`helios_solicitar_afiliacion`) elige la
especialidad de esa lista con un desplegable con buscador y guarda en
`specialty` **el nombre tal cual** («Cirugía general»); con «Otras
especialidades», lo que escriba el médico. `helios_directorio_especialidad_sugerida`
mira primero el nombre exacto de la lista y, si no es uno, el texto libre
(las fichas de antes): por eso el panel no puede desplegarse con nombres que
la base aún no conoce.

Una clínica **se puede publicar** si está `active`, no es de prueba y tiene
WhatsApp; si no, `blocked_reason` = `terminada | pausada | prueba |
sin_whatsapp`. Sale en la página si `is_visible` y se puede publicar: al
pausarla desaparece sola y vuelve sola al reactivarla.

- `helios_directorio() → table(merchant_id, name, specialty, specialty_key,
  address, city, whatsapp, social_network, social_user)` — **anon y
  authenticated**. Las publicadas, en un orden sorteado en cada llamada que
  favorece a quien tiene menos clics públicos en los últimos 7 días
  (20261029100000): se ordena por `random() ^ (1 + clics)` de mayor a menor
  (sorteo ponderado de Efraimidis–Spirakis, peso 1 / (1 + clics)). Con los
  mismos clics el orden rota; entre `a` y `b` clics, el de `a` sale por encima
  con probabilidad (1 + b) / (2 + a + b). Volátil.
- `helios_directorio_contacto(p_merchant_id uuid, p_visitante text default
  null) → boolean` — **anon y authenticated**. Apunta un clic y dice si contó.
  `false` sin guardar nada si la clínica no está publicada, si el mismo
  visitante tocó a ese médico hace menos de 30 s o si ese visitante ya lleva
  30 clics en 24 h. Un `p_visitante` mal formado se guarda como null.
- `admin_directorio() → jsonb`: `{ hoy, desde, totales: { clics_total,
  clics_7d, clics_30d, clics_30d_anteriores, visitantes_30d,
  medicos_contactados_30d, clics_internos_30d, ultimo_interno }, por_dia:
  [{ dia, clics, visitantes }] (30),
  medicos: [{ merchant_id, clinic_name, status, is_test, is_visible,
  blocked_reason, published_at, updated_at, listing: {name, specialty,
  specialty_key, address, city, whatsapp, social_network, social_user}, base:
  {…lo mismo, de la ficha},
  clics: { total, d7, d30, visitantes_30d, ultimo, por_dia: [30 enteros] } }]
  }`. Todas las clínicas (de prueba incluidas), las visibles primero y luego
  por clics de 30 días. Días operativos de Caracas; 7 días = hoy y los seis
  anteriores. `clics_internos_30d` y `ultimo_interno` (20261026230000) son
  los clics del equipo y del personal de las clínicas, que no cuentan en las
  demás cifras: la pestaña los dice aparte para que una prueba con la sesión
  abierta no parezca un fallo. La pestaña se relee sola cada 30 s con la
  pestaña delante y al volver a ella.
- `admin_directorio_guardar(p_merchant_id uuid, p_cambios jsonb) → void`.
  `p_cambios` lleva solo lo que cambia: `visible` (boolean), `name`,
  `specialty`, `specialty_key`, `address`, `city`, `whatsapp`,
  `social_network`, `social_user` (hasta 150; con usuario tiene que haber red,
  la propia o la de la ficha: si no, `22023`). Un dato vacío
  o igual al de la ficha se guarda como null (vuelve el de la ficha). El
  WhatsApp se normaliza a E.164. `P0002` si la clínica no existe; `22023` con
  un dato desconocido, `visible` no booleano, una clave que no está en la
  lista, un WhatsApp que no es venezolano, longitudes fuera de medida
  (nombre 3–120, especialidad 2–120, dirección 3–300, ciudad 2–80) o al
  publicar una clínica que no se puede publicar (se mira con los datos ya
  cambiados: un WhatsApp nuevo en la misma llamada vale). Bitácora
  `directory.listing.update` (target: la clínica; `detail`: `cambios`,
  `antes`, `despues`).

En la página, la búsqueda y la especialidad van en `?q=…&especialidad=…`
(se comparte un filtro), el botón abre `wa.me` con el mensaje «Hola, {nombre}.
Vi su perfil en el directorio de Helios y quisiera agendar una consulta.» y
el clic se apunta sin esperar, con `fetch` y `keepalive` (en el teléfono la
página se suspende al abrirse WhatsApp) y la sesión si la hay. La red social sale debajo de la dirección
como «@usuario · Instagram», con el enlace que arma el panel
(`enlaceDeRed`: instagram.com/…, tiktok.com/@…, linkedin.com/in/…; si el
médico escribió un enlace, ese, siempre con https; con «Otra», solo un
enlace). Suite: `supabase/tests/directorio_smoke.sql`.

### 2.12 El directorio pasa por el WhatsApp de Helios (2026-10-27, 20261027100000)

El botón de cada tarjeta de `/directorio` abre el chat con **el número de
Helios** y un mensaje con el código del médico; el bot guarda el teléfono de
quien escribe y le contesta con el contacto del médico (plan:
`docs/04-DIRECTORIO-POR-WHATSAPP.md`). Decisión de Javier: **solo el
contacto**, el número del paciente no se le pasa al médico; Helios lo guarda
para medir.

- `directory_listings.lead_code text not null unique` (`DIR-` + 4 de
  `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, sin 0/O/1/I/L; `check
  '^DIR-[2-9A-HJKMNP-Z]{4}$'`). Por defecto `helios_directorio_codigo_nuevo()`
  (no se expone; busca uno libre). Las tarjetas que ya existían se
  rellenaron al aplicar. No cambia al editar la tarjeta
  (`admin_directorio_guardar` no lo toca).
- `directory_leads` (RLS, sin acceso de la API: solo por RPC): `id`,
  `merchant_id`, `phone_e164` (`^\+[0-9]{8,15}$`), `first_message_id`
  (wamid), `messages` (≥ 1), `first_at`, `last_at`. Única por
  `(merchant_id, phone_e164)`. Índices por `first_at desc` y por
  `(merchant_id, first_at desc)`; además
  `profiles (phone_national_key(phone_e164))` para buscar el perfil de un
  teléfono.

La **conversión** es una sola regla, `helios_directorio_conversion(merchant,
phone, desde)` (no se expone): la primera orden de ese médico con `status =
'confirmed'`, `not is_test`, `created_at >= first_at`, cuyo paciente
(`charges.user_id → profiles.id`) tiene el mismo
`phone_national_key(profiles.phone_e164)` (los 10 últimos dígitos).

- `helios_directorio() → table(merchant_id, name, specialty, specialty_key,
  address, city, whatsapp, social_network, social_user, lead_code)` —
  **anon y authenticated**. Igual que en §2.11 con `lead_code` al final.
- `helios_directorio_whatsapp() → text` — **anon y authenticated**. El
  WhatsApp de Helios (`platform_contact.whatsapp_number`, E.164) o null. Sin
  número o sin código, la página vuelve al enlace directo con el médico.
- `bot_directorio_interesado(p_phone text, p_code text, p_message_id text) →
  jsonb` — **solo `service_role`** (el webhook). El teléfono pasa por
  `helios_wa_e164` (`22023` si no es válido); el código, a mayúsculas y sin
  espacios. Código que no existe → `{ ok: false, motivo:
  'codigo_desconocido' }`; tarjeta oculta o que no se puede publicar →
  `{ ok: false, motivo: 'no_publicado' }`; en los dos casos no se guarda nada.
  Si no, guarda el interesado (o suma `messages` y pone al día `last_at`; el
  mismo wamid que el primero no suma: es un reintento) y devuelve `{ ok:
  true, nuevo, lead_id, messages, merchant_id, name, specialty, address,
  city, whatsapp }` (lo que enseña la tarjeta; `whatsapp` en E.164).
- `admin_directorio() → jsonb`: todo lo de §2.11 y, además, en `totales`:
  `interesados_total`, `interesados_30d`, `convertidos_total`,
  `convertidos_30d` (de los interesados de los últimos 30 días, los ya
  convertidos); en cada médico: `interesados: { total, d30, convertidos,
  ultimo }` (`ultimo` = el `last_at` más reciente). Los 30 días son días
  operativos de Caracas con hoy, contados por `first_at`.
- `admin_directorio_interesados(p_merchant_id uuid default null, p_limit int
  default 200) → jsonb` — `is_platform_admin()` (`42501` si no). Un arreglo,
  el más reciente primero (`first_at desc`), de `{ lead_id, merchant_id,
  medico, phone, first_at, last_at, messages, paciente: { profile_id, nombre }
  | null, conversion: { charge_id, order_number, created_at } | null }`.
  `medico`: el nombre de la tarjeta. `paciente`: el perfil con ese teléfono
  (el de la orden que lo convirtió si la hay; si no, el más reciente que no
  es de prueba). `p_limit` se acota entre 1 y 1.000.

Suite: `supabase/tests/directorio_interesados_smoke.sql`.

### 2.13 Fichas del directorio y origen de los clics (2026-10-30, 20261030120000)

Para el SEO (docs/02): cada médico tiene su página (`/medico/<slug>`), cada
especialidad con médicos la suya (`/directorio/<especialidad>`, la clave con
guiones), y cada clic al WhatsApp guarda de dónde vino la visita.

- `directory_listings.slug`: el enlace de la ficha, `^[a-z0-9]+(-[a-z0-9]+)*$`,
  único. Lo pone el trigger `directory_listings_pone_slug` la primera vez que
  la fila queda `is_visible` (con el nombre de la tarjeta, sin tildes:
  `helios_directorio_slug_base`; si ya existe, «-2», «-3»…) y **no cambia
  después**, aunque cambie el nombre o se oculte y vuelva. Los publicados
  antes de la migración lo recibieron en el orden en que se publicaron.
- `helios_directorio()` añade `lead_code` (ya estaba en 20261027100000),
  **`slug` y `updated_at`** (el `lastmod` del sitemap). Mismo orden sorteado.
- `helios_directorio_medico(p_slug text) → table(…las mismas columnas)` —
  **anon y authenticated**. El médico publicado con ese enlace (sin
  distinguir mayúsculas ni espacios alrededor); nada si no existe o ya no
  sale (la página da 404).
- `helios_directorio_contacto(p_merchant_id uuid, p_visitante text default
  null, p_origen jsonb default null) → boolean` — reemplaza a la de dos
  argumentos (llamarla con dos sigue valiendo). `p_origen`: `{ fuente,
  dominio, entrada, pagina, utm_source, utm_medium, utm_campaign }`; se
  guardan en `directory_contact_clicks.source`, `referrer_host`,
  `landing_path`, `page_path` y `utm_*`. Cada dato malformado se descarta
  (null), sin rechazar el clic. `fuente` la decide el panel
  (`features/directorio/origen.ts`): `google`, `bing`, `chatgpt`,
  `perplexity`, `gemini`, `copilot`, `duckduckgo`, `yahoo`, `instagram`,
  `facebook`, `whatsapp`, `tiktok`, `x`, `linkedin`, `directo`, `otro`, o la
  `utm_source` limpia si la visita llegó con una propia.
- `admin_directorio_origenes(p_dias integer default 30) → jsonb` —
  `is_platform_admin()` (`42501` si no). `{ dias, por_fuente: [{ fuente,
  clics, visitantes }], por_entrada: [{ pagina, clics }] (20), por_pagina:
  [{ pagina, clics }] (20) }`, solo los clics `publico` de los últimos
  `p_dias` días operativos (con hoy, 1–365). Los de antes de la migración
  van como `sin_dato`. Lo usa superadmin › Directorio de médicos › Origen.

Fuera de la base: `POST /api/indexnow` (ruta del panel) avisa a IndexNow de
todas las páginas públicas cuando el superadmin guarda una tarjeta; solo con
la sesión de alguien de `is_platform_admin()` y solo en producción. La clave
se publica en `/indexnow-clave.txt`.

Suite: `supabase/tests/directorio_fichas_smoke.sql`.

---

### 2.14 El rol capacitador (2026-11-02, 20261102130100)

Un cuarto rol del equipo, `capacitador` (enum en 20261102130000): entra a
superadmin › Agenda y a superadmin › Clínicas, ve el perfil de cada médico
(solo lectura) y afilia. `is_platform_admin()` lo deja fuera, como al rol
`agenda`: no lee pacientes, pagos, el libro ni la bitácora.

- `helios_puede_usar_la_agenda()` incluye al capacitador (los cuatro roles).
- `helios_puede_ver_clinicas() → boolean` = `helios_es_del_equipo` con
  super admin, operador y capacitador. Es la guardia de la RLS
  `merchants_read_admin` (y con ella de `merchant_directory`; sus cuentas de
  personal y de ventas salen en 0 para el capacitador, que no lee esas
  tablas), de `admin_merchant_applications` y de `admin_merchant_detail`.
- `admin_merchant_detail`, a quien no pasa `is_platform_admin()`, devuelve
  `terms`, `pending_usd` y `payout_account` en `null`: el perfil y el
  personal, sin el dinero.
- `helios_assert_puede_afiliar(p_what) → uuid` (super admin o capacitador,
  segundo factor si se exige; interna) sustituye a `helios_assert_super_admin`
  en `admin_create_clinic`, `admin_approve_merchant_application`,
  `admin_reject_merchant_application`, `admin_set_staff_whatsapp` y
  `admin_send_staff_whatsapp_welcome`. El operador sigue sin afiliar.
- El primer acceso del titular: `merchant_staff_add` y
  `merchant_staff_send_welcome` pasan por `helios_assert_alta_de_personal`
  (interna). Al capacitador le deja crear un usuario solo en una clínica sin
  personal activo (si no, `42501`) y mandar la bienvenida a una cuenta que
  no es del equipo; a los demás, `helios_assert_staff_manager` de siempre.
  `admin_set_staff_whatsapp`, para el capacitador, solo con alguien que
  recibió su acceso en esa clínica hace menos de un día (si no, `42501`).
  Cambiar, quitar o ponerle contraseña al personal sigue siendo del equipo
  (`is_platform_admin`) y del administrador de la clínica.
- Panel: el capacitador tiene el marco reducido (Agenda y Clínicas). En
  Clínicas no ve lo financiado, lo que se debe ni los datos de alta; su
  ficha de una clínica es de solo lectura, con «Darle su acceso» si aún no
  tiene personal.
- **(2026-11-02, 20261102230000)** El capacitador también corrige el perfil
  del médico: `admin_set_merchant_profile` (categoría, ciudad, RIF, logo y
  datos del consultorio) y `admin_set_merchant_owner` (el titular) pasan a
  `helios_assert_puede_afiliar`, y las políticas de escritura del bucket
  `merchant-logos` (`merchant_logos_{write,update,delete}_quien_edita`) a
  super admin o capacitador con el segundo factor. El operador sigue sin
  editar; el dinero (condiciones, cuenta de cobro, estado) y el personal,
  igual que antes. En el panel, su ficha enseña el mismo editor de perfil
  que la ficha completa.
- **(2026-11-25, 20261125100000)** Y elige las otras especialidades del médico
  (`admin_medico_especialidades[_guardar]`, §2.11): solo esa lista, sin tocar
  la tarjeta del directorio (publicar, precio, WhatsApp), que sigue siendo del
  super admin.

### 2.15 El super admin cambia el rol del equipo (2026-11-02, 20261102210000)

- `admin_set_platform_admin_role(p_user_id uuid, p_role platform_role,
  p_note text default null) → void`: cambia el rol de alguien del equipo
  (`platform_admins`, no el personal de las clínicas) con acceso activo.
  Acepta los cuatro roles (`agenda`, `capacitador`, `operador`,
  `super_admin`).
  - Guardia: `helios_assert_super_admin()` (segundo factor si se exige;
    si no, `42501`).
  - `22023`: cambiarse el rol a sí mismo, una persona revocada (el rol se
    elige al devolverle el acceso con `admin_restore_platform_admin`), el
    mismo rol que ya tiene, o dejar al equipo sin ningún super admin activo.
    `P0002`: no es del equipo.
  - Bitácora: `platform_admin.set_role` con `{from, role, note}`.
- Panel: Ajustes › Equipo, «Cambiar el rol» en cada fila. Solo lo pulsa un
  super admin, y no en su propia fila ni en la de alguien revocado (el botón
  apagado dice por qué). Hacer super admin a alguien o quitárselo es
  `critico` (motivo y palabra); los demás cambios, `sensible` (motivo).

Suite: `supabase/tests/rol_del_equipo_smoke.sql`.

### 2.16 El precio de la consulta en el directorio (2026-11-06, 20261106130000 y 20261106200000)

- `directory_listings.consultation_price_cur numeric(18,4)`, entre 1 y 10.000, y
  `consultation_currency` (`USD` o `EUR`): el precio que enseña la tarjeta, en
  esa moneda, sin convertir y sin la Comisión Helios. No entra en el libro. A
  diferencia de los demás datos de la tarjeta (§2.11) no tiene valor en la ficha
  de la clínica: null = la tarjeta no enseña precio, y la moneda vuelve a `USD`.
- `helios_directorio()` y `helios_directorio_medico(p_slug)` añaden las columnas
  `consultation_price_cur` y `consultation_currency`.
- `admin_directorio()` las trae en `listing`; `base` no las lleva.
- `admin_directorio_guardar` acepta `consultation_price_cur` (texto o número, con
  hasta dos decimales y punto decimal; vacío lo borra) y `consultation_currency`.
  `22023` si no es un monto de 1 a 10.000 o una de esas dos monedas.
- **En el alta** (2026-11-09, 20261109120000): `admin_create_clinic` y
  `admin_approve_merchant_application` (vía `helios_crear_clinica`) aceptan en
  `p` `consultation_price_cur` y `consultation_currency`, opcionales y con las
  mismas reglas. La moneda sin precio se ignora. Solo los manda el formulario
  del equipo, no la portada.
- **(2026-11-25, 20261125210000) El alta publica la ficha.** `helios_crear_clinica`
  crea siempre la ficha del directorio con `is_visible = true` y `published_at =
  now()` (con o sin precio; recibe su enlace y su código). Sigue mandando
  `helios_directorio_fichas().blocked_reason`: una clínica sin WhatsApp, de
  prueba, pausada o terminada no sale hasta que se pueda publicar. El equipo la
  oculta con `admin_directorio_guardar`. Las clínicas anteriores no se tocan.

La tarjeta y la ficha pública `/medico/<slug>` lo enseñan como «Consulta a partir de:
$40» o «Consulta a partir de: €40» (`ROTULO_DE_PRECIO`): el precio es el mínimo,
no uno fijo. Al estilo de aquí y sin céntimos si no los tiene (`precioDeTarjeta`). Suite: `supabase/tests/directorio_smoke.sql`, paso 9.

### 2.17 La prueba A/B del directorio (2026-11-09, 20261109130000 y 20261109130100)

Dos directorios conviven: **A** `/directorio` (y sus especialidades y fichas),
el de siempre, y **B** `/consultas`, «¡Consultas médicas por solo $15 de
inicial!», solo con los médicos cuya consulta vale **más de $15 y como mucho
$60**, con el botón al WhatsApp de Helios y el código con la marca de B
(`DIR-7K2P-B`). La inicial es solo texto: el cobro no cambia. Plan y
decisiones: `docs/06-PRUEBA-AB-DEL-DIRECTORIO.md`. Variante: `text`, `'a'` o
`'b'`. Solo cuenta lo público (`origin = 'publico'`).

- **Precios del CSV** (20261109130000): Dra. Andreina Prieto €30 y Dr. Victor
  Miguel Gómez Montaño €120, buscados por el nombre de su tarjeta (falla si no
  hay exactamente una clínica de cada uno), por `admin_directorio_guardar`
  firmado por Javier (queda en la bitácora).
- `directory_contact_clicks.variant` y `directory_leads.variant`: `text not
  null default 'a' check (variant in ('a','b'))`. Lo de antes quedó en `'a'`.
- `helios_directorio_contacto(p_merchant_id uuid, p_visitante text default
  null, p_origen jsonb default null, p_variante text default 'a') → boolean`
  — **anon y authenticated**. Lo de §2.13 más la variante: `'b'` (sin
  distinguir mayúsculas) es B; cualquier otra cosa, o nada, `'a'`. Reemplaza a
  la de 3 argumentos (llamarla con 2 o 3, posicionales o nombrados, sigue
  valiendo). Los límites (30 s, 30 al día) no miran la variante.
- `directory_page_views` (RLS sin políticas, sin acceso de la API): `id uuid`,
  `variant` (`a`/`b`), `visitor_id` (`^[A-Za-z0-9-]{8,64}$` o null),
  `origin` (`publico`/`equipo`/`clinica`, la regla de los clics), `source`,
  `referrer_host`, `landing_path`, `page_path`, `utm_source`, `utm_medium`,
  `utm_campaign` (las validaciones de los clics) y `created_at`. Índices por
  `(variant, created_at)` y `(visitor_id, created_at)`.
- `helios_directorio_visita(p_variante text, p_visitante text default null,
  p_origen jsonb default null) → boolean` — **anon y authenticated**. Apunta
  una visita; `p_origen` como en el clic (lo malformado se descarta). `false`
  y no apunta nada si la variante no es `a` ni `b` (sin distinguir
  mayúsculas), si el mismo navegador ya abrió la misma página (misma variante
  y `pagina`) en los últimos 30 minutos, o si ya lleva 200 visitas en 24
  horas. Sin `p_visitante` válido se apunta siempre.
- `bot_directorio_interesado(p_phone, p_code, p_message_id, p_variante text
  default 'a') → jsonb` — **solo `service_role`**. Lo de §2.12 más la
  variante (`'b'` → B; lo demás, `'a'`), que se guarda **al crear** el
  interesado; si ya existía, conserva la suya. Devuelve además `variante` (la
  guardada). El webhook sin `p_variante` sigue funcionando.
- `helios_consultas_tope_usd() → numeric` (60) y
  `helios_consultas_inicial_usd() → numeric` (15), `immutable`, anon y
  authenticated.
- La regla de B (no se exponen): `helios_directorio_precio_usd(precio,
  moneda)` da el precio de la tarjeta en dólares a 2 decimales (en euros, por
  la tasa cruzada `BCV_EUR / BCV` de hoy, la última con `effective_date` ≤ hoy
  en Caracas, a 6 decimales, como `helios_usd_per_unit`; null sin precio o sin
  tasa) y `helios_consultas_entra(precio_usd)` = más de 15 y como mucho 60.
- `helios_directorio_consultas() → table(…las columnas de
  helios_directorio(), en su orden…, consultation_price_usd numeric)` —
  **anon y authenticated**. Los publicados que entran en B, en el **mismo
  orden sorteado** de `helios_directorio()` (se filtra sin reordenar).
- `admin_directorio_ab(p_desde date, p_hasta date, p_excluir_otro boolean default false) → jsonb` —
  `is_platform_admin()` (`42501` si no). Días de Caracas, los dos incluidos;
  `22023` si `p_desde > p_hasta` o pasa de 366 días. Sin `p_hasta`, hoy; sin
  `p_desde`, los 7 días que acaban en `p_hasta`. Con `p_excluir_otro = true`
  descarta de `variantes`, `dias` y `medicos` las visitas y los clics cuya
  fuente sea `'otro'` o `'publicidad'` (`20261211225233`).
  ```
  { desde, hasta, excluir_otro,
    variantes: [ { variante: 'a', ruta: '/directorio', visitas, visitantes, clics,
                   visitantes_con_clic, interesados, convertidos },
                 { variante: 'b', ruta: '/consultas', … } ],
    dias: [ { dia, a: { visitantes, visitantes_con_clic, clics }, b: { … } } ],
    medicos: [ { merchant_id, medico, precio_cur, moneda, en_b,
                 clics_a, clics_b, interesados_b, convertidos_b } ],
    fuentes: [ { fuente, visitas_a, visitantes_a, clics_a,
                 visitas_b, visitantes_b, clics_b } ],
    excluidos: { visitas_equipo, clics_equipo, visitas_otro, clics_otro },
    visitas_desde }
  ```
  `visitantes`: `coalesce(visitor_id, id)` distintos de las visitas.
  `visitantes_con_clic`: los navegadores distintos con algún clic de esa
  variante en el rango **que además tienen una visita de esa variante** en el
  rango (en `dias`, ese mismo día; `20261109140000`): un clic sin navegador,
  o sin visita, no cuenta en la tasa. `dias`: todos
  los días del rango, también los vacíos. `interesados`: los de esa variante
  con `first_at` en el rango; `convertidos`, los de esos con orden
  (`helios_directorio_conversion`, §2.12). `medicos`: los que entran hoy en B
  y cualquiera con un clic o un interesado de B en el rango, el de más clics
  (A + B) primero; `medico` es el nombre de la tarjeta, `precio_cur` y
  `moneda` los de la tarjeta (`precio_cur` null si no tiene). `fuentes`:
  desglose completo por `source` (sin filtrar por `p_excluir_otro`) ordenado
  por visitantes totales. `excluidos`: las visitas y los clics de `equipo` y
  `clinica`, y además las de `otro` y `publicidad` (`visitas_otro`,
  `clics_otro`) en el rango. `visitas_desde`: el
  día de la primera visita apuntada (cualquier origen), o null.

Suite: `supabase/tests/directorio_ab_smoke.sql`.

### 2.18 El inbox de WhatsApp señala a los interesados del directorio (2026-11-09, 20261109160000)

Desde el 2026-11-09 el bot le pide día y hora al interesado del directorio y
el equipo sigue la conversación a mano en superadmin › WhatsApp
(`/admin/whatsapp?quien=directorio`, «Directorio»).

- `admin_whatsapp_inbox_contacts(p_wa_ids text[]) → jsonb` (de
  20261021230000) — `is_platform_admin()` (`42501` si no); `22023` con más de
  200 wa_id. La llama la Edge Function `whatsapp-inbox` con el JWT de quien
  pide, una vez por página del Inbox.
  ```
  { "<wa_id>": { tipo: 'medico',   nombre, rol, merchant_id, clinica,
                 interesado? }
             | { tipo: 'paciente', nombre, profile_id, interesado? }
             | { interesado } }        // ni médico ni paciente
  interesado = { medicos: [ { merchant_id, medico, variante, first_at, last_at } ] }
  ```
  Médico: un número del bot sin revocar de alguien activo como gerente o
  cajero (gana sobre paciente). Paciente: un perfil con ese teléfono o el de
  `whatsapp_contacts`. **Nuevo**: `interesado` si el teléfono está en
  `directory_leads`, de **cualquier variante**; `medicos`, uno por médico por
  el que escribió, el último mensaje primero; `medico` es el nombre de la
  tarjeta (`display_name` o `helios_doctor_name`), como en
  `admin_directorio_interesados`. Un wa_id que no es nada de esto no viene.
- Índice `directory_leads_phone_idx` (`phone_e164`).
- Edge Function `whatsapp-inbox`, `GET /chats?quien=medicos|pacientes|directorio`:
  `directorio` deja los chats que traen `interesado`. Un interesado que
  además es paciente (o médico) sale también en ese filtro. En la lista, el
  chat lleva la pastilla «Interesado · Dra. Ana Lara» («… y N más» si
  escribió por varios); en la cabecera, «Interesado en» con el enlace a cada
  clínica.

Suite: `supabase/tests/whatsapp_inbox_quien_smoke.sql` (casos 8 a 10).

### 2.19 Un médico en varias especialidades del directorio (2026-11-10, 20261110120000)

Hay médicos con dos especialidades (psiquiatra e internista; internista y
gastroenterólogo). En vez de una segunda tarjeta —que duplicaría su ficha
`/medico/<slug>`, partiría sus clics y la prueba A/B, y repetiría su WhatsApp—
la tarjeta suma otras especialidades.

- `directory_listings.other_specialty_keys text[] not null default '{}'`:
  hasta **tres** claves de `helios_directorio_especialidades()` además de
  `specialty_key`, sin `otra` (check). No tiene valor en la ficha de la
  clínica. La principal sigue siendo la del icono, la de las migas de la ficha
  y la de «Otros de la especialidad».
- `helios_directorio_fichas()`, `helios_directorio()`,
  `helios_directorio_medico(p_slug)` y `helios_directorio_consultas()`
  añaden al final `other_specialty_keys text[]`: en el orden en que se
  eligieron y **sin la principal** (si la principal pasa a ser una de ellas,
  no sale dos veces).
- `admin_directorio()` las trae en `listing.other_specialty_keys` (lista);
  `base.other_specialty_keys` es siempre `[]`.
- `admin_directorio_guardar` acepta `other_specialty_keys`: una lista (o
  null = vacía) que **reemplaza** la de hoy. Quita las repetidas y la
  principal; `22023` con una clave desconocida, con `otra`, con más de tres o
  si no es una lista. De paso (mismo cambio), una tarjeta nueva con precio y
  sin `consultation_currency` va en `USD`: antes la columna `not null` la
  rechazaba.

En el panel, el médico cuenta en el filtro de cada una de sus especialidades,
sale en su página `/directorio/<especialidad>` (y en el sitemap y
`llms.txt`), la búsqueda encuentra el nombre de cada una, la tarjeta dice
«Psiquiatría · Medicina interna» (sin repetir la que el texto ya nombra:
`especialidadDeTarjeta`) y el JSON-LD lleva un `medicalSpecialty` por cada
una con equivalente en schema.org. Las otras especialidades se añaden y se
quitan en el **perfil del médico** (Clínicas › ficha › Perfil › «Otras
especialidades»); la ficha de superadmin › Directorio solo las lee y enlaza a
ese perfil.

**(2026-11-25, 20261125100000) El capacitador las elige.** Dos RPC con
`helios_assert_puede_afiliar()` (super admin o capacitador; el operador no, `42501`):

- `admin_medico_especialidades(p_merchant_id uuid) → jsonb`:
  `{specialty_key, other_specialty_keys}` (la principal efectiva y las otras,
  sin la principal). `P0002` si la clínica no existe.
- `admin_medico_especialidades_guardar(p_merchant_id uuid, p_otras jsonb) → void`:
  reemplaza la lista y nada más de la tarjeta. Mismas reglas que
  `admin_directorio_guardar` (sin repetir, sin la principal, `22023` con una
  clave desconocida, `otra`, más de tres o algo que no sea una lista; `null`
  tampoco: la lista vacía va `[]`). Si el médico no tiene tarjeta, la crea
  **oculta** (no publica). Queda en `audit.admin_actions`
  (`directory.listing.update`).

Publicar, ocultar y los demás datos de la tarjeta siguen en
`admin_directorio_guardar`, solo del super admin.

**(2026-11-25, 20261125200000) Especialidades escritas a mano.** Para la
segunda especialidad que no está en la lista cerrada (hepatología pediátrica,
medicina del dolor):

- `directory_listings.other_specialty_names text[] not null default '{}'`:
  hasta **tres** textos de 2 a 60 caracteres, sin `<`, `>` ni caracteres de
  control (check, con `helios_directorio_nombres_validos`). No tienen filtro
  ni página propia: solo se leen en la tarjeta, detrás de las de la lista
  («Psiquiatría · Medicina interna · Hepatología pediátrica»), y la búsqueda
  del directorio las encuentra.
- `helios_directorio_fichas()`, `helios_directorio()`,
  `helios_directorio_medico()` y `helios_directorio_consultas()` añaden al
  final `other_specialty_names text[]`; `admin_directorio()` las trae en
  `listing.other_specialty_names` (y `base.other_specialty_names` es `[]`).
- `admin_medico_especialidades` devuelve también `other_specialty_names`.
  `admin_medico_especialidades_guardar(p_merchant_id, p_otras, p_nombres
  default null)`: `p_nombres` es una lista que **reemplaza** a la de hoy
  (limpia espacios y quita repetidas sin mayúsculas ni tildes); `null` no las
  toca, así una llamada de antes, con solo claves, sigue valiendo. `22023`
  con un texto fuera de 2–60 caracteres, con `<`/`>`, si no es una lista, o si
  entre claves y nombres pasan de **tres**.
- `admin_directorio_guardar` no cambia ni toca los nombres.
- Panel: la sección «Otras especialidades» del perfil tiene un campo «¿No está
  en la lista? Escríbela» (rechaza lo que ya está en la lista cerrada, la
  principal y las repetidas).

Suite: `supabase/tests/directorio_especialidades_smoke.sql`.

---

### 2.20 El rol cobranza (2026-11-18, 20261118120000 y 20261118120100)

Un quinto rol del equipo, `cobranza` (enum en 20261118120000): entra solo a
superadmin › Por cobrar (`/admin/cobranza`) y a la ficha de cada persona.

- `is_platform_admin()` lo deja fuera: no lee pagos, libro, clínicas ni
  bitácora.
- `helios_puede_cobrar() → boolean` (super admin, operador o cobranza, con el
  segundo factor si se exige) sustituye a `is_platform_admin()` en la guardia
  de las 13 RPC que lee esa pantalla: `admin_collections`,
  `admin_collection_case`, `admin_collection_promises`,
  `admin_collection_recovered`, `admin_collection_flow`,
  `admin_contact_effectiveness`, `admin_receivables_by_day`,
  `admin_deudores_de_la_semana`, `admin_perfil_de_morosos`,
  `admin_collection_templates`, `admin_user_contacts`,
  `admin_user_late_fees` y `admin_payment_destinations`. Los cuerpos no
  cambian.
- **(2026-11-18, 20261118130000)** Cobranza también lleva el caso: anota
  gestiones (`admin_log_contact`, con promesa y próxima acción) y abre la
  ficha de la persona (`helios_admin_user_detail_base`, `admin_user_blocks`,
  `admin_business_parameters`, `admin_level_config`), todas con
  `helios_puede_cobrar()`. Sigue sin tocar la cuenta (bloquear, nivel,
  condonar), los pagos ni el libro. Panel: la ficha `/admin/pacientes/$id`
  se abre sin la pestaña Historial; la lista de Personas, no.
- Panel: marco reducido (menú con Por cobrar; cualquier otra ruta de
  `/admin` lo lleva ahí). Se asigna en Ajustes › Equipo.

### 2.21 El médico cobra antes y con saldo a favor (2026-12-04, 20261204120000)

Dos cosas de Pagos a clínicas: pagarle a un médico una mitad que aún no
vence, y que una transferencia que no es exacta se compense sola en los pagos
siguientes. Regla en docs/REGLAS-DEL-NEGOCIO.md («El médico o centro»).

**Pagar antes.** `admin_report_merchant_payout` (super admin, MFA) tiene un
último parámetro nuevo:

```
admin_report_merchant_payout(p_merchant_id uuid, p_settlement_ids uuid[], p_method text,
  p_reference text default null, p_amount_ves numeric default null, p_fx_rate numeric default null,
  p_note text default null, p_amount_usd numeric default null, p_paid_on date default null,
  p_receipt_path text default null, p_adelantos jsonb default null) → jsonb
```

- `p_adelantos`: `[{ "charge_id": uuid, "due_date": "YYYY-MM-DD" }]`, las
  mitades «por vencer» que se pagan ya: las filas de
  `admin_merchant_upcoming_settlements` (`charge_id`, `due_date` =
  `settlement_due_date`). La RPC crea cada liquidación AHORA, igual que la
  crearía el cron ese día (mismo monto, `installment_id` null, `reason`
  `scheduled_installment`, `business_date` = `due_date` = la fecha de la
  mitad, `pending`) y la suma a `p_settlement_ids`. Por eso el cron no la
  repite y deja de salir en «por vencer», sin cambios en ninguno de los dos.
  Con una mitad pagada la orden ya no se revierte.
- Una mitad vale si es de una orden activa (`confirmed`) de `p_merchant_id`,
  de un paciente que no es de prueba, con política `scheduled`, alguna cuota
  de esa orden tiene ese `settlement_due_date`, la fecha es **hoy o
  posterior** y la liquidación aún no existe. Si no:
  `22023 'Esa mitad ya no está por vencer o no es de este médico'` (también
  si el elemento no se puede leer). `p_adelantos` que no sea lista:
  `22023 'Las mitades por adelantar van en una lista'`.
- `p_settlement_ids` puede ir null o vacío si hay adelantos; sin ninguno de
  los dos: `'Selecciona al menos una liquidación'`.
- El pago masivo (`admin_register_bulk_payout`) la sigue llamando igual
  (con nombres, sin adelantos). La firma de 10 argumentos se borró: las
  llamadas posicionales de 10 siguen valiendo.

**Pagar de más o de menos.** Se reparte como siempre, de la liquidación más
antigua a la más nueva (`due_date`, `id`).

- De menos: la última queda `partial` y el resto sigue pendiente (como antes).
- De más: ya no da error (se fue `'No puedes registrar % cuando lo marcado
  suma %'`). El sobrante queda como **saldo a favor del médico** en
  `merchant_payouts.saldo_usd` y se aplica solo (abajo), en el acto, a lo que
  el médico tenga abierto.
- Menos de un céntimo de más es redondeo, no saldo: se registra lo marcado.
- **Techo**: con sobrante, lo transferido no puede pasar de lo que Helios le
  debe al médico en total (`−ledger.account_balance` de su
  `merchant_payable`: todas sus órdenes activas, por vencer incluidas, menos
  lo ya transferido). Si no: `22023 'No puedes pagarle $X a este médico:
  Helios le debe $Y en total, contando lo que aún no toca'`. Frena el 5000
  escrito por 50. Un pago exacto o de menos no mira el techo.
- Bolívares calculados (sin `p_amount_ves`, Pago Móvil o transferencia): las
  partes por moneda como siempre + `round(sobrante × tasa del dólar del día
  del pago, 2)` (la escrita en `p_fx_rate` si todo lo marcado es en dólares).
  Sin tasa del dólar ese día y con sobrante: `22023 'No hay tasa BCV del dólar
  de ese día: cárgala en Ajustes › Tasa BCV'`.
- El libro no cambia: debe `merchant_payable` / haber `cash` por todo lo
  transferido. El acreedor del médico se abonó entero al confirmar la orden,
  así que el sobrante adelanta lo que ya se le debe. Ninguna restricción
  impide que `merchant_payable` quede deudor si se le pagara más que todo.
- Bitácora `merchant.payout` + `saldo_usd` (el sobrante), `saldo_restante_usd`
  y `adelantos`.

Devuelve (las de antes, más las nuevas al final):

```
{ ok, payout_id, amount_usd, pending_usd, settlements, consultas_usd, comisiones_usd,
  amount_ves, fx_rate, amount_eur, fx_rate_eur, paid_on,
  excedente_usd,            -- lo transferido que no cubrió nada de lo marcado
  saldo_usd,                -- el saldo a favor total del médico tras aplicarlo
  saldo_transferencia_usd,  -- lo que de ESTA transferencia sigue a favor
  adelantadas,       -- cuántas mitades se adelantaron
  adelantos }        -- [{ charge_id, due_date, settlement_id }]
```

`settlements` cuenta lo marcado más lo adelantado. `consultas_usd` /
`comisiones_usd` ya incluyen lo que el sobrante cubrió en el acto.

**El saldo a favor.**

- Columnas: `merchant_payouts.saldo_usd numeric(18,4) not null default 0`
  (`0 ≤ saldo_usd ≤ amount_usd`; siempre `consultas_usd + comisiones_usd +
  saldo_usd = amount_usd`). `merchant_payout_items.del_saldo boolean` (la
  parte se pagó con el sobrante) y `created_at timestamptz`.
- Interna `helios_aplicar_saldo_a_favor(p_merchant_id uuid) → numeric`
  (sin permiso para la API): las transferencias del médico con saldo (por
  `paid_on`, `created_at`) cubren sus liquidaciones `pending`/`partial` de la
  más antigua a la más nueva, con la misma regla de `amount_cur` que el
  reparto (lo que falta si la salda, la proporción si no). Cada parte es un
  item `del_saldo` de la transferencia ORIGINAL; se recalculan su `saldo_usd`,
  `consultas_usd` y `comisiones_usd`. Devuelve el saldo que le queda al médico.
  Candado por médico (el mismo que el registro del pago). La comisión del
  personal solo se cubre en su día (`due_date <= hoy`): nace al confirmar la
  orden y, pagada ese mismo día, la orden ya no se podría revertir. Una
  liquidación que otro tiene bloqueada (un pago masivo en curso) se salta
  (`skip locked`), y el trigger no espera el candado del médico
  (`pg_try_advisory_xact_lock`): ese saldo se aplica en la próxima vez.
- Se aplica: al final de `admin_report_merchant_payout` y, con el constraint
  trigger diferido `settlements_aplica_el_saldo` (`after insert on
  settlements`, al final de la transacción), cada vez que nace una
  liquidación del médico (la mitad del cron, la comisión del personal, un
  adelanto). Si falla, queda un WARNING y no se tumba nada. Así «Toca pagar»,
  el archivo del banco y la previsión ya muestran lo que falta descontado.
- Interna `helios_crear_mitad_del_medico(p_charge_id uuid, p_due_date date) →
  uuid`: la regla del monto de la mitad, que usan el cron
  (`run_scheduled_settlements_batch`, igual que antes; `created` ya no cuenta
  la de un paciente de prueba) y el adelanto. Candado por orden.
- `admin_merchant_saldo_a_favor(p_merchant_id uuid) → jsonb` (solo el equipo,
  `is_platform_admin()`, si no `42501 'No autorizado'`):
  `{ saldo_usd, transferencias: [{ payout_id, paid_on, amount_usd, saldo_usd }] }`,
  solo las que tienen saldo, de la más vieja a la más nueva.
- Lecturas: `admin_merchant_payouts` añade `saldo_usd`; `admin_payout_detail`
  añade `saldo_usd` y, en cada item, `del_saldo`.
- El correo a la clínica (`pago_a_clinica`) añade «un adelanto de sus próximos
  pagos ($X)» cuando la transferencia deja saldo.

### 2.22 Métricas › Momentos (2026-12-10, 20261210170732)

Compara las cohortes por momento de la política de pagos del paciente
(porcentaje de inicial y plazo entre cuotas), clasificando cada orden
confirmada por sus reglas reales (`charges.down_payment_pct` y el plazo
`min(installments.due_date) - charges.business_date` de su cuota 1), para
comparar en igualdad de condiciones el estado de las cuotas, el impago tras la
gracia y las curvas de cobro.

`admin_metricas_momentos(p_merchant_id uuid default null) → jsonb`

Solo personal de Helios (`is_platform_admin()`, si no `42501`). Devuelve:

- `hoy`, `gracia_dias` (`helios_on_time_grace_days`), `gracia_impago_dias`
  (`helios_late_fee_grace_days`), `dias_tarde` (30), `local` (`p_merchant_id`)
- `momentos`: lista ordenada cronológicamente (`desde` ascendente):
  - `clave` (`ini_<pct>_d_<dias>`), `inicial_pct`, `intervalo_dias`,
    `es_actual`, `desde`, `hasta`, `consumos`, `financed_usd`, `personas`
  - `inicial`: `{ cuotas, personas, payable_usd, financed_usd, fee_usd }` de la
    cuota 0 ya pagada (separada para no distorsionar la comparación de cuotas)
  - `a_cobrar` y `cuotas` (1 y 2): misma forma que `admin_metricas_cohortes`
  - `impago`: `{ cuota_1, cuota_2 }` con los mismos campos que
    `admin_first_payment_default` (incluyendo `previous_paid` en `cuota_2`)
  - `curvas`: cuota 1 y cuota 2 con días `−6 … +14` (`dia`, `cobrado_pct`,
    `cerrado`, `cuotas_cerradas`, `cuotas_totales`), midiendo cada día sobre las
    cuotas que ya lo cerraron (`due_date + dia < hoy`)

## 3. Parámetros nuevos (`business_parameters`)

| key | valor inicial | uso |
|---|---|---|
| `min_charge_usd` | 10 | monto mínimo por financiamiento |
| `staff_commission_usd` | 0.50 | comisión por financiamiento confirmado |
| `eligibility_lookups_per_staff_day` | 60 | consultas de cédula por usuario y día |
| `payment_four_eyes` | 0 | 1 = quien registra un pago no lo aprueba |
| `receipt_resends_per_day` | 3 | reenvíos del comprobante por día |
| `alert_charges_per_merchant_day` | 10 | alerta `rafaga_de_altas` |
| `alert_new_patients_per_merchant_day` | 8 | alerta `rafaga_de_pacientes_nuevos` |
| `alert_staff_share_pct` | 80 | alerta `secretaria_concentrada` |
| `alert_fpd_merchant_pct` / `alert_fpd_min_cases` | 25 / 5 | alerta `impago_primera_cuota_clinica` |
| `alert_merchant_exposure_usd` | 3000 | alerta `exposicion_clinica` |
| `alert_first_charge_limit_pct` | 90 | alerta `cupo_al_limite_al_estrenar` |
| `alert_staff_share_min_charges` | 5 | mínimo de la semana para `secretaria_concentrada` (20261004000400) |
| `patient_confirmation_required` | 0 | 1 = la orden espera el "Sí" del paciente (§1.3.1). Se pasa a 1 cuando Meta apruebe la plantilla |
| `patient_confirmation_minutes` | 120 | plazo de la orden pendiente |
| `confirmation_resends_per_day` | 3 | reenvíos de la confirmación por orden y día |
| `staff_pin_max_attempts` | 5 | sin uso desde 20261013000200 (el bot ya no pide PIN) |
| `bot_session_minutes` | 30 | inactividad que reinicia la conversación del bot |

Sembrados en 20261002000100 con vigencia desde 2026-09-30 (más una fila de
`late_fee_usd` = 2 en dólares). Lectores (`stable security definer`, para
`authenticated`): `helios_min_charge_usd()`, `helios_staff_commission_usd()`,
`helios_eligibility_lookups_per_staff_day()`, `helios_payment_four_eyes()`
(boolean), `helios_receipt_resends_per_day()`. Los `alert_*` se leen con
`helios_parameter('alert_…', fallback)`, que los oculta a quien no es del
equipo si se llaman directo desde la API. La regla del monto vive en
`helios_assert_charge_amount(p_base numeric)` (22023 «El monto mínimo es $10»,
«El monto admite como mucho 2 decimales»).

## 4. Plantillas de mensajes (`notification_templates`)

| key | canal | cuándo |
|---|---|---|
| `confirmar_financiamiento` | whatsapp (plantilla de Meta `helios_confirmar_financiamiento`) | al crear la orden pendiente y al reenviarla (2026-10-05) |
| `comprobante_financiamiento` | email | al confirmar (y al reenviar) |
| `bienvenida` | whatsapp_manual → **whatsapp** (2026-10-05) | al confirmar; con la confirmación del paciente sale sola como texto libre y solo cae a la cola manual si la API falla |
| `cuota_manana` | whatsapp_manual + email | víspera, 19:00 |
| `cuota_hoy` | whatsapp_manual | día del vencimiento, 08:00 |
| `cuota_vencida_d1` | whatsapp_manual | +1 día |
| `cargo_por_atraso_d4` | whatsapp_manual | +4 días |
| `pago_recibido` / `pago_rechazado` | whatsapp_manual | al conciliar o rechazar |
| `cuenta_congelada` | whatsapp_manual | al pasar a `frozen` |

Despacho (20261004000100/000200): crons `helios_aviso_cuota_manana` (19:00),
`helios_aviso_cuota_hoy` (08:00), `helios_aviso_cuota_vencida_d1` (08:05) y
`helios_aviso_cargo_por_atraso_d4` (10:30, detrás de la mora y solo con el cargo
ya cobrado), hora de Caracas, editables con `admin_set_notification_schedule`;
+7 días = Cobranza, sin mensaje. Un aviso por paciente y fecha de vencimiento;
un pago registrado o conciliado cancela los pendientes de esa fecha. Correo:
`helios_email_dispatch` (cada minuto) y `helios_email_status` (cada 15 min).

Variables disponibles:
- del paciente: `{nombre}`;
- del financiamiento: `{clinica}`, `{orden}`, `{monto_cuota}`, `{fecha}`, `{cuotas}`;
- de configuración: `{whatsapp_helios}`, `{cuentas_de_cobro}`;
- `{tasa_bcv}` y `{monto_bs}` (a la tasa del día).

Implementado en 20261002000700 (cimientos; el despacho es de H6/H7):

- `notification_templates.channels text[]` (`email`, `whatsapp_manual`; `app`
  = las de Ronda, **apagadas**), `default_html`/`html` para el correo y `type`
  opcional. Las nueve claves de arriba ya están sembradas con texto por
  defecto.
- Cola `outbound_messages` (lectura: solo el equipo). Se llena con
  `helios_enqueue_message(p_template_key, p_profile_id, p_charge_id, p_channel,
  p_vars jsonb default '{}', p_due_date date default null, p_dedupe_key text
  default null) → uuid` y `helios_enqueue_charge_receipt(p_charge_id) → uuid`.
  **Internas** (sin permiso para la API): las llaman `create_patient_charge`,
  `staff_resend_receipt`, `admin_resend_receipt` y los avisos.
- Variables que siempre están (las pone la base, el llamador puede pisarlas):
  `{nombre}`, `{whatsapp_helios}`, `{whatsapp_link}`, `{cuentas_de_cobro}`,
  `{cuentas_de_cobro_html}`, `{soporte_email}`, `{soporte_horario}`,
  `{tasa_bcv}`, `{cargo_atraso}`, `{dias_gracia}`, `{dias_suspension}`,
  `{dias_expulsion}`. Sin WhatsApp o sin cuentas configurados llevan un texto
  de reserva. Las demás las pasa el llamador (`{clinica}`, `{orden}`,
  `{cuotas}`, `{monto_cuota}`, `{fecha}`, `{monto}`, `{motivo}`…; la lista
  exacta por plantilla está en `notification_templates.variables`). Si falta
  una, `22023` y no se encola.

### 4.1 Cambios del 2026-10-05

Implementado en 20261005000300 (canal, plantillas, bienvenida) y
20261005000400 (despacho) y 20261005000600 (bot: avisos al médico y
`recipient_staff_id`).

- `notification_templates.channels` admite `whatsapp` (automático por la
  API). Columnas nuevas: `wa_template_name` (nombre aprobado en Meta; null =
  solo texto libre), `wa_template_lang` (`es`), `wa_template_params text[]`
  (las variables de `{{1}}`, `{{2}}`… en orden) y `wa_buttons jsonb`
  (`[{id, title}]`, botones de respuesta rápida; el `id` admite variables,
  p. ej. `confirmar:{charge_id}`, y es lo que vuelve en el webhook).
- Al encolar un mensaje `whatsapp`, `outbound_messages.wa_template` guarda la
  plantilla ya resuelta (`{name, language, params[], buttons[{id, title}]}`),
  con las variables aplanadas a una línea. Toda plantilla recibe además la
  variable `{charge_id}`.
- `confirmar_financiamiento`: `wa_template_name = 'helios_confirmar_financiamiento'`,
  `wa_template_params = {nombre, clinica, monto_consulta, cargo_servicio, iva_cargo_servicio, cuotas_linea}`
  (`{cargo_servicio}` = `consumer_fee_usd`, `{iva_cargo_servicio}` = `consumer_fee_vat_usd`).
  `{cuotas_linea}` es el plan en una sola línea («$61.60 el 12/10 y $61.60 el
  19/10»), porque Meta no admite saltos de línea en una variable. El texto
  completo está en docs/00 §15.5.
- `bienvenida` pasa a `{whatsapp}` y se encola al **confirmar** (el "Sí"). Va
  como texto libre: la respuesta del paciente abrió la ventana de 24 h. Texto
  nuevo por defecto:

  ```text
  ¡Listo, {nombre}! Tu financiamiento #{orden} en {clinica} está confirmado.

  Tus cuotas:
  {cuotas}

  Para pagar (en bolívares, a la tasa BCV del día del pago):
  {cuentas_de_cobro}

  Cuando pagues, envíanos el comprobante por este chat. También te mandamos todos los detalles a tu correo.
  ```
- Avisos a quien registró la orden, **desde el panel o desde el bot**, si
  tiene número del bot (20261013000300; antes solo las del bot): aceptada,
  rechazada y vencida (§5.4). Con su ventana de 24 h abierta, texto libre
  (plantilla interna `bot_respuesta` = `{texto}`). Con la ventana cerrada,
  solo «aceptó», con la plantilla de Meta de `aviso_al_medico` ({{1}}
  paciente, {{2}} orden, {{3}} consulta) cuando tenga `wa_template_name`; si
  no, se omite y el resultado queda en el panel.
- En WhatsApp, `outbound_messages` usa las columnas del correo: `provider_id`
  = el id del mensaje (wamid), `last_event` = `sent` | `delivered` | `read` |
  `failed` y `last_error`. Un mensaje que la API no puede mandar pero una
  persona sí pasa a `channel = 'whatsapp_manual'` («Avisos de hoy») con el
  motivo en `last_error`. `recipient_staff_id` (y `profile_id` null) cuando el
  destinatario es una persona del personal en lugar de un paciente; las
  lecturas de «Avisos de hoy» no los muestran.

---

## 5. WhatsApp: webhook y bot (2026-10-05)

Todas son **solo para `service_role`** (`revoke … from public, anon,
authenticated`): las llama la Edge Function `whatsapp-webhook` o `pg_cron`,
nunca el panel. Son `security definer` con `set search_path` como el resto.
Las del webhook **no lanzan** errores de negocio: devuelven
`{ok: false, reason}` para que un reintento de 360dialog no se repita en bucle.

### 5.1 Tablas nuevas

| Tabla | Para qué |
|---|---|
| `whatsapp_inbound` | Cada evento recibido, crudo (`wa_message_id` único) |
| `whatsapp_contacts` | Por número: `last_inbound_at` (la ventana de 24 h), `profile_id` / `staff_user_id` si se conoce |
| `whatsapp_sessions` | Estado de la conversación del bot por número (`state`, `data jsonb`, `updated_at`). La Edge Function la lee y la escribe directamente |
| `staff_whatsapp_numbers` | Número → persona y clínica (§2.7) |

`charges` gana `channel` (`panel` | `whatsapp`), `answered_at` y
`answer_wa_message_id` (la prueba del "Sí").

### 5.2 Del webhook

- `helios_whatsapp_inbound(p_message_id text, p_from text, p_type text, p_payload jsonb) → jsonb`.
  Guarda el evento (si ya estaba: `{duplicate: true}` y no se hace nada más),
  actualiza `whatsapp_contacts` y devuelve lo que hace falta para enrutar:
  `{duplicate, staff: {user_id, staff_name, merchant_id, merchant_name, role} | null,
  pending_charge_id: uuid | null}` (la única orden `pending` vigente cuyo
  paciente tiene ese teléfono registrado).
- `helios_patient_decision(p_charge_id uuid, p_decision text, p_from_phone text, p_wa_message_id text) → jsonb`.
  `p_decision` ∈ `si` | `no`. Comprueba que `p_from_phone` sea el teléfono
  registrado del paciente y que la orden siga `pending` y sin vencer. **Sí**:
  revalida y confirma (§5.1 del plan): asiento, cuotas, comisión, comprobante,
  bienvenida y aviso al médico. **No**: `declined`. Idempotente por
  `p_wa_message_id`. Devuelve
  `{ok, status: confirmed|declined, order_number}` o
  `{ok: false, reason: no_pendiente|vencida|otro_telefono|no_disponible}`. En
  `no_disponible` (la revalidación falló) la orden queda `declined`, al paciente
  no se le dice el motivo y la clínica ve el texto neutro de siempre.
  **Desde el 2026-11-02** (docs/00 §15.11): un «Sí» de un paciente sin foto de
  su cédula no confirma. Devuelve `{ok: true, status: 'pending', reason:
  'pide_cedula'}`, anota `charges.id_photo_requested_at` y le pide la foto. La
  respuesta no se anota: la orden sigue pendiente, con su plazo.
- `helios_patient_id_photo(p_from_phone text, p_wa_message_id text, p_media_id text, p_mime text) → jsonb`
  (2026-11-02; solo `service_role`). Una imagen o un documento. Si ese teléfono
  tiene una orden que espera la foto (pendiente, o vencida sin respuesta y sin
  foto en el perfil; pedida hace menos de 24 h), la anota en
  `patient_id_photos`, la deja en el perfil y llama a `helios_patient_decision`
  con `si`: devuelve lo mismo más `{handled: true, id_photo_id}`, y si quedó
  confirmada encola el acuse antes que la bienvenida. Un archivo que no es
  imagen ni PDF: `{handled: true, reason: 'formato'}` y se le vuelve a pedir.
  Si no se esperaba: `{handled: false, reason: 'no_esperada'}` y el webhook
  sigue como antes. Un reintento: `{handled: true, duplicate: true}`.
- El lector (`service_role`): `lector_cedula_tomar(p_limit)` →
  `[{id, media_id, mime, ruta, guardada}]`, `lector_cedula_guardada(p_id) → boolean`
  (false: el reinicio de la capacitación borró esa foto),
  `lector_cedula_leida(p_id, p_extraction, p_model, p_usage) → status` y
  `lector_cedula_fallo(p_id, p_error) → status` (tres intentos).
  `lector_cedula_por_borrar(p_limit)` → `[{id, ruta}]` y
  `lector_cedula_borrada(p_ids)`: los archivos que dejó el reinicio de la
  capacitación (20261104120000), que se borran con la API de Storage.
  `helios_lector_despertar()` mira también estas colas.
- `helios_whatsapp_status(p_wa_message_id text, p_status text, p_error jsonb default null, p_at timestamptz default null) → boolean`
  (implementado en 20261005000400). Solo avanza (sent < delivered < read); un
  `failed` deja el mensaje `fallido` con el motivo. Devuelve si encontró el
  mensaje.
- `helios_whatsapp_text(p_to text, p_text text, p_staff_user_id uuid default null) → uuid`.
  Encola un texto libre para la conversación del bot y lo despacha al momento.
  Si la ventana del número está cerrada, `22023`.

### 5.3 Crons

Implementados en 20261005000300 (vencer) y 20261005000400 (despacho, con
`helios_dispatch_whatsapp_batch(p_limit)` y la costura de red
`helios_d360_request`). Un teléfono sin WhatsApp (131026) deja el mensaje
`fallido`; lo demás que la API no puede mandar va a la cola manual.

- `helios_whatsapp_dispatch()`: cada 10 s. Ventana abierta → texto; cerrada →
  plantilla; sin plantilla o tras 3 fallos → `whatsapp_manual`. Sin
  `d360_api_key` en Vault no llama a nadie y todo cae a la cola manual.
- `helios_expire_pending_charges()`: cada minuto. `pending` con
  `expires_at < now()` → `expired`, libera la reserva, cancela la plantilla si
  aún no salió y encola `orden_vencida` al médico si la registró por WhatsApp.

### 5.4 Del bot

Implementado en 20261005000600; la conversación vive en
`supabase/functions/whatsapp-webhook/bot.ts`.

Cada `bot_*` resuelve `p_phone` en `staff_whatsapp_numbers` (activo y con
la persona aún activa en esa clínica; si no, `42501` "Este número no está
registrado en Helios"). Después fija `request.jwt.claims` y
`request.jwt.claim.sub` en la transacción (`sub` = la persona, `role` =
`authenticated`) y `helios.canal` = `whatsapp`, y llama a la RPC del panel, así
que **devuelven y fallan exactamente igual que en el panel** (mismos errcode y
textos). Bitácora con `canal = whatsapp`.

| RPC | Equivale a | Nota |
|---|---|---|
| `bot_patient_eligibility(p_phone, p_document)` | `helios_patient_eligibility` | `p_merchant_id` sale del número |
| `bot_check_patient(p_phone, p_patient jsonb) → jsonb` | `helios_patient_field`, campo por campo | (20261016000100) Lo que la base rechazaría, `{campo: motivo}`; vacío si todo vale. No escribe. El bot la llama al recibir los datos y otra vez si el registro falla, y pide solo lo que esté mal |
| `bot_preview_charge(p_phone, p_document, p_amount_usd)` | `preview_patient_charge` | |
| `bot_create_charge(p_phone, p_patient jsonb, p_amount, p_concept, p_beneficiary_name, p_idempotency_key, p_currency default 'USD')` | `create_patient_charge` | **Sin PIN** desde 20261013000200 (Javier, 2026-10-13): basta el número registrado; la orden no es deuda hasta el "Sí" del paciente. Devuelve `{ok: true, charge}`; los errores de negocio lanzan como en el panel. Sede: la del `cajero` o la principal del `gerente`. `charges.channel = 'whatsapp'` |
| `bot_recent_charges(p_phone, p_limit int default 10)` | `merchant_transactions` | Las de los últimos 30 días con su `status`; el `cajero` ve las suyas |
| `bot_resend_confirmation(p_phone, p_charge_id)` | `staff_resend_confirmation` | |
| `bot_resend_receipt(p_phone, p_charge_id)` | `staff_resend_receipt` | |
| `bot_charge_by_order(p_phone, p_order_number bigint)` | `helios_charge_for_staff` | La orden de esa clínica por su número (para «reenviar 1042»); si no, `P0002` |
| `bot_session(p_phone) → jsonb` / `bot_session_save(p_phone, p_state, p_data)` | — | El paso de la conversación; `{state, data, nueva}`. Pasados `bot_session_minutes` (30) sin actividad, `nueva` |

Las respuestas del bot y los avisos al médico salen con
`helios_whatsapp_text(p_to, p_text, p_staff_user_id, p_buttons jsonb default '[]') → uuid`
(hasta 3 botones `{id, title}`; solo con la ventana de 24 h abierta). El
médico que registró la orden (por WhatsApp o en el panel, si tiene número del
bot) recibe `✅ … aceptó`, `❌ … no aceptó` o `⌛ … venció`
(`helios_notify_staff_of_charge`); con la ventana cerrada, solo «aceptó» y
con la plantilla `aviso_al_medico` (§4.1). El webhook llama a
`helios_dispatch_whatsapp_batch` al terminar cada evento para que salga ya.

`p_idempotency_key` del bot = `wa:<id del mensaje que confirmó la orden>`: si
360dialog reintenta el webhook, no se crea otra orden.

### 5.5 El bot del paciente (2026-10-06)

Implementado en 20261006000100; la conversación vive en
`supabase/functions/whatsapp-webhook/paciente.ts` (docs/00 §15.6). Solo para
`service_role`.

| RPC | Para qué |
|---|---|
| `bot_paciente_contexto(p_phone) → jsonb` | `{perfiles: [{id, nombre, documento, documento_enmascarado}], elegido, estado, humano, menu_reciente}`: los pacientes con ese teléfono, a quién identificó por su cédula, si espera la cédula, si lo atiende una persona y si vio el menú en las últimas 2 h |
| `bot_paciente_guardar(p_phone, p_menu, p_humano_horas, p_estado, p_profile_id) → void` | Solo cambia lo que viene. `p_humano_horas` 0 despierta al bot; `p_estado` '' lo limpia |
| `bot_paciente_resumen(p_profile_id) → jsonb` | `{nombre, financiamientos: [{orden, clinica, consulta, cuotas: [{sequence, due_date, monto, cargo_atraso, vencida}]}], tasa_bcv, cuentas_de_cobro, pago_en_revision}`. Montos con el cargo por servicio: es para el paciente |
| `helios_whatsapp_patient_text(p_to, p_text, p_profile_id default null, p_buttons default '[]') → uuid` | Encola la respuesta (plantilla interna `bot_paciente`); `p_profile_id` null para quien escribe sin ser paciente. Solo con la ventana de 24 h abierta |

`whatsapp_contacts` gana `bot_menu_at`, `human_until`, `patient_profile_id`
y `patient_state`.

### 5.6 Los mensajes y los montos (2026-10-06, completa §4)

- `helios_money_text` escribe al estilo venezolano: «100», «1,92»,
  «1.250,50» (sin «,00» si es entero). Lo usan WhatsApp, el correo y los
  textos de error. `helios_pct_text(numeric)`: «20», «12,5».
- `confirmar_financiamiento`: texto nuevo con el **total con el cargo por
  servicio** (al paciente sí, decisión del 2026-10-06; a la clínica nunca).
  Variables nuevas: `servicio_pct`, `iva_pct`, `total`, `cuotas_monto`
  («$56,96», o «$56,97 y $56,96» si difieren en un céntimo) y
  `cuotas_fechas` («12/10 y 19/10»). Botones «Sí» / «No». La plantilla de
  Meta sigue siendo la v1 (6 variables) hasta que se apruebe la v2 (docs/00
  §15.5.1).
- `bienvenida`: texto nuevo («🩺 ¡Listo, {nombre}! Tu financiamiento #{orden}
  ya está activo…»); `{cuotas}` llega como «* $56,96 — 12/10/2026», una línea
  por cuota.

## 7. La consulta se cobra en dólares o en euros (2026-10-07)

Migraciones `20261007000100`–`000600`. Decisión de Javier: el médico elige la
moneda en el paso del monto; **una orden en euros queda en euros** (el
paciente paga cada cuota en Bs a la tasa BCV del euro del día en que paga; a
la clínica se le paga en Bs a la tasa del euro). El libro, el límite, el
mínimo, la mora, las métricas y el superadmin siguen en **dólares**: las
columnas `_usd` son dólares, literalmente; los montos en la moneda de la orden
van en columnas `_cur`.

### 7.1 Tasas

- `exchange_rates`: serie `BCV` (dólar) y `BCV_EUR` (euro). `fx_rate_sources.series`
  y `fx_rate_syncs.series` dicen de cuál es cada espejo e intento.
- `sync_fx_rate(p_effective_date, p_force)` trae las dos; devuelve la del dólar
  con la del euro en `eur`. El cuerpo vive en `helios_sync_fx_series(serie, …)`.
- `fx_rate_status(p_source)` acepta `BCV` o `BCV_EUR`.
- `admin_set_fx_rate(p_rate, p_effective_date, p_note, p_currency default 'USD')`.
- `admin_fx_rate_history(p_limit, p_currency default 'USD')`.
- `helios_fx_today() → { business_date, usd: {rate, effective_date}, eur: {…}, usd_per_eur }`
  (cualquiera con sesión).
- Internas: `helios_fx_series`, `helios_fx_rate(moneda, día)` (Bs por unidad),
  `helios_usd_per_unit(moneda, día)` (tasa cruzada, 6 decimales).

### 7.2 Registrar

- `preview_patient_charge(p_merchant_id, p_document, p_amount, p_currency)` y
  `create_patient_charge(p_merchant_id, p_branch_id, p_patient, p_amount, p_concept,
  p_beneficiary_name, p_idempotency_key, p_currency)`: `p_amount` en la moneda
  elegida (antes `p_amount_usd`). El mínimo (`min_charge_usd`) y el cupo se
  miden en dólares con la tasa cruzada de hoy y se dicen en la moneda
  («El monto mínimo es €8,89», «El monto supera lo disponible (€133,33).»).
- La vista previa añade `currency`, `fx_usd_per_unit`, `tasa_bcv` (Bs por unidad),
  `base_cur`, `consumer_fee_cur`, `consumer_fee_vat_cur`, `disponible_cur`,
  `limite_cur` e `installments[].{amount_cur, financed_cur, amount_ves}`. Sigue
  sin ningún total con la comisión.
- `helios_charge_for_staff` añade `currency`, `merchant_sale_cur`, `tasa_bcv`,
  `breakdown.{base_cur, consumer_fee_cur, consumer_fee_vat_cur}` e
  `installments[].{amount_cur, amount_ves}`.
- `bot_preview_charge(p_phone, p_document, p_amount, p_currency)` y
  `bot_create_charge(…, p_amount, …, p_currency)`; `bot_patient_eligibility`
  añade `usd_per_eur`.
- `staff_resend_confirmation` al reabrir una orden vencida la vuelve a pasar a
  dólares con la tasa de ese día (los euros no cambian).

### 7.3 Columnas

- `charges`: `currency` ('USD'|'EUR'), `fx_usd_per_unit` (1 en dólares),
  `base_cur`, `consumer_fee_cur`, `consumer_fee_vat_cur`, `amount_cur`,
  `merchant_net_cur`. En una orden en dólares un trigger copia `_usd` → `_cur`.
- `installments`: `amount_cur`, `financed_cur` (trigger al insertar: la mitad de
  `amount_cur` en la primera, el resto en la segunda).
- `settlements`: `currency`, `amount_cur`, `paid_cur` (trigger al insertar: la
  consulta en la moneda de la orden; la comisión del personal en dólares).
- `merchant_payout_items`: `currency`, `amount_cur`. `merchant_payouts`:
  `amount_eur`, `fx_rate_eur`.
- `payment_quotes`: `amount_eur`, `fx_rate_eur`. `payment_quote_items`:
  `currency`, `amount_cur`.

### 7.4 Pagos

- El paciente **solo paga en bolívares**: `admin_register_payment` y
  `report_payment` aceptan `pago_movil` | `transferencia` (banco, referencia y
  Bs obligatorios); `admin_set_payment_destination` ya no acepta Zelle (las de
  Zelle se apagaron); `helios_payment_accounts_text` solo lista las de bolívares.
- `helios_quote_installments`: lo de dólares (cuotas en dólares + cargos por
  atraso) a la tasa del dólar y lo de euros a la del euro. `admin_register_payment`
  recotiza con las tasas del día del pago (`helios_reprice_quote`).
- `admin_payment_preview(p_user, p_installment_ids, p_paid_on) → { paid_on,
  installments_usd, late_fee_usd, amount_usd, amount_eur, amount_usd_part,
  fx_rate, fx_rate_eur, amount_ves }` (solo el equipo).
- `admin_report_merchant_payout`: sin Bs ni tasa, los calcula por moneda con la
  tasa BCV de cada una del día del pago; una tasa escrita vale solo si lo
  marcado es de una sola moneda. Devuelve `amount_eur`, `fx_rate_eur`.
  **(2026-12-04)** Puede ser de más (el sobrante es saldo a favor, sumado en
  Bs a la tasa del dólar) y adelantar mitades por vencer: ver §2.21.
- Lecturas con moneda: `admin_merchant_settlements` (`currency`, `amount_cur`,
  `paid_cur`, `pending_cur`, `pending_ves_hoy`), `admin_merchant_payouts` y
  `admin_payout_detail` (`amount_eur`, `fx_rate_eur`, items `currency`,
  `applied_cur`), `admin_charge_detail` (`currency`, `fx_usd_per_unit`, `*_cur`),
  `admin_user_detail` (cuotas y órdenes con `currency` y `*_cur`),
  `merchant_transactions` (+ `currency`, `merchant_sale_cur`),
  `merchant_charge_detail` (`currency`, `*_cur`, payouts por moneda).
- 20261026235000 (la moneda y la tasa en el superadmin): `admin_charges`
  añade al final `currency`, `fx_usd_per_unit`, `amount_cur`, `financed_cur`.
  `admin_merchant_settlements` y `admin_merchant_upcoming_settlements`
  añaden `tasa_hoy` (Bs por unidad de su moneda, hoy), `cuotas`,
  `cuotas_pagadas`, `paciente_pago_el`, `paciente_tasa` (la de la
  cotización del pago: la del euro en una orden en euros; null en la
  comisión del personal) y, solo la primera, `pagado_el` / `pagado_tasa` (la
  transferencia a la clínica). `admin_merchant_payables` añade `monedas`
  (`text[]`, dólares primero) y `next_run_eur`. Interna:
  `helios_cuota_pagada(charge, due_date)`. **(2026-11-06)** Ese `due_date` es
  el día de devengo de la mitad (`settlement_due_date`), no el vencimiento de
  la cuota; en `admin_merchant_upcoming_settlements`, `due_date` y `run_date`
  son los de la mitad.
- 20261027000000: `helios_admin_payment_item` (lo que devuelven
  `admin_payment_queue` y `admin_payment_report`) añade `monedas` (dólares
  primero; los cargos por atraso cuentan como dólares), `fx_rate_eur`,
  `amount_eur`, `usd_part_usd` y `eur_part_usd`; cada compra, `currency`, y
  cada cuota, `quoted_cur`.

### 7.5 Mensajes

- Las variables de dinero traen su símbolo («€56,96», «$2»); las plantillas
  ya no llevan «$» delante. `monto_cuota` de los avisos y `monto` de
  `pago_recibido` llevan además los Bs: «€56,96 (Bs 51.264,00)». Variables
  nuevas: `total_bs`, `moneda` («dólar» | «euro», por defecto «dólar»).
- `bot_paciente_resumen`: cada orden con `moneda`, la consulta y las cuotas en
  ella (el cargo por atraso en dólares), y `tasa_bcv` + `tasa_bcv_eur`.

## 8. El archivo de pago masivo del banco (2026-10-14)

A las clínicas se les paga con el «pago masivo a proveedores» del banco: un
.xlsm (la plantilla del banco, con su macro, en
`panel/public/plantillas/pago-masivo.xlsm`) con una transferencia
por fila en la hoja «Validar Datos». Lo arma el superadmin desde «Pagos a
clínicas» → «Por pagar» → «Archivo del banco», que sustituye al CSV.

- `admin_bulk_payout_sheet() → jsonb` (solo el equipo, solo lee):
  `{ today_date, fx_rate_usd, fx_rate_eur, debit_account, merchants[] }`.
  `debit_account` es la primera cuenta de cobro activa de transferencia
  (`{bank_name, holder_name, rif, account_number}` o null), como sugerencia de
  la cuenta a debitar. Cada clínica con algo en el pago de hoy trae
  `merchant_id, merchant_name, is_test, email, has_payout_account, bank,
  account_holder, holder_document, account_number, pago_movil_phone, lineas,
  pending_usd, pending_usd_part, pending_eur, pending_ves`. Las líneas son las
  de `in_next_run` (lo pendiente que vence antes del pago de hoy: lo mismo que
  «Sale hoy»); `pending_ves` va como `admin_report_merchant_payout` sin tasa
  escrita (cada moneda a su BCV de hoy, redondeada y sumada), null si falta
  una tasa.
- Solo transferencia: una clínica sin cuenta de 20 dígitos (solo Pago Móvil o
  sin cuenta), con un documento que no sea V/E/J/G de hasta 10 caracteres o
  sin tasa queda fuera, dicha, y se le paga a mano. Las de prueba no entran.
- Las columnas: fecha de pago (≥ hoy), cuenta a debitar, cuenta del
  beneficiario, monto en Bs, descripción (≤ 60, «Pago Helios 14/10/2026»),
  ID (`J123456789`), titular (≤ 80), correo de la clínica (si es válido) y
  referencia del cliente (`MMDD` + número de fila: `10140001`).
- Bajar el archivo guarda el lote pero no registra ninguna transferencia.
  Cuando el banco lo procesa, se registra de una vez desde «Por pagar» →
  «Registrar el pago masivo» (2026-10-14, diseño A de Javier). Lo que no va
  en el archivo se sigue registrando en la página de su clínica
  (`admin_report_merchant_payout`).

### El lote del archivo y su registro

Tablas `bulk_payouts` (el archivo: `pay_date`, `description`,
`debit_account`, `fx_rate_usd`, `fx_rate_eur`, `business_date`, totales,
`created_by`) y `bulk_payout_lines` (una fila: `row_number`, `merchant_id`,
`settlement_ids` exactas, `amount_usd`, `amount_usd_part`, `amount_eur`,
`amount_ves`, `reference`, los datos del beneficiario y `payout_id` cuando se
registra). Con RLS y sin políticas: solo se leen y escriben por estas RPC.

- `admin_create_bulk_payout(p_pay_date date, p_description text,
  p_debit_account text, p_lines jsonb) → jsonb` (super admin, MFA). Lo llama
  «Bajar el archivo» antes de bajarlo. `p_lines`: las filas en orden,
  `{ merchant_id, reference, amount_ves, beneficiary_account, beneficiary_id,
  beneficiary_name }`. Por cada una la base vuelve a calcular lo que sale hoy
  (las mismas líneas y bolívares que `admin_bulk_payout_sheet`) y guarda los
  ids de esas liquidaciones; si los bolívares no son los que manda el panel
  («Lo que se le debe a … cambió desde que abriste la ventana»), no se guarda
  nada. Rechaza fecha de pago anterior a hoy, descripción vacía o de más de
  60, cuenta a debitar que no sea de 20 dígitos, clínicas de prueba, una
  clínica dos veces, referencias que no sean números de hasta 10 dígitos o
  repetidas y beneficiarios que el banco no acepta. Bitácora
  `merchant.bulk_payout_file`. Devuelve `{ ok, bulk_payout_id, lines,
  total_usd, total_ves }`.
- `admin_bulk_payouts(p_limit int default 10) → jsonb` (solo el equipo, solo
  lee): los últimos archivos, del más nuevo al más viejo, `{ id, pay_date,
  description, debit_account, fx_rate_usd, fx_rate_eur, business_date,
  total_usd, total_ves, created_at, created_by_name, lines[] }`, cada línea
  `{ id, row_number, merchant_id, merchant_name, settlements, amount_usd,
  amount_usd_part, amount_eur, amount_ves, reference, beneficiary_account,
  beneficiary_id, beneficiary_name, state, payout_id, payout_reference,
  registered_at }`. `state`: `registrada` (tiene su transferencia),
  `pendiente` (sus liquidaciones siguen sin pagar y deben lo mismo: se puede
  registrar) o `cambio` (algo de ellas se pagó por otro lado: se revisa a
  mano).
- `admin_register_bulk_payout(p_bulk_payout_id uuid, p_lines jsonb, p_note
  text default null) → jsonb` (super admin, MFA). `p_lines`: las líneas que
  el banco pagó, `{ line_id, reference? }`; sin `reference` va la del
  cliente del archivo. En UNA transacción, por cada línea en el orden del
  archivo llama a `admin_report_merchant_payout` con método
  `transferencia`, sus liquidaciones, sus dólares, sus bolívares, la fecha de
  pago del archivo y la nota (`p_note` o la descripción), y deja en la
  transferencia las tasas del archivo. Todo o nada: una línea en `cambio` o
  que no es del archivo hace fallar el registro entero, y un archivo cuya
  fecha de pago aún no llegó no se registra. Idempotente: el lote y cada
  línea se bloquean al registrar, y una línea que ya tiene `payout_id` se
  salta (cuenta en `already_registered`). Bitácora `merchant.bulk_payout`
  (más la `merchant.payout` de cada transferencia). Devuelve `{ ok,
  registered, already_registered, total_usd, total_ves, payouts[] }`, cada
  una `{ line_id, merchant_id, payout_id, reference, amount_usd,
  amount_ves }`.

## 9. Capacitaciones: números de WhatsApp de prueba (2026-10-14)

Migraciones `20261014100000_la_orden_de_un_paciente_de_prueba_no_se_liquida`,
`20261014100200_los_numeros_de_capacitacion` (que sustituye a los
pacientes demo fijos de `20261014100100`) y
`20261014100300_lo_de_capacitacion_se_borra_a_medianoche`. Pantalla: Ajustes ›
Capacitaciones › Números de capacitación (`?tab=demo`).

En la capacitación el médico hace el proceso entero en su propia clínica, con
su panel o su bot: registra un **paciente nuevo** con datos inventados y,
como teléfono, el WhatsApp de quien capacita. Ese paciente nace de prueba y
la pregunta le llega a quien capacita.

- **Las órdenes de un paciente de prueba no se liquidan**: el trigger
  `settlements_aa_paciente_de_prueba` descarta toda fila de `settlements`
  cuya orden (o cuota) sea de un paciente `is_test`, y
  `helios_accrue_staff_commission` no devenga la comisión del personal. Una
  clínica de prueba con un paciente real sigue como antes.
- `demo_phones (phone_e164 pk, label, created_at, created_by)`. El trigger
  `profiles_demo_por_telefono` (BEFORE INSERT) marca `is_test` e `is_demo`
  a todo paciente que nazca con uno de esos números. Nivel 1, límite real.
  Varios pacientes pueden compartir el número.
- **Lo de capacitación no entra al libro**: `helios_finalize_charge` no
  escribe el asiento ni el adelanto de una orden de un paciente `is_demo`
  (sí sus cuotas, el comprobante, la bienvenida y el aviso al médico).
- Reinicio: `helios_demo_reset(p_phone text default null, p_actor uuid
  default null) → { anuladas, revertidas, borrados, ordenes_borradas,
  retirados, sin_reiniciar[{ charge_id, order_number, motivo }] }`
  (interna). En orden: anula las órdenes demo `pending`; revierte con
  `helios_demo_reverse_charge` las `confirmed` que sí tienen asiento (las de
  antes de 20261014100300); **borra** con `helios_demo_purge(p_phone)` a
  todo paciente demo sin rastro en el libro, sin cuotas pagadas, sin pagos
  reportados y sin liquidaciones, con todo lo suyo (cotizaciones, cuotas,
  mensajes, órdenes, notificaciones, límite, consultas de cédula, fotos de
  su cédula, cuyo archivo queda en `patient_id_photo_removals` para el
  lector; las
  sesiones del bot que lo recordaban vuelven al menú y los contactos de
  WhatsApp se quedan sin paciente); y **retira** (sin cédula,
  `profiles.demo_retired_at`) a los que quedan por tener historia en el
  libro. La cédula vuelve a ser «nuevo». Nunca toca el libro ni la
  bitácora. Cada reinicio deja fila en `demo_resets`; el manual, además,
  `demo.reset` en la bitácora. Cron `helios_demo_reset` a medianoche de
  Caracas (`0 4 * * *` UTC).
- `admin_demo_phones() → { phones[{ phone_e164, label, created_at, patients,
  open_orders, pending_orders }], last_reset{ at, automatic, detail } | null }`
  (personal de Helios). `patients` cuenta los no retirados.
- `admin_add_demo_phone(p_phone text, p_label text) → { phone_e164, label }`
  (super admin). Rechaza un número repetido o el de un paciente real.
  Bitácora `demo.phone_added`.
- `admin_remove_demo_phone(p_phone text) → void` (super admin). Lo ya creado
  sigue siendo demo y se borra a medianoche. Bitácora `demo.phone_removed`.
- `admin_reset_demo(p_phone text default null) → jsonb` (super admin; null =
  todos). Devuelve lo mismo que `helios_demo_reset`.

## Los mensajes al paciente, más cercanos (20261019000100 a 20261019000300)

- `merchants.doctor_title` ('Dr.', 'Dra.', 'Lcdo.', 'Lcda.' o null): el
  título delante del nombre del titular en los mensajes a sus pacientes
  (20261019000300 sustituye a `doctor_display_name`, que se borró).
  `admin_merchant_detail.profile` añade `doctor_title` y `doctor_name` (cómo
  lo leen sus pacientes); `admin_set_merchant_owner(p_merchant_id, p)`
  acepta la clave `doctor_title` (null = no tocar, '' = borrar; otro valor,
  `22023`). Internas: `helios_person_name_text(text)` (mayúsculas
  arregladas, sin un «Dr.» escrito delante), `helios_doctor_name(merchant)
  → text` («Dra. Nadia Andi Khabbaze Alfaro»; sin titular, el nombre de la
  clínica) y `helios_doctor_ref(merchant) → text` («la Dra. …», «el Dr. …»).
- Internas del bloque de pago: `helios_rif_text(text)`,
  `helios_level_reminder()`, `helios_payment_accounts_block()` y
  `helios_payment_block(p_ves, p_equivalente, p_moneda, p_por)`.
  `helios_message_builtins` añade `datos_de_pago`, `pago_movil_banco`,
  `pago_movil_telefono`, `pago_movil_rif` y `pago_movil_titular`.
- Variables nuevas: `confirmar_financiamiento` (`medico`, `cuotas_lista`,
  `cuotas_detalle`), `bienvenida` (`medico`, `bloque_de_pago`) y los avisos
  de cuota (`medico`, `monto`, `monto_bs`, `bloque_de_pago`). Las de antes
  siguen: las usan las plantillas de Meta conectadas.
- `bot_paciente_resumen(p_profile_id)`: cada orden añade `medico`,
  `medico_ref` y `pagadas[{sequence, due_date, monto}]`; arriba,
  `disponible_usd`, `bloqueo` y `datos_de_pago`. 20261023000100 añade
  `nivel`, `nivel_nombre` («Nivel 1») y `limite_usd` (el tope mensual de su
  nivel, de `levels`: el «saldo total») y quita `terminados`.
- `bot_paciente_contexto(p_phone)` añade `vencida_texto`: la respuesta a un
  «sí»/«no» escrito si su orden venció sin respuesta en las últimas 12 h.
- `helios_patient_decision` contesta al paciente (si su ventana está
  abierta) al decir «No», al contestar tarde y si la orden no se confirma;
  `notify_payment_result`, además del correo, le escribe con la ventana
  abierta (`helios_payment_result_whatsapp`). Ambos por `helios_tell_patient`,
  que nunca tumba lo que lo llamó.
- 20261023200000: `helios_payment_accounts_block()` y
  `helios_payment_accounts_text()` ya no dicen el titular de la cuenta.
  `pago_movil_titular` sigue en `helios_message_builtins` solo para las
  plantillas `_v2` de Meta conectadas (docs/00 §15.9).

## El plazo de las cuotas y la fecha de la clínica (2026-11-06, 20261106220000 y 20261106220100)

Las órdenes nuevas vencen a los 14 y 28 días y la clínica sigue cobrando a los
días 8 y 15 (docs/00 §15.12). No cambia la firma de ninguna función existente.

- `installments.settlement_due_date date not null`: el día en que se devenga a
  la clínica la mitad de esa cuota; el pago sale el día siguiente. La pone el
  trigger `installments_settlement_due_date` al insertar: fecha de la orden +
  `helios_settlement_interval_days()` × secuencia. `due_date` es solo la fecha
  del paciente. En las cuotas de antes, las dos fechas son iguales.
- `helios_settlement_interval_days() → integer`: constante 7, lo pactado con la
  clínica. No es un parámetro.
- `helios_settlement_run_for(d) = d + 1` no cambia: ahora recibe
  `settlement_due_date`.
- `helios_installment_interval_days_at(p_day date) → integer`: el intervalo del
  paciente vigente en esa fecha (7 si no hay fila).
- `helios_installment_due_dates(d)` lo usa: la fecha de la orden manda, no la
  de hoy. `installment_interval_days` = 14 tiene vigencia desde el 2026-11-06 y
  no mueve el pago a la clínica. `helios_installment_interval_days()` (tramos de
  atraso, temporada de las cosechas) sigue leyendo el valor de hoy.
- `helios_charge_planned_installments(charge)`: cada cuota añade
  `settlement_due_date`, también en las órdenes pendientes.
- Pasan a `settlement_due_date`, con las mismas columnas:
  `run_scheduled_settlements_batch`, `helios_settlement_outlook`,
  `metricas.mitades_por_devengar` y `metricas.locales_cierre`.
- `helios_accrue_staff_commission`: `settlements.due_date` de la comisión =
  `settlement_due_date` de la primera cuota.
- `asistente.liquidaciones.se_paga_el` = `helios_settlement_run_for(s.due_date)`:
  el día real de pago (antes, el día de devengo, uno antes).
- `terms_versions`: v3 es la vigente. Las órdenes viejas conservan su
  `terms_version_id`.

## La inicial (2026-11-12, por lanzar: `supabase/por-lanzar/20261112110000_la_inicial_del_50.sql`, un solo fichero)

Toda orden nueva se paga con una **inicial del 50% del total con la comisión**
el mismo día y el resto en 2 cuotas a los 14 y 28 días (docs/07). **Nada de
esto existe en la base hasta el lanzamiento**: el valor del enum ya está
(20261112100000); lo demás espera en `supabase/por-lanzar/`. Los frentes B
(webhook), C (panel de la clínica) y E (superadmin) trabajan solo contra lo que
sigue. Para probar contra lo de por-lanzar: `POR_LANZAR=1 bash
supabase/tests/run.sh <suite>` (la suite `inicial_smoke` recorre el ciclo).

### El estado nuevo y el ciclo

`charges.status` gana **`awaiting_down_payment`**: «Esperando la inicial».

| Paso | Estado | Qué pasa |
|---|---|---|
| Registro (panel o bot) | `pending` | Como hoy: 2 h para el «Sí». La pregunta ya enseña la inicial. |
| «Sí» (+ cédula) | `awaiting_down_payment` | Asiento y deuda (cuotas 0, 1 y 2). `down_payment_due_at` = ahora + `down_payment_minutes` (3 h desde el 2026-11-24). Sin comisión de la secretaria, comprobante ni aviso al médico. Al paciente: «paga tu inicial» con el bloque de pago. |
| Se aprueba un pago que cubre la cuota 0 (lector, aviso del BNC, Caja) | `confirmed` | `activated_at` = `confirmed_at` = ese instante. Comisión, aviso al médico («pagó su inicial»), aviso de pago aprobado con las 2 cuotas; el comprobante por correo, cuando el pago queda aprobado entero (con el estado final de las cuotas). Si una mitad de la clínica ya debía devengarse, pasa a hoy. |
| Pasa `down_payment_due_at` sin un pago abierto (cron cada minuto) | `reverted` | `down_payment_expired_at`, `void_reason` = «La inicial no se pagó a tiempo». Asiento contrario, cuotas borradas, cupo de vuelta. Avisos al paciente y al médico. |

«Pago abierto»: un reporte `reported`/`in_review` de cualquier cuota de la
orden; una captura o unos datos del paciente, llegados entre el registro y el
plazo, que el lector aún lee o que esperan la referencia o el aviso del BNC; o
lo que el lector le pasó al equipo (`para_el_equipo`/`sombra`, salvo «no es un
comprobante»), hasta 24 h después del plazo; o cualquier imagen o documento
que entró desde el teléfono del paciente entre el «Sí» y el plazo y que el
lector no tomó (lector apagado, tope, teléfono de varios pacientes sin uno
elegido): sale de `whatsapp_inbound`, sin cambios en el webhook. No cuentan la
cédula ni lo que el lector ya decidió. También hasta 24 h después del plazo.
**Toda lectura y todo adjunto valen como mucho hasta 24 h después del plazo**;
un reporte `reported`/`in_review` sostiene la orden sin tope, y a las
`alert_down_payment_stuck_hours` (6) h pasadas del plazo sale la alerta
`inicial_atascada`. Si el pago abierto se rechaza, la orden se anula en la
pasada siguiente. La reversa bloquea las cuotas y luego la orden (como
`reconcile_payment`) y, con los bloqueos puestos, no anula si hay un pago
abierto o cualquier reporte no rechazado de sus cuotas.

**El monto de un pago** (`helios_receipt_tramo`: lector y datos + aviso del
BNC). Opciones fuertes: por cada orden en espera, su inicial sola o la orden
completa (inicial + 2 cuotas); y las cuotas de las órdenes activas por fecha
si tocan alguna vencida o que vence ese día. Una fuerte → esa; más de una →
`null` (la lectura va al equipo como `monto_no_cuadra` y sostiene la orden);
ninguna → adelantar cuotas que aún no vencen si cuadra; si no, el reparto de
siempre con las iniciales primero y al final las cuotas de las órdenes en
espera.

**Órdenes viejas**: `down_payment_pct` null o 0 → exactamente lo de hoy (2
cuotas, `confirmed` con el «Sí», bienvenida, comprobante «sin inicial»). Se
decide **por orden**, no por paciente.

### Columnas

| Columna | Tipo | Qué es |
|---|---|---|
| `charges.down_payment_pct` | `numeric(5,2)` | La inicial de la orden, en % del total con la comisión (50). La pone el trigger `charges_down_payment` al insertar, con la `down_payment_pct` vigente ese día. Null/0 = sin inicial. Al reabrir una vencida (`staff_resend_confirmation`) toma la de hoy. |
| `charges.down_payment_due_at` | `timestamptz` | Hasta cuándo puede pagarla. Se pone con el «Sí». |
| `charges.activated_at` | `timestamptz` | Cuándo se aprobó la inicial (= `confirmed_at` en esas órdenes). |
| `charges.down_payment_expired_at` | `timestamptz` | Cuándo se anuló sola. Distingue esta reversa de la del equipo. |
| `installments.sequence` | `0, 1, 2` | **La inicial es la cuota 0**: vence el día del «Sí». Las 1 y 2 conservan sus fechas (14 y 28 días) y su `settlement_due_date` (7 y 14; se pagan a los 8 y 15). |
| `installments.settlement_due_date` | `date`, **ya admite null** | Null solo en la cuota 0: la inicial se queda en Helios y nunca se le paga a la clínica. |

Los importes salen de `helios_installment_split` (el único sitio que los
decide), en cada moneda por separado: inicial = round(T × 50 / 100, 2); cuota
1 = round((T − inicial) / 2, 2); cuota 2 = el resto. Lo mismo sobre la
consulta (`financed_usd`/`financed_cur`). $100 → 56,96 + 28,48 + 28,48
(consulta 50 + 25 + 25). $30 → 17,09 + 8,55 + 8,54.

**Límite**: sigue contando la consulta entera (`helios_credit_used_usd`) desde
el «Sí» hasta que se pagan las 3 cuotas. La inicial no amplía lo que cabe.

**La cuota 0 nunca está «vencida»**: mientras la orden la espera, el cron de
cada minuto le pasa `due_date` a hoy si cruza la medianoche, y además no cuenta
para `helios_in_arrears`,
`can_take_debt`, la mora ni el cargo por atraso; Cobranza
(`helios_collection_rows`/`helios_collection_amounts`) no mira las órdenes que
esperan la inicial; los recordatorios ya solo miran órdenes `confirmed`, y
`metricas.cuotas_al` solo las cuotas 1 y 2 (cobro a tiempo, impago, cohortes).
Las liquidaciones a la clínica (`run_scheduled_settlements_batch`,
`helios_settlement_outlook`, `admin_merchant_upcoming_settlements`) solo miran
órdenes `confirmed`.

### RPC que cambian (frentes B, C y E)

Ninguna firma de entrada cambia. Solo se añaden campos; donde se listan cuotas,
la inicial es una fila más con `sequence` 0 (la primera).

**`preview_patient_charge(p_merchant_id, p_document, p_amount, p_currency)`** y
**`bot_preview_charge(p_phone, p_document, p_amount, p_currency)`** (C, B):

```jsonc
{
  "currency": "USD", "base_usd": 100, "base_cur": 100,
  "down_payment_pct": 50,            // NUEVO: 0 = sin inicial
  "down_payment_minutes": 120,       // NUEVO: plazo desde el «Sí»; null sin inicial
  "installments": [                  // 3 filas con inicial (2 sin ella)
    {"sequence": 0, "due_date": "2026-11-12", "amount_usd": 56.96, "financed_usd": 50,
     "amount_cur": 56.96, "financed_cur": 50, "amount_ves": 5696.00},
    {"sequence": 1, "due_date": "2026-11-26", "amount_usd": 28.48, "financed_usd": 25, "...": "..."},
    {"sequence": 2, "due_date": "2026-12-10", "amount_usd": 28.48, "financed_usd": 25, "...": "..."}
  ],
  "cabe": true, "disponible_usd": 150    // sin cambios: cuenta la consulta entera
}
```

**`helios_charge_for_staff(charge)`**, lo que devuelven `create_patient_charge`,
`bot_create_charge` (en `charge`), `staff_resend_confirmation` y
`bot_resend_confirmation` (C, B):

```jsonc
{
  "status": "awaiting_down_payment",            // o pending / confirmed / reverted…
  "down_payment_pct": 50,                        // NUEVO
  "down_payment_due_at": "2026-11-12T18:30:00Z", // NUEVO (null hasta el «Sí»)
  "activated_at": null,                          // NUEVO
  "down_payment_expired_at": null,               // NUEVO
  "void_reason": null,                           // NUEVO («La inicial no se pagó a tiempo»)
  "expires_at": "…",                             // sin cambios: solo pending / expired
  "installments": [{"sequence": 0, "due_date": "…", "amount_usd": 56.96,
                    "amount_cur": 56.96, "amount_ves": 5696.00}, "…"],
  "receipt": {"status": "sin_enviar"},           // mientras espera la inicial
  "confirmation": {"status": "aceptada"}         // una orden que espera la inicial ya aceptó
}
```

**`merchant_transactions(p_from, p_to, p_limit)`** (C, /financiamientos): dos
columnas nuevas al final, **`down_payment_due_at timestamptz`** (solo con
`status = 'awaiting_down_payment'`) y **`down_payment_expired_at timestamptz`**
(no null = se anuló por no pagar la inicial). Lista también las órdenes
`awaiting_down_payment` y las `reverted` que se anularon por la inicial (las
reversas del equipo siguen sin salir). `cuota_1_due/run` y `cuota_2_due/run`
solo vienen en órdenes vivas (`confirmed`, `pending`, `awaiting_down_payment`);
en las demás (anuladas, rechazadas, vencidas) son **null**. `expires_at` no
cambia. `receipt_status` = `sin_enviar` mientras espera.

**`merchant_sales_export` y `merchant_sales_export_items`** (C, el libro de
ventas): **excluyen** toda orden con inicial que nunca se activó
(`down_payment_pct` > 0 y `activated_at` null), se anulara sola o la
revirtiera el equipo: nunca fueron ventas. Las revertidas que sí fueron ventas
siguen saliendo como «Revertido». Sin columnas nuevas.

**`merchant_charge_detail(charge)`** (C): añade `down_payment_pct`,
`down_payment_due_at`, `activated_at`, `down_payment_expired_at`.
`installments` y `payouts` siguen siendo solo las cuotas 1 y 2 (las que tienen
un pago a la clínica). A la clínica no se le dice si el paciente pagó: solo el
estado de la orden.

**`admin_charges(...)`** (E, la lista de órdenes): cuatro columnas nuevas al
final: `down_payment_pct numeric`, `down_payment_due_at timestamptz`,
`activated_at timestamptz`, `down_payment_expired_at timestamptz`.
`installments_total` no cambia de significado (con inicial cuenta 3): con
`down_payment_pct` > 0 la cuota 0 es «Inicial» y las demás «Cuota N de 2».

**`helios_admin_payment_item`** (E, Caja; dentro de la cola de pagos): cada
compra añade `down_payment_pct` (numeric, junto a `installments_total`); el
`days_overdue` de la cuota 0 es siempre 0.

**`helios_admin_user_detail_base`** (E, ficha del paciente): `debt.overdue_usd`
y `debt.days_overdue` no cuentan la cuota 0, y su `installments[].days_overdue`
es siempre 0. **`admin_user_detail.consumos`** («Sus financiamientos») añade
`down_payment_pct` (numeric), `down_payment_due_at`, `activated_at` y
`down_payment_expired_at` (timestamptz).

**`admin_risk_alerts`** (E, Alertas): tipo nuevo **`inicial_atascada`**
(severidad `alta`, sujeto el paciente): una orden que sigue esperando la
inicial más de `alert_down_payment_stuck_hours` horas después de su plazo
(porque un pago en revisión la sostiene). `detail`: `charge_id`,
`order_number`, `business_date`, `down_payment_due_at`, `hours_late`,
`threshold`, `merchant_id`, `merchant_name`. Sale en `counts` y en
`thresholds.alert_down_payment_stuck_hours`; `admin_review_risk_alert` la
admite.

**`admin_charge_detail(charge)`** (E): añade los mismos cuatro campos, y el
`days_overdue` de la cuota 0 es siempre 0. Sus
cuotas, las de `helios_admin_user_detail_base` y las de la Caja
(`helios_admin_payment_item`) traen la cuota 0: llamarla «Inicial».
`admin_reverse_charge` y `admin_can_reverse_charge` aceptan también una orden
que espera la inicial.

**`bot_paciente_resumen(p_profile_id)`** (B: «Mi saldo y cuotas», «Pagar mi
cuota»): `financiamientos` incluye las órdenes que esperan la inicial, con dos
claves nuevas por orden:

```jsonc
{"orden": 6261,
 "estado": "awaiting_down_payment",           // NUEVO: o "confirmed"
 "inicial_vence_at": "2026-11-12T18:30:00Z",  // NUEVO: null en las viejas
 "cuotas": [{"sequence": 0, "due_date": "2026-11-12", "monto": 56.96,
             "cargo_atraso": 0, "vencida": false}, "…"],
 "pagadas": ["…"]}                             // la inicial pagada sale aquí, sequence 0
```

La cuota 0 nunca sale `vencida`. «Pagar mi cuota» la cotiza como cualquier
cuota (`helios_quote_installments`; `helios_receipt_tramo` la toma primero
porque vence hoy).

**`helios_patient_decision(charge, decision, phone, wamid)`** y
**`helios_patient_id_photo(…)`** (B): con inicial, el «Sí» (o la cédula)
devuelve `{"ok": true, "status": "awaiting_down_payment", "down_payment_due_at":
"…", "charge_id": "…", "order_number": 6261}`; un reintento del mismo mensaje,
`ok: true`. **La base ya le manda al paciente** el acuse de la cédula y el
mensaje de la inicial: el webhook no debe decir «confirmado».

**`helios_charge_confirmation`** (dentro de `helios_charge_for_staff`): la
pregunta con inicial es la plantilla `confirmar_pago_con_inicial`; los
reenvíos de las dos plantillas cuentan igual.

**Asistente** (E): `asistente.estado('orden', 'awaiting_down_payment')` =
«esperando la inicial»; `asistente.ordenes` añade `inicial_pct`,
`inicial_vence_at`, `activada_at` y `anulada_sin_inicial_at`; `asistente.cuotas`
incluye las órdenes que esperan la inicial (la cuota `numero` 0 nunca sale
`vencida`).

### Los mensajes que salen de la base

| Cuándo | Plantilla o texto | Canal |
|---|---|---|
| La pregunta (orden con inicial) | `confirmar_pago_con_inicial` (nueva): consulta, comisión de servicio y su IVA, total, «💳 Inicial, hoy: $56,96» y «📅 Cuotas: $28,48 el jueves 26/11 y $28,48 el jueves 10/12» (el texto de la v3, docs/00 §15.5.4). Fuera de la ventana, la de Meta `helios_confirmar_pago_en_cuotas_v3` (docs/00 §15.5.4). Las órdenes viejas siguen con `confirmar_financiamiento` y la v2. | whatsapp |
| Tras el «Sí» | `pagar_inicial` (nueva, en lugar de `bienvenida`): «paga tu *inicial de $56,96* antes de las 16:30 ⏰», el plan (inicial + 2 cuotas) y `helios_payment_block` de la inicial (cierra con `helios_level_reminder()`). | whatsapp / whatsapp_manual |
| Cédula recibida | `helios_patient_decision_text(…, 'cedula_recibida')`: «Recibimos tu cédula. Ya solo falta tu inicial…». | texto libre |
| Pago aprobado que cubre la inicial | `helios_payment_result_whatsapp`: «🎉 Tu pago en cuotas #N con la Dra. … quedó activo» + las 2 cuotas + `helios_level_up_phrase()`. | texto libre (ventana abierta) |
| Activada | `comprobante_financiamiento` por correo: «• Inicial: $56,96, pagada el …» y las cuotas. Variables nuevas `plan_nota`/`plan_nota_html`: vacías con inicial, « (sin inicial)» en las viejas. | email |
| Activada (al médico) | `helios_notify_staff_of_charge(…, 'activada')`: «¡Buenas noticias! Ana P. pagó su inicial y su pago en cuotas quedó activo. La orden #N por una consulta de $100 ya está confirmada ✅». Con la ventana cerrada, la plantilla `helios_paciente_acepto`. | bot del médico |
| Anulada (al paciente) | `helios_patient_decision_text(…, 'inicial_vencida')`, con el botón «Hablar con alguien». | texto libre |
| Anulada (al médico) | `helios_notify_staff_of_charge(…, 'inicial_vencida')`: «⌛ La orden #N de Ana P. se anuló: no pagó la inicial a tiempo…». No hay plantilla aprobada: solo sale con la ventana abierta. | bot del médico |

Los textos del médico en el panel y en el bot (etiquetas, «Esperando la
inicial», el desglose) son de los frentes B y C, con estos datos.

### Funciones y crons nuevos (internos, sin permiso para la API)

`helios_down_payment_pct_at(date)`, `helios_down_payment_minutes()`,
`helios_installment_split(total, base, pct)`, `helios_activate_charge(charge)`
(y el trigger `installments_activate_charge`), `helios_down_payment_open(charge)`,
`helios_revert_unpaid_down_payment(charge)`, `helios_revert_unpaid_down_payments()`
(cron `helios_revert_unpaid_down_payments`, cada minuto; también le pasa a hoy
el `due_date` de las iniciales en espera que crucen la medianoche),
`helios_enqueue_down_payment_request(charge, channel)`,
`helios_receipt_tramo_en(user, día, monto, ids)`, `helios_receipt_cuadra(user,
día, monto, ids)`, el trigger `payment_reports_activated_receipt` (el
comprobante de la orden que activó un pago, cuando ese pago queda aprobado
entero, con las cuotas ya pagadas como «pagada el …») y el
trigger `settlements_not_from_down_payment` (la cuota 0 nunca genera una
liquidación `on_collection`). Al activarse tarde, la mitad de la clínica ya
vencida pasa a hoy y la 2.ª, como pronto, al día siguiente.

### Parámetros

| key | valor | catálogo |
|---|---|---|
| `down_payment_pct` | 50 desde el día del lanzamiento (antes, 0); `admin_set_business_parameter` solo admite 0 a 90 | «Inicial del paciente… La plantilla de Meta v3 dice «50%»», % |
| `down_payment_minutes` | 180 (antes 120); al menos 1 | «Plazo para pagar la inicial. La plantilla de Meta v3 dice «2 horas»», minutos |
| `alert_down_payment_stuck_hours` | 6 | grupo `alerta`, horas |

### Condiciones

`terms_versions` v4 (al final del mismo fichero): inicial del 50%, la orden se anula si no se paga
en 2 h, y el límite se libera al pagar la inicial y las dos cuotas. Las
órdenes viejas conservan la v3.

## 10. Helios Lab (2026-11-26, 20261126120000 a 20261126120400)

Muestras y exámenes de laboratorio (docs/09). No toca `charges`,
`installments`, `settlements` ni el libro. Tablas `lab_*` con RLS y sin
políticas: solo se llega por RPC. Errores: `42501` sin permiso (o Lab no
habilitado para la clínica), `22023` dato inválido, `P0002` no existe,
`23505` referencia repetida. Toda escritura del equipo va a `audit.log`
(acciones `lab.*`).

### 10.1 Panel del médico (gerente y cajero; Lab habilitado para su clínica)

- **10.1.1 `lab_mi_acceso(p_merchant_id) → jsonb`** `{habilitado, modo, rol, cargo_helios_usd}`. Nunca falla por no estar habilitado.
- **10.1.2 `lab_precios(p_merchant_id) → table`** `examen_id, codigo, nombre, kit_tipo, indicaciones, laboratorio_id, laboratorio_nombre, base_usd, cargo_helios_usd, comision_usd, precio_usd` (solo activos). El médico ve el precio final: excepción a «ningún total incluye la Comisión Helios».
- **10.1.3 `lab_comision_set(p_merchant_id, p_examen_id, p_comision_usd) → jsonb`** Solo gerente.
- **10.1.4 `lab_muestra_cotizar(p_merchant_id, p_examen_id, p_laboratorio_id) → jsonb`** `{base_usd, cargo_helios_usd, comision_usd, precio_usd, tasa_bcv, monto_ves, fecha_tasa}`.
- **10.1.5 `lab_muestra_registrar(p_merchant_id, p_examen_id, p_laboratorio_id, p_paciente_nombre, p_paciente_whatsapp, p_paciente_correo, p_pago_referencia, p_pago_banco, p_comprobante_path, p_idempotency_key) → jsonb`** `{id, codigo, precio_usd, monto_ves, tasa_bcv, pago_estado, kits_restantes}`. Idempotente. WhatsApp E.164 venezolano (acepta `04…` y lo pasa a `+58…`), referencia de 4 a 20 dígitos y única entre muestras no anuladas (`23505`), captura dentro de `<merchant_id>/`. Escribe el `uso` del kit (el stock puede quedar negativo).
- **10.1.6 `lab_muestra_anular(p_merchant_id, p_muestra_id, p_motivo) → jsonb`** Solo `lista_para_retirar`.
- **10.1.7 `lab_mis_muestras(p_merchant_id, p_estado, p_busqueda, p_limit, p_offset) → table`** `id, codigo, paciente_nombre, paciente_whatsapp, examen_id, examen_nombre, laboratorio_nombre, kit_tipo, base_usd, cargo_helios_usd, comision_usd, precio_usd, monto_ves, pago_estado, estado, created_at, retirada_at, en_laboratorio_at, resultado_recibido_at, resultado_entregado_at, anulada_motivo, total_count`.
- **10.1.8 `lab_mis_kits(p_merchant_id) → table`** `kit_tipo, nombre, en_consultorio, pedidos_pendientes`.
- **10.1.9 `lab_kits_pedir(p_merchant_id, p_kit_tipo, p_cantidad, p_nota) → jsonb`**

### 10.2 Equipo (`is_platform_admin()`; catálogo, ajustes y pagos: super admin)

- **10.2.1 `admin_lab_resumen() → jsonb`** `{muestras_por_estado, pagos_por_revisar, kits:[{tipo, nombre, stock_helios, minimo, en_medicos, reponer}], ganancia_hoy_usd, ganancia_mes_usd, muestras_hoy}`. La ganancia es el Cargo Helios de las muestras con pago `verificado` (día de registro).
- **10.2.2 `admin_lab_ajustes_get() → jsonb`** / **`admin_lab_ajustes_set(p_modo, p_cargo_helios_usd) → jsonb`** (super admin).
- **10.2.3 `admin_lab_laboratorios() → table`** / **`admin_lab_laboratorio_guardar(p_id, p_nombre, p_correo, p_telefono, p_direccion, p_activo) → jsonb`** (super admin).
- **10.2.4 `admin_lab_examenes() → table`** `id, codigo, nombre, kit_tipo, indicaciones, activo, precios` (`[{laboratorio_id, laboratorio_nombre, base_usd, activo}]`) / **`admin_lab_examen_guardar(p_id, p_codigo, p_nombre, p_kit_tipo, p_indicaciones, p_activo)`** / **`admin_lab_precio_guardar(p_laboratorio_id, p_examen_id, p_base_usd, p_activo)`** (super admin).
- **10.2.5 Kits:** `admin_lab_kits() → table` (`tipo, nombre, stock_helios, en_medicos, minimo_helios, minimo_por_medico, reponer`), `admin_lab_kit_minimo_guardar(p_tipo, p_minimo_helios, p_minimo_por_medico)`, `admin_lab_kit_movimiento(p_tipo entrada|ajuste, p_kit_tipo, p_cantidad, p_merchant_id, p_nota, p_idempotency_key)` (idempotente; `lab_kit_movimientos` es append-only), `admin_lab_inventario_por_medico() → table` (`merchant_id, medico, consultorio, sangre, orina, biopsia, entregados_total, usados_total, bajo_minimo`).
- **10.2.6 Muestras y cobros:** `admin_lab_muestras(p_estado, p_pago_estado, p_merchant_id, p_desde, p_hasta, p_busqueda, p_limit, p_offset) → table` (`id, codigo, merchant_id, medico, consultorio, paciente_*, examen, laboratorio, kit_tipo`, montos, `tasa_bcv`, `pago_referencia, pago_banco, pago_nota, tiene_comprobante, comprobante_path, lectura, pago_estado, estado, created_at, total_count`; `lectura` = `{status, cuadra, error, lectura:{monto_ves, referencia, banco, fecha}}`), `admin_lab_muestra(p_id) → {muestra, lectura, historia:[{created_at, accion, actor_nombre, nota}]}`, `admin_lab_muestra_estado(p_id, p_estado, p_canal, p_nota)` (corrige a mano; `resultado_entregado` pide canal `correo`/`whatsapp`; `anulada` toma el motivo de `p_nota`), `admin_lab_pago_revisar(p_id, p_aprobar, p_nota)`, `admin_lab_pagos_confirmar_cuadrados(p_ids) → {confirmados}`.
- **10.2.7 Logística:** `admin_lab_logistica(p_fecha) → {fecha, por_retirar:[{merchant_id, medico, consultorio, direccion, telefono, muestras:[{codigo, examen, kit_tipo}]}], pedidos:[{id, merchant_id, medico, kit_tipo, cantidad, nota, estado, created_at}], bajo_minimo:[{merchant_id, medico, consultorio, sangre, orina, biopsia}]}`.
- **10.2.8 Dinero (solo se registra, sin libro):** `admin_lab_ganancia(p_desde, p_hasta) → {desde, hasta, totales, filas:[{muestra_id, codigo, fecha, medico, examen, laboratorio, cobrado_usd, base_usd, comision_usd, cargo_helios_usd}]}`, `admin_lab_por_pagar() → {medicos:[{merchant_id, medico, consultorio, comision_usd, muestras, muestra_ids}], laboratorios:[{laboratorio_id, nombre, base_usd, muestras, muestra_ids}]}` (solo pagos `verificado`), `admin_lab_marcar_pagado(p_tipo comision|base, p_muestra_ids, p_referencia) → {marcadas}` (super admin).

### 10.3 La ruta (`helios_puede_manejar()`: super admin, operador y driver)

- **10.3.1 `admin_lab_ruta_armar(p_fecha)`** arma o rehace el borrador: consultorios con muestras por retirar, pedidos o kits bajo el mínimo (solo quien ya movió kits) y, al final, un laboratorio por cada uno que recibe muestras. Los kits a dejar son el mayor entre los pedidos y lo que falta para el mínimo.
- **10.3.2** `admin_lab_parada_mover(p_parada_id, p_orden)` (la deja en esa posición y renumera las demás), `admin_lab_parada_kits(p_parada_id, p_kit_tipo, p_cantidad)` (0 la quita), `admin_lab_ruta_iniciar(p_fecha)`.
- **10.3.3 `lab_ruta_del_dia(p_fecha) → jsonb`** `{ruta:{id, fecha, estado}|null, paradas:[{id, orden, tipo, estado, nombre, direccion, telefono, nota, completada_at, kits_a_dejar:[{kit_tipo, cantidad}], muestras:[{codigo, examen, kit_tipo}]}]}`.
- **10.3.4 `lab_parada_completar(p_parada_id, p_nota) → jsonb`** `{ok, ya_completada, muestras, kits, ruta_estado}`. Idempotente. Consultorio: muestras a `retirada`, kits a `entrega`, pedidos a `entregado`. Laboratorio: sus muestras retiradas a `en_laboratorio`. La última parada cierra la ruta.

### 10.4 Lector (`service_role`)

`lector_lab_tomar(p_limit) → table(id, muestra_id, storage_path, mime)`, `lector_lab_leido(p_id, p_lectura jsonb) → jsonb` (recibe la salida cruda del modelo, el `ESQUEMA` de `logica.ts`; la base normaliza referencia y monto y decide `cuadra` con `helios_monto_cuadra`), `lector_lab_fallo(p_id, p_error) → text` (3 intentos, 2 minutos). `helios_lector_despertar` cuenta también la cola de Lab. Bucket privado `lab-comprobantes`.
