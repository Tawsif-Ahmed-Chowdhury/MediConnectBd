create or replace function public.guard_appointment_transition()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.patient_id <> old.patient_id or new.doctor_id <> old.doctor_id or new.slot_id <> old.slot_id then
    raise exception 'Appointment participants and reserved slot cannot be changed';
  end if;
  if not public.is_admin()
    and auth.uid() = old.patient_id
    and (new.clinical_notes is distinct from old.clinical_notes
      or new.prescription_draft is distinct from old.prescription_draft) then
    raise exception 'Patients cannot change clinician notes or prescription drafts';
  end if;
  if new.status = old.status then
    return new;
  end if;
  if public.is_admin() then
    return new;
  end if;
  if auth.uid() = old.doctor_id
    and old.status in ('InProgress', 'Awaiting Prescription')
    and new.status in ('Awaiting Prescription', 'Completed') then
    if not exists (
      select 1
      from public.prescriptions
      where appointment_id = old.id
        and status = 'Active'
    ) then
      raise exception 'Issue a prescription before ending the consultation';
    end if;
    return new;
  end if;
  if auth.uid() = old.doctor_id
    and ((old.status = 'Requested' and new.status in ('Confirmed', 'Rejected'))
      or (old.status = 'Confirmed' and new.status = 'InProgress')) then
    return new;
  end if;
  if auth.uid() = old.patient_id
    and old.status in ('Requested', 'Confirmed')
    and new.status = 'Cancelled' then
    return new;
  end if;
  raise exception 'Invalid appointment status transition';
end;
$$;

create or replace function public.end_consultation(target_appointment_id uuid, notes text default '')
returns public.appointments
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_row public.appointments;
begin
  select * into appointment_row
  from public.appointments
  where id = target_appointment_id
  for update;
  if not found or appointment_row.doctor_id <> auth.uid() or appointment_row.status <> 'InProgress' then
    raise exception 'Only the assigned doctor can end an active consultation';
  end if;
  if not exists (
    select 1
    from public.prescriptions
    where appointment_id = target_appointment_id
      and status = 'Active'
  ) then
    raise exception 'Issue a prescription before ending the consultation';
  end if;
  update public.appointments
    set status = 'Completed',
        call_ended_at = now(),
        clinical_notes = coalesce(notes, '')
    where id = target_appointment_id
    returning * into appointment_row;
  return appointment_row;
end;
$$;

create or replace function public.submit_consultation_prescription_with_tests(
  target_appointment_id uuid,
  diagnosis_text text,
  medicine_items jsonb,
  test_items jsonb,
  advice_text text,
  override_reason text default ''
)
returns table (rx_number text, verification_code text, version integer)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  appointment_row public.appointments;
  prescription_row public.prescriptions;
  next_version integer;
  generated_rx text;
  generated_code text;
begin
  if public.current_user_role() <> 'doctor' then
    raise exception 'Only a doctor can submit a prescription';
  end if;
  select * into appointment_row
    from public.appointments
    where id = target_appointment_id
    for update;
  if not found
    or appointment_row.doctor_id <> auth.uid()
    or appointment_row.status not in ('InProgress', 'Awaiting Prescription') then
    raise exception 'A prescription can only be issued during the assigned consultation';
  end if;
  if nullif(trim(diagnosis_text), '') is null
    or nullif(trim(advice_text), '') is null
    or medicine_items is null
    or jsonb_typeof(medicine_items) <> 'array'
    or test_items is null
    or jsonb_typeof(test_items) <> 'array'
    or (jsonb_array_length(medicine_items) = 0 and jsonb_array_length(test_items) = 0) then
    raise exception 'Diagnosis, advice, and at least one medicine or test are required';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(medicine_items) as medicine(value)
    where nullif(medicine.value ->> 'name', '') is null
  ) or exists (
    select 1
    from jsonb_array_elements(test_items) as test(value)
    where nullif(test.value ->> 'name', '') is null
  ) then
    raise exception 'Every medicine and test must have a name';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(medicine_items) as medicine(value)
    join public.medicine_catalog catalog
      on catalog.is_controlled
      and (
        strpos(lower(coalesce(medicine.value ->> 'name', '')), lower(catalog.generic)) > 0
        or strpos(lower(coalesce(medicine.value ->> 'generic', '')), lower(catalog.generic)) > 0
        or lower(medicine.value ->> 'name') = lower(catalog.brand)
      )
  ) then
    raise exception 'Controlled medicines cannot be prescribed through this service';
  end if;

  select coalesce(max(p.version), 0) + 1 into next_version
    from public.prescriptions p
    where p.appointment_id = target_appointment_id;
  update public.prescriptions
    set status = 'Superseded'
    where appointment_id = target_appointment_id and status = 'Active';

  generated_rx := 'RX-' || to_char(now() at time zone 'Asia/Dhaka', 'YYYY') || '-' || upper(substr(encode(gen_random_bytes(5), 'hex'), 1, 8));
  generated_code := 'CODE-' || upper(encode(gen_random_bytes(4), 'hex'));
  insert into public.prescriptions (
    rx_number, verification_code, appointment_id, patient_id, doctor_id,
    diagnosis, medicines, tests, advice, allergy_override_reason, version
  ) values (
    generated_rx, generated_code, target_appointment_id, appointment_row.patient_id, appointment_row.doctor_id,
    trim(diagnosis_text), medicine_items, test_items, trim(advice_text), coalesce(trim(override_reason), ''), next_version
  ) returning * into prescription_row;

  insert into public.medicine_corner_items (
    patient_id, name, generic, dosage, instruction, duration, source,
    source_prescription_id, active, stock_quantity, intake_times, schedule_confirmed
  )
  select
    appointment_row.patient_id,
    nullif(medicine ->> 'name', ''),
    coalesce(medicine ->> 'generic', ''),
    coalesce(medicine ->> 'dosage', ''),
    coalesce(medicine ->> 'instruction', ''),
    coalesce(medicine ->> 'duration', ''),
    'prescription',
    prescription_row.id,
    true,
    0,
    '[]'::jsonb,
    false
  from jsonb_array_elements(medicine_items) as medicine
  where nullif(medicine ->> 'name', '') is not null;

  if appointment_row.status = 'Awaiting Prescription' then
    update public.appointments
      set status = 'Completed', prescription_submitted_at = now()
      where id = target_appointment_id;
  else
    update public.appointments
      set prescription_submitted_at = now()
      where id = target_appointment_id;
  end if;

  return query select generated_rx, generated_code, next_version;
end;
$$;

revoke all on function public.end_consultation(uuid, text) from public, anon, authenticated;
grant execute on function public.end_consultation(uuid, text) to authenticated;

revoke all on function public.submit_consultation_prescription_with_tests(uuid, text, jsonb, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.submit_consultation_prescription_with_tests(uuid, text, jsonb, jsonb, text, text)
  to authenticated;
