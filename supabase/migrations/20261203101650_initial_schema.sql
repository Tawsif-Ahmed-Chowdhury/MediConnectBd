create extension if not exists pgcrypto with schema extensions;

create type public.user_role as enum ('patient', 'doctor', 'admin');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role public.user_role not null,
  full_name text not null,
  initials text,
  email text not null,
  phone text,
  status text not null default 'Pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.patient_profiles (
  id uuid primary key references public.profiles (id) on delete cascade,
  date_of_birth date,
  gender text,
  nid_number text,
  guardian_nid text,
  created_at timestamptz not null default now()
);

create table public.doctor_profiles (
  id uuid primary key references public.profiles (id) on delete cascade,
  bmdc_number text not null unique,
  specialty text not null,
  degrees text not null default '',
  experience_years integer not null default 0 check (experience_years >= 0),
  languages text[] not null default '{}',
  fee_bdt numeric(10, 2) not null default 0 check (fee_bdt >= 0),
  modes text[] not null default '{}',
  bio text not null default '',
  rating numeric(2, 1) not null default 0 check (rating between 0 and 5),
  review_count integer not null default 0 check (review_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.health_profiles (
  patient_id uuid primary key references public.patient_profiles (id) on delete cascade,
  blood_group text,
  allergies text[] not null default '{}',
  conditions text[] not null default '{}',
  active_medications text[] not null default '{}',
  reports jsonb not null default '[]'::jsonb check (jsonb_typeof(reports) = 'array'),
  updated_at timestamptz not null default now()
);

create table public.doctor_slots (
  id uuid primary key default gen_random_uuid(),
  doctor_id uuid not null references public.doctor_profiles (id) on delete cascade,
  starts_at timestamptz not null,
  modes text[] not null default '{}',
  status text not null default 'available' check (status in ('available', 'held', 'unavailable')),
  held_by_appointment_id uuid,
  created_at timestamptz not null default now(),
  unique (doctor_id, starts_at)
);

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patient_profiles (id),
  doctor_id uuid not null references public.doctor_profiles (id),
  slot_id uuid not null references public.doctor_slots (id),
  status text not null default 'Requested'
    check (status in ('Requested', 'Confirmed', 'Rejected', 'Cancelled', 'InProgress', 'Awaiting Prescription', 'Completed')),
  mode text not null,
  reason text not null default '',
  attached_reports jsonb not null default '[]'::jsonb check (jsonb_typeof(attached_reports) = 'array'),
  clinical_notes text not null default '',
  chat jsonb not null default '[]'::jsonb check (jsonb_typeof(chat) = 'array'),
  prescription_draft jsonb,
  decision_reason text,
  call_started_at timestamptz,
  patient_joined_at timestamptz,
  call_ended_at timestamptz,
  prescription_submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.doctor_slots
  add constraint doctor_slots_held_appointment_fk
  foreign key (held_by_appointment_id) references public.appointments (id) on delete set null;

create unique index doctor_slots_one_hold_per_appointment
  on public.doctor_slots (held_by_appointment_id)
  where held_by_appointment_id is not null;

create index appointments_patient_created_idx on public.appointments (patient_id, created_at desc);
create index appointments_doctor_status_idx on public.appointments (doctor_id, status, created_at desc);

create table public.prescriptions (
  id uuid primary key default gen_random_uuid(),
  rx_number text not null unique,
  verification_code text not null unique,
  appointment_id uuid not null references public.appointments (id),
  patient_id uuid not null references public.patient_profiles (id),
  doctor_id uuid not null references public.doctor_profiles (id),
  diagnosis text not null,
  medicines jsonb not null check (jsonb_typeof(medicines) = 'array' and jsonb_array_length(medicines) > 0),
  advice text not null,
  allergy_override_reason text not null default '',
  version integer not null check (version > 0),
  status text not null default 'Active' check (status in ('Active', 'Superseded')),
  issued_at timestamptz not null default now()
);

create index prescriptions_patient_issued_idx on public.prescriptions (patient_id, issued_at desc);
create index prescriptions_appointment_idx on public.prescriptions (appointment_id, version desc);

create table public.medicine_corner_items (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patient_profiles (id) on delete cascade,
  name text not null,
  generic text not null default '',
  dosage text not null default '',
  instruction text not null default '',
  duration text not null default '',
  source text not null check (source in ('prescription', 'patient', 'external-prescription')),
  source_prescription_id uuid references public.prescriptions (id) on delete set null,
  active boolean not null default true,
  stock_quantity numeric(10, 2) not null default 0 check (stock_quantity >= 0),
  intake_times jsonb not null default '[]'::jsonb check (jsonb_typeof(intake_times) = 'array'),
  schedule_confirmed boolean not null default false,
  dose_log jsonb not null default '{}'::jsonb check (jsonb_typeof(dose_log) = 'object'),
  reminders_sent jsonb not null default '[]'::jsonb check (jsonb_typeof(reminders_sent) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index medicine_corner_patient_active_idx
  on public.medicine_corner_items (patient_id, active, created_at desc);

create table public.medicine_catalog (
  id uuid primary key default gen_random_uuid(),
  brand text not null unique,
  generic text not null,
  category text not null default '',
  allergy_tag text not null default '',
  is_controlled boolean not null default false
);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles (id) on delete set null,
  actor_name text not null,
  action text not null,
  target text not null,
  details text not null default '',
  created_at timestamptz not null default now()
);

create index audit_logs_actor_created_idx on public.audit_logs (actor_id, created_at desc);

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create trigger doctor_profiles_set_updated_at
before update on public.doctor_profiles
for each row execute function public.set_updated_at();

create trigger health_profiles_set_updated_at
before update on public.health_profiles
for each row execute function public.set_updated_at();

create trigger appointments_set_updated_at
before update on public.appointments
for each row execute function public.set_updated_at();

create trigger medicine_corner_set_updated_at
before update on public.medicine_corner_items
for each row execute function public.set_updated_at();

create function public.current_user_role()
returns public.user_role
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid()
$$;

create function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_user_role() = 'admin', false)
$$;

create function public.is_approved_doctor(target_doctor_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = target_doctor_id
      and p.role = 'doctor'
      and p.status = 'Approved'
  )
$$;

create function public.has_active_doctor_access(target_patient_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.appointments a
    where a.patient_id = target_patient_id
      and a.doctor_id = auth.uid()
      and a.status in ('Confirmed', 'InProgress', 'Awaiting Prescription')
  )
$$;

create function public.handle_new_auth_user()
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
      array['Bangla', 'English'],
      0,
      array['Video Call'],
      ''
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

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

create function public.guard_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null
    and auth.uid() <> old.id
    and not public.is_admin()
    and coalesce(auth.role(), '') not in ('service_role', 'supabase_admin') then
    raise exception 'You may only change your own profile';
  end if;
  if not public.is_admin()
    and coalesce(auth.role(), '') not in ('service_role', 'supabase_admin')
    and (new.role <> old.role or new.status <> old.status or new.email <> old.email) then
    raise exception 'Role, account status, and email changes require an administrator or the authentication service';
  end if;
  return new;
end;
$$;

create trigger profiles_guard_privileges
before update on public.profiles
for each row execute function public.guard_profile_privileges();

create function public.guard_appointment_transition()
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
    and ((old.status = 'Requested' and new.status in ('Confirmed', 'Rejected'))
      or (old.status = 'Confirmed' and new.status = 'InProgress')
      or (old.status = 'InProgress' and new.status = 'Awaiting Prescription')
      or (old.status = 'Awaiting Prescription' and new.status = 'Completed')) then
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

create function public.guard_appointment_booking()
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
    or not (new.mode = any(selected_slot.modes)) then
    raise exception 'Choose an available future slot and a supported consultation mode';
  end if;
  return new;
end;
$$;

create trigger appointments_guard_booking
before insert on public.appointments
for each row execute function public.guard_appointment_booking();

create trigger appointments_guard_transition
before update on public.appointments
for each row execute function public.guard_appointment_transition();

create function public.respond_to_consultation(
  target_appointment_id uuid,
  accept_request boolean,
  reason text default ''
)
returns public.appointments
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_row public.appointments;
  slot_row public.doctor_slots;
begin
  if accept_request is null then
    raise exception 'Choose whether to accept or reject the request';
  end if;
  if public.current_user_role() <> 'doctor' then
    raise exception 'Only a doctor can respond to a consultation request';
  end if;
  select * into appointment_row
  from public.appointments
  where id = target_appointment_id
  for update;
  if not found or appointment_row.doctor_id <> auth.uid() or appointment_row.status <> 'Requested' then
    raise exception 'Consultation request is unavailable';
  end if;

  if accept_request then
    select * into slot_row
    from public.doctor_slots
    where id = appointment_row.slot_id
    for update;
    if not found or slot_row.status <> 'available' or slot_row.starts_at <= now() then
      raise exception 'The requested time is no longer available';
    end if;
    update public.appointments
      set status = 'Confirmed', decision_reason = null
      where id = target_appointment_id
      returning * into appointment_row;
    update public.doctor_slots
      set status = 'held', held_by_appointment_id = target_appointment_id
      where id = slot_row.id;
  else
    update public.appointments
      set status = 'Rejected', decision_reason = nullif(trim(reason), '')
      where id = target_appointment_id
      returning * into appointment_row;
  end if;
  return appointment_row;
end;
$$;

create function public.send_consultation_message(target_appointment_id uuid, message_text text)
returns public.appointments
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_row public.appointments;
  sender_profile public.profiles;
begin
  if nullif(trim(message_text), '') is null or length(message_text) > 4000 then
    raise exception 'Message must contain 1 to 4000 characters';
  end if;
  select * into appointment_row
  from public.appointments
  where id = target_appointment_id
    and (patient_id = auth.uid() or doctor_id = auth.uid())
    and status not in ('Rejected', 'Cancelled', 'Completed')
  for update;
  if not found then
    raise exception 'Consultation chat is unavailable';
  end if;
  select * into sender_profile from public.profiles where id = auth.uid();
  update public.appointments
    set chat = chat || jsonb_build_array(jsonb_build_object(
      'sender', sender_profile.role::text,
      'name', sender_profile.full_name,
      'text', trim(message_text),
      'time', to_char(now() at time zone 'Asia/Dhaka', 'HH12:MI AM')
    ))
    where id = target_appointment_id
    returning * into appointment_row;
  return appointment_row;
end;
$$;

create function public.start_consultation(target_appointment_id uuid)
returns public.appointments
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_row public.appointments;
begin
  update public.appointments
    set status = 'InProgress', call_started_at = now()
    where id = target_appointment_id
      and doctor_id = auth.uid()
      and status = 'Confirmed'
    returning * into appointment_row;
  if not found then
    raise exception 'Only the assigned doctor can start an accepted consultation';
  end if;
  return appointment_row;
end;
$$;

create function public.join_consultation(target_appointment_id uuid)
returns public.appointments
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_row public.appointments;
begin
  update public.appointments
    set patient_joined_at = coalesce(patient_joined_at, now())
    where id = target_appointment_id
      and patient_id = auth.uid()
      and status = 'InProgress'
      and call_started_at is not null
    returning * into appointment_row;
  if not found then
    raise exception 'The patient can join only after the doctor starts the consultation';
  end if;
  return appointment_row;
end;
$$;

create function public.end_consultation(target_appointment_id uuid, notes text default '')
returns public.appointments
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_row public.appointments;
begin
  update public.appointments
    set status = 'Awaiting Prescription',
        call_ended_at = now(),
        clinical_notes = coalesce(notes, '')
    where id = target_appointment_id
      and doctor_id = auth.uid()
      and status = 'InProgress'
    returning * into appointment_row;
  if not found then
    raise exception 'Only the assigned doctor can end an active consultation';
  end if;
  return appointment_row;
end;
$$;

create function public.cancel_appointment(target_appointment_id uuid)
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
  if not found
    or appointment_row.patient_id <> auth.uid()
    or appointment_row.status not in ('Requested', 'Confirmed')
    or (select starts_at from public.doctor_slots where id = appointment_row.slot_id) < now() + interval '2 hours' then
    raise exception 'This appointment can no longer be cancelled';
  end if;
  update public.appointments
    set status = 'Cancelled'
    where id = target_appointment_id
    returning * into appointment_row;
  update public.doctor_slots
    set status = 'available', held_by_appointment_id = null
    where id = appointment_row.slot_id
      and held_by_appointment_id = target_appointment_id;
  return appointment_row;
end;
$$;

create function public.submit_consultation_prescription(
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
  );
  update public.appointments
    set status = 'Completed', prescription_submitted_at = now()
    where id = target_appointment_id;

  return query select generated_rx, generated_code, next_version;
end;
$$;

create function public.verify_prescription(target_rx_number text, target_code text)
returns table (
  rx_number text,
  diagnosis text,
  medicines jsonb,
  advice text,
  patient_name text,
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
  select r.rx_number, r.diagnosis, r.medicines, r.advice,
         patient.full_name, doctor.full_name, dp.bmdc_number,
         r.issued_at, r.version, r.status
  from public.prescriptions r
  join public.profiles patient on patient.id = r.patient_id
  join public.profiles doctor on doctor.id = r.doctor_id
  join public.doctor_profiles dp on dp.id = r.doctor_id
  where r.rx_number = target_rx_number and r.verification_code = target_code
$$;

create function public.get_consultation_participants(target_appointment_id uuid)
returns table (
  patient_id uuid,
  patient_name text,
  patient_gender text,
  patient_date_of_birth date,
  doctor_id uuid,
  doctor_name text,
  doctor_initials text,
  bmdc_number text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1
    from public.appointments a
    where a.id = target_appointment_id
      and (a.patient_id = auth.uid() or a.doctor_id = auth.uid() or public.is_admin())
  ) then
    raise exception 'You do not have access to this appointment';
  end if;
  return query
    select a.patient_id, patient.full_name, pp.gender, pp.date_of_birth,
           a.doctor_id, doctor.full_name, doctor.initials, dp.bmdc_number
    from public.appointments a
    join public.profiles patient on patient.id = a.patient_id
    join public.patient_profiles pp on pp.id = a.patient_id
    join public.profiles doctor on doctor.id = a.doctor_id
    join public.doctor_profiles dp on dp.id = a.doctor_id
    where a.id = target_appointment_id;
end;
$$;

create view public.doctor_directory
with (security_invoker = false)
as
select p.id, p.full_name, p.initials, dp.bmdc_number, dp.specialty, dp.degrees,
       dp.experience_years, dp.languages, dp.fee_bdt, dp.modes, dp.bio,
       dp.rating, dp.review_count
from public.profiles p
join public.doctor_profiles dp on dp.id = p.id
where p.role = 'doctor' and p.status = 'Approved';

alter table public.profiles enable row level security;
alter table public.patient_profiles enable row level security;
alter table public.doctor_profiles enable row level security;
alter table public.health_profiles enable row level security;
alter table public.doctor_slots enable row level security;
alter table public.appointments enable row level security;
alter table public.prescriptions enable row level security;
alter table public.medicine_corner_items enable row level security;
alter table public.medicine_catalog enable row level security;
alter table public.audit_logs enable row level security;

create policy "Profiles readable by owner or admin"
  on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());

create policy "Profiles updateable by owner or admin"
  on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

create policy "Patient profile readable by owner or admin"
  on public.patient_profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
create policy "Patient profile updateable by owner or admin"
  on public.patient_profiles for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

create policy "Doctor profiles readable when approved or by owner"
  on public.doctor_profiles for select to authenticated
  using (
    id = auth.uid()
    or public.is_admin()
    or public.is_approved_doctor(id)
  );
create policy "Doctors update own profile"
  on public.doctor_profiles for update to authenticated
  using (id = auth.uid() and public.current_user_role() = 'doctor')
  with check (id = auth.uid() and public.current_user_role() = 'doctor');

create policy "Health profile readable by patient, care doctor, or admin"
  on public.health_profiles for select to authenticated
  using (
    patient_id = auth.uid()
    or public.is_admin()
    or public.has_active_doctor_access(patient_id)
  );
create policy "Patient manages own health profile"
  on public.health_profiles for insert to authenticated
  with check (patient_id = auth.uid());
create policy "Patient updates own health profile"
  on public.health_profiles for update to authenticated
  using (patient_id = auth.uid())
  with check (patient_id = auth.uid());

create policy "Authenticated users read doctor slots"
  on public.doctor_slots for select to authenticated
  using (true);
create policy "Doctors create own slots"
  on public.doctor_slots for insert to authenticated
  with check (doctor_id = auth.uid() and public.current_user_role() = 'doctor');
create policy "Doctors update own slots"
  on public.doctor_slots for update to authenticated
  using (doctor_id = auth.uid() and public.current_user_role() = 'doctor')
  with check (doctor_id = auth.uid() and public.current_user_role() = 'doctor');
create policy "Doctors delete own available slots"
  on public.doctor_slots for delete to authenticated
  using (doctor_id = auth.uid() and status = 'available' and public.current_user_role() = 'doctor');

create policy "Appointment visible to its patient, doctor, or admin"
  on public.appointments for select to authenticated
  using (patient_id = auth.uid() or doctor_id = auth.uid() or public.is_admin());
create policy "Patients create own requests"
  on public.appointments for insert to authenticated
  with check (
    patient_id = auth.uid()
    and public.current_user_role() = 'patient'
    and status = 'Requested'
  );
create policy "Appointment parties update allowed fields"
  on public.appointments for update to authenticated
  using (patient_id = auth.uid() or doctor_id = auth.uid() or public.is_admin())
  with check (patient_id = auth.uid() or doctor_id = auth.uid() or public.is_admin());

create policy "Prescription visible to patient, doctor, or admin"
  on public.prescriptions for select to authenticated
  using (patient_id = auth.uid() or doctor_id = auth.uid() or public.is_admin());

create policy "Patient manages own Medicine Corner items"
  on public.medicine_corner_items for all to authenticated
  using (patient_id = auth.uid())
  with check (patient_id = auth.uid());

create policy "Medicine catalog readable"
  on public.medicine_catalog for select to authenticated
  using (true);

create policy "Audit logs readable by actor or admin"
  on public.audit_logs for select to authenticated
  using (actor_id = auth.uid() or public.is_admin());
create policy "Users append own audit logs"
  on public.audit_logs for insert to authenticated
  with check (actor_id = auth.uid());

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

grant select on public.doctor_directory to anon, authenticated;
grant select on public.medicine_catalog to authenticated;
grant select on public.profiles, public.patient_profiles, public.doctor_profiles,
  public.health_profiles, public.doctor_slots, public.appointments,
  public.prescriptions, public.medicine_corner_items, public.audit_logs to authenticated;
grant update (full_name, phone) on public.profiles to authenticated;
grant update on public.patient_profiles to authenticated;
grant update (specialty, degrees, experience_years, languages, fee_bdt, modes, bio)
  on public.doctor_profiles to authenticated;
grant insert, update, delete on public.medicine_corner_items to authenticated;
grant insert, update, delete on public.health_profiles to authenticated;
grant insert (doctor_id, starts_at, modes) on public.doctor_slots to authenticated;
grant update (starts_at, modes) on public.doctor_slots to authenticated;
grant delete on public.doctor_slots to authenticated;
grant insert (patient_id, doctor_id, slot_id, mode, reason, attached_reports)
  on public.appointments to authenticated;
grant update (clinical_notes, prescription_draft) on public.appointments to authenticated;
grant insert (actor_id, actor_name, action, target, details) on public.audit_logs to authenticated;
grant usage, select on sequence public.audit_logs_id_seq to authenticated;

grant execute on function public.current_user_role() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_approved_doctor(uuid) to authenticated;
grant execute on function public.has_active_doctor_access(uuid) to authenticated;
grant execute on function public.respond_to_consultation(uuid, boolean, text) to authenticated;
grant execute on function public.send_consultation_message(uuid, text) to authenticated;
grant execute on function public.start_consultation(uuid) to authenticated;
grant execute on function public.join_consultation(uuid) to authenticated;
grant execute on function public.end_consultation(uuid, text) to authenticated;
grant execute on function public.cancel_appointment(uuid) to authenticated;
grant execute on function public.submit_consultation_prescription(uuid, text, jsonb, text, text) to authenticated;
grant execute on function public.get_consultation_participants(uuid) to authenticated;
grant execute on function public.verify_prescription(text, text) to anon, authenticated;

/*
 * Tables and functions are deliberately denied to anonymous users except for
 * the restricted doctor directory and prescription verification function.
 */
