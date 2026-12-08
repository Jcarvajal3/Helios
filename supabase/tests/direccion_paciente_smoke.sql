-- ============================================================================
-- Helios — Smoke test: dirección detallada del paciente (2026-12-08)
-- ============================================================================
begin;
-- @ayudas

do $$
declare
  v_in    jsonb;
  v_ok    boolean;
  v_p     public.profiles%rowtype;
  v_datos jsonb;
begin
  -- 1. Dirección desglosada completa (con piso/apto y punto de referencia).
  v_in := public.helios_patient_input(jsonb_build_object(
    'first_name', 'Elena', 'last_name', 'Rojas', 'birth_date', '1992-06-15', 'sex', 'F',
    'phone', '04141112233', 'email', 'elena@prueba.com',
    'state', 'Miranda', 'city', 'Chacao',
    'address_sector', 'Altamira',
    'address_street', 'Av. San Juan Bosco',
    'address_building', 'Edif. Ávila',
    'address_floor_apt', 'Piso 5, Apto 5-A',
    'address_reference', 'Cerca de la plaza'
  ), true);

  if v_in->>'address_sector' <> 'Altamira'
     or v_in->>'address_street' <> 'Av. San Juan Bosco'
     or v_in->>'address_building' <> 'Edif. Ávila'
     or v_in->>'address_floor_apt' <> 'Piso 5, Apto 5-A'
     or v_in->>'address_reference' <> 'Cerca de la plaza'
     or v_in->>'address' <> 'Altamira, Av. San Juan Bosco, Edif. Ávila, Piso 5, Apto 5-A (Ref: Cerca de la plaza)' then
    raise exception '1. dirección desglosada completa no cuadra: %', v_in;
  end if;

  -- 2. Sin piso/apto ni referencia (casa): pasa igual.
  v_in := public.helios_patient_input(jsonb_build_object(
    'first_name', 'Elena', 'last_name', 'Rojas', 'birth_date', '1992-06-15', 'sex', 'F',
    'phone', '04141112233', 'email', 'elena@prueba.com',
    'state', 'Carabobo', 'city', 'Valencia',
    'address_sector', 'El Viñedo',
    'address_street', 'Calle 139',
    'address_building', 'Quinta Los Laureles'
  ), true);

  if v_in->>'address' <> 'El Viñedo, Calle 139, Quinta Los Laureles' then
    raise exception '2. dirección de casa sin piso no cuadra: %', v_in->>'address';
  end if;

  -- 3. Dirección desglosada incompleta (falta edificio o casa): rechaza.
  v_ok := false;
  begin
    perform public.helios_patient_input(jsonb_build_object(
      'first_name', 'Elena', 'last_name', 'Rojas', 'birth_date', '1992-06-15', 'sex', 'F',
      'phone', '04141112233', 'email', 'elena@prueba.com',
      'state', 'Carabobo', 'city', 'Valencia',
      'address_sector', 'El Viñedo',
      'address_street', 'Calle 139'
    ), true);
  exception when sqlstate '22023' then
    v_ok := true;
  end;
  if not v_ok then
    raise exception '3. dirección desglosada sin edificio/casa debía fallar';
  end if;

  -- 4. `helios_apply_patient_fields` actualiza los campos y recompone `address`.
  insert into public.profiles (
    document_number, first_name, last_name, full_name, birth_date, sex,
    phone_e164, email, state, city, address,
    address_sector, address_street, address_building, address_floor_apt, address_reference
  ) values (
    'V29998877', 'Elena', 'Rojas', 'Elena Rojas', '1992-06-15', 'F',
    '+584141112233', 'elena@prueba.com', 'Miranda', 'Chacao',
    'Altamira, Av. San Juan Bosco, Edif. Ávila',
    'Altamira', 'Av. San Juan Bosco', 'Edif. Ávila', null, null
  ) returning * into v_p;

  perform public.helios_apply_patient_fields(
    v_p.id,
    jsonb_build_object('address_floor_apt', 'Piso 2, Apto 2-C', 'address_reference', 'Frente al banco'),
    array['address_sector', 'address_street', 'address_building', 'address_floor_apt', 'address_reference']
  );

  v_datos := public.helios_patient_datos(v_p.id);
  if v_datos->>'address_floor_apt' <> 'Piso 2, Apto 2-C'
     or v_datos->>'address_reference' <> 'Frente al banco'
     or v_datos->>'address' <> 'Altamira, Av. San Juan Bosco, Edif. Ávila, Piso 2, Apto 2-C (Ref: Frente al banco)' then
    raise exception '4. helios_apply_patient_fields / helios_patient_datos no cuadraron: %', v_datos;
  end if;
end $$;

set constraints all immediate;
rollback;
