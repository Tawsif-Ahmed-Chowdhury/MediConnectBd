create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  assigned_role public.user_role;
  metadata jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  assigned_role := case when metadata ->> 'role' = 'doctor' then 'doctor'::public.user_role else 'patient'::public.user_role end;

  insert into public.profiles (id, role, full_name, initials, email, phone, status)
  values (
    new.id,
    assigned_role,
    coalesce(nullif(metadata ->> 'full_name', ''), new.email),
    nullif(metadata ->> 'initials', ''),
    coalesce(new.email, ''),
    nullif(metadata ->> 'phone', ''),
    'Pending'
  );

  if assigned_role = 'doctor' then
    insert into public.doctor_profiles (
      id, bmdc_number, specialty, degrees, experience_years, languages, fee_bdt, modes, bio
    )
    values (
      new.id,
      coalesce(nullif(metadata ->> 'bmdc_number', ''), 'PENDING-' || new.id::text),
      coalesce(nullif(metadata ->> 'specialty', ''), 'General Medicine'),
      coalesce(metadata ->> 'degrees', ''),
      coalesce(nullif(metadata ->> 'experience_years', '')::integer, 0),
      coalesce(array(select jsonb_array_elements_text(metadata -> 'languages')), array['Bangla', 'English']),
      coalesce(nullif(metadata ->> 'fee_bdt', '')::numeric, 0),
      coalesce(array(select jsonb_array_elements_text(metadata -> 'modes')), array['Video Call']),
      coalesce(metadata ->> 'bio', '')
    );
  else
    insert into public.patient_profiles (id, date_of_birth, gender, nid_number, guardian_nid)
    values (
      new.id,
      nullif(metadata ->> 'date_of_birth', '')::date,
      nullif(metadata ->> 'gender', ''),
      nullif(metadata ->> 'nid_number', ''),
      nullif(metadata ->> 'guardian_nid', '')
    );
    insert into public.health_profiles (patient_id) values (new.id);
  end if;

  return new;
end;
$$;

create or replace function public.submit_consultation_prescription(
  target_appointment_id uuid,
  diagnosis_text text,
  medicine_items jsonb,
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
  if not found or appointment_row.doctor_id <> auth.uid() or appointment_row.status <> 'Awaiting Prescription' then
    raise exception 'End the assigned consultation before submitting its prescription';
  end if;
  if nullif(trim(diagnosis_text), '') is null
    or nullif(trim(advice_text), '') is null
    or medicine_items is null
    or jsonb_typeof(medicine_items) <> 'array'
    or jsonb_array_length(medicine_items) = 0 then
    raise exception 'Diagnosis, advice, and at least one medicine are required';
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
    diagnosis, medicines, advice, allergy_override_reason, version
  ) values (
    generated_rx, generated_code, target_appointment_id, appointment_row.patient_id, appointment_row.doctor_id,
    trim(diagnosis_text), medicine_items, trim(advice_text), coalesce(trim(override_reason), ''), next_version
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

  update public.appointments
    set status = 'Completed', prescription_submitted_at = now()
    where id = target_appointment_id;

  return query select generated_rx, generated_code, next_version;
end;
$$;

drop function if exists public.verify_prescription(text, text);

create function public.verify_prescription(target_rx_number text, target_code text)
returns table (
  rx_number text,
  doctor_name text,
  bmdc_number text,
  issued_at timestamptz,
  version integer,
  status text
)
language sql
stable
security definer
set search_path = public
as $$
  select r.rx_number, doctor.full_name, dp.bmdc_number,
         r.issued_at, r.version, r.status
  from public.prescriptions r
  join public.profiles doctor on doctor.id = r.doctor_id
  join public.doctor_profiles dp on dp.id = r.doctor_id
  where r.rx_number = target_rx_number and r.verification_code = target_code
$$;

grant update on public.profiles to authenticated;
grant insert on public.medicine_catalog to authenticated;
create policy "Admins add medicine catalog entries"
  on public.medicine_catalog for insert to authenticated
  with check (public.is_admin());

create or replace function public.guard_appointment_booking()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  selected_slot public.doctor_slots;
begin
  select * into selected_slot
  from public.doctor_slots
  where id = new.slot_id;
  if not found
    or selected_slot.doctor_id <> new.doctor_id
    or selected_slot.starts_at <= now()
    or selected_slot.status <> 'available'
    or not (new.mode = any(selected_slot.modes))
    or not public.is_approved_doctor(new.doctor_id)
    or not exists (
      select 1 from public.profiles
      where id = new.patient_id and role = 'patient' and status = 'Verified'
    ) then
    raise exception 'Choose an available future slot with a verified patient and approved doctor';
  end if;
  return new;
end;
$$;

drop policy if exists "Doctors create own slots" on public.doctor_slots;
create policy "Approved doctors create own slots"
  on public.doctor_slots for insert to authenticated
  with check (doctor_id = auth.uid() and public.is_approved_doctor(auth.uid()));
drop policy if exists "Doctors update own slots" on public.doctor_slots;
create policy "Approved doctors update own slots"
  on public.doctor_slots for update to authenticated
  using (doctor_id = auth.uid() and public.is_approved_doctor(auth.uid()))
  with check (doctor_id = auth.uid() and public.is_approved_doctor(auth.uid()));
drop policy if exists "Doctors delete own available slots" on public.doctor_slots;
create policy "Approved doctors delete own available slots"
  on public.doctor_slots for delete to authenticated
  using (doctor_id = auth.uid() and status = 'available' and public.is_approved_doctor(auth.uid()));

grant execute on function public.verify_prescription(text, text) to anon, authenticated;

create function public.admin_cancel_appointment(target_appointment_id uuid)
returns public.appointments
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_row public.appointments;
begin
  if not public.is_admin() then
    raise exception 'Only an administrator can cancel an appointment for account suspension';
  end if;
  update public.appointments
    set status = 'Cancelled'
    where id = target_appointment_id
      and status in ('Requested', 'Confirmed')
    returning * into appointment_row;
  if not found then
    raise exception 'Only pending or confirmed appointments can be cancelled';
  end if;
  update public.doctor_slots
    set status = 'available', held_by_appointment_id = null
    where id = appointment_row.slot_id
      and held_by_appointment_id = target_appointment_id;
  return appointment_row;
end;
$$;

grant execute on function public.admin_cancel_appointment(uuid) to authenticated;

insert into public.medicine_catalog (brand, generic, category, allergy_tag, is_controlled)
values
  ('Tab. Napa Extra 500mg', 'Paracetamol + Caffeine', 'Analgesic/Antipyretic', '', false),
  ('Cap. Seclo 20mg', 'Omeprazole', 'PPI / Gastric', '', false),
  ('Tab. Fexo 120mg', 'Fexofenadine', 'Antihistamine', '', false),
  ('Cap. Moxacil 500mg', 'Amoxicillin (Penicillin Class)', 'Antibiotic', 'Penicillin', false),
  ('Tab. Azithrocin 500mg', 'Azithromycin', 'Macrolide Antibiotic', '', false),
  ('Tab. Morphine Sulfate 15mg', 'Morphine', 'Opioid Narcotic', '', true),
  ('Tab. Diazepam 5mg', 'Diazepam', 'Controlled Benzodiazepine', '', true)
on conflict (brand) do update
set generic = excluded.generic,
    category = excluded.category,
    allergy_tag = excluded.allergy_tag,
    is_controlled = excluded.is_controlled;

do $$
declare
  table_name text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'create publication supabase_realtime';
  end if;

  foreach table_name in array array[
    'profiles',
    'patient_profiles',
    'doctor_profiles',
    'health_profiles',
    'doctor_slots',
    'appointments',
    'prescriptions',
    'medicine_corner_items',
    'medicine_catalog',
    'audit_logs'
  ] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end;
$$;
