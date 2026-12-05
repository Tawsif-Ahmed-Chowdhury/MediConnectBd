create table public.health_records (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patient_profiles (id) on delete cascade,
  record_type text not null check (record_type in ('lab_report', 'medical_document')),
  title text not null,
  record_date date,
  file_name text not null,
  content_type text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  storage_path text unique,
  legacy_reference boolean not null default false,
  created_at timestamptz not null default now(),
  check (legacy_reference or storage_path is not null),
  check (storage_path is null or split_part(storage_path, '/', 1) = patient_id::text)
);

create index health_records_patient_date_idx
  on public.health_records (patient_id, record_date desc nulls last, created_at desc);

insert into public.health_records (
  patient_id, record_type, title, record_date, file_name, content_type,
  size_bytes, legacy_reference
)
select
  hp.patient_id,
  'lab_report',
  report.value ->> 'name',
  case
    when report.value ->> 'uploadedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      then to_date(report.value ->> 'uploadedAt', 'YYYY-MM-DD')
    when report.value ->> 'uploadedAt' ~ '^[0-9]{2} [A-Z][a-z]{2} [0-9]{4}$'
      then to_date(report.value ->> 'uploadedAt', 'DD Mon YYYY')
    else null
  end,
  report.value ->> 'name',
  nullif(report.value ->> 'type', ''),
  case
    when report.value ->> 'sizeKB' ~ '^[0-9]{1,6}$'
      then (report.value ->> 'sizeKB')::bigint * 1024
    else null
  end,
  true
from public.health_profiles hp
cross join lateral jsonb_array_elements(hp.reports) as report(value)
where jsonb_typeof(report.value) = 'object'
  and nullif(report.value ->> 'name', '') is not null;

create table public.health_record_shares (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patient_profiles (id) on delete cascade,
  doctor_id uuid not null references public.doctor_profiles (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  include_health_profile boolean not null default false,
  record_ids uuid[] not null default '{}',
  prescription_ids uuid[] not null default '{}',
  appointment_ids uuid[] not null default '{}',
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_accessed_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at > created_at)
);

create index health_record_shares_patient_created_idx
  on public.health_record_shares (patient_id, created_at desc);
create index health_record_shares_doctor_expiry_idx
  on public.health_record_shares (doctor_id, expires_at)
  where revoked_at is null;

create table public.health_passport_access_logs (
  id uuid primary key default gen_random_uuid(),
  share_id uuid references public.health_record_shares (id) on delete set null,
  patient_id uuid not null references public.patient_profiles (id) on delete cascade,
  doctor_id uuid not null references public.doctor_profiles (id) on delete cascade,
  action text not null check (action in ('share_created', 'share_accessed', 'share_revoked')),
  created_at timestamptz not null default now()
);

create index health_passport_access_logs_patient_created_idx
  on public.health_passport_access_logs (patient_id, created_at desc);

alter table public.health_records enable row level security;
alter table public.health_record_shares enable row level security;
alter table public.health_passport_access_logs enable row level security;

create policy "Patients read own health record shares"
  on public.health_record_shares for select to authenticated
  using (patient_id = auth.uid());
create policy "Share participants read passport access logs"
  on public.health_passport_access_logs for select to authenticated
  using (patient_id = auth.uid() or doctor_id = auth.uid());

revoke all on public.health_records, public.health_record_shares, public.health_passport_access_logs
  from anon, authenticated;
grant select, insert, delete on public.health_records to authenticated;
grant select on public.health_record_shares to authenticated;
grant select on public.health_passport_access_logs to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'patient-health-records',
  'patient-health-records',
  false,
  5242880,
  array['application/pdf', 'image/jpeg', 'image/png']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create function public.can_read_shared_health_record(target_record_id uuid, target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select target_user_id = auth.uid()
    and public.is_approved_doctor(target_user_id)
    and exists (
      select 1
      from public.health_record_shares share
      where share.doctor_id = target_user_id
        and target_record_id = any(share.record_ids)
        and share.revoked_at is null
        and share.expires_at > now()
    )
$$;

create function public.can_read_shared_health_record_path(target_storage_path text, target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select target_user_id = auth.uid()
    and public.is_approved_doctor(target_user_id)
    and exists (
      select 1
      from public.health_records record
      join public.health_record_shares share
        on record.id = any(share.record_ids)
      where record.storage_path = target_storage_path
        and share.patient_id = record.patient_id
        and share.doctor_id = target_user_id
        and share.revoked_at is null
        and share.expires_at > now()
    )
$$;

revoke all on function public.can_read_shared_health_record(uuid, uuid) from public, anon, authenticated;
revoke all on function public.can_read_shared_health_record_path(text, uuid) from public, anon, authenticated;
grant execute on function public.can_read_shared_health_record(uuid, uuid) to authenticated;
grant execute on function public.can_read_shared_health_record_path(text, uuid) to authenticated;

create policy "Patients read own health records"
  on public.health_records for select to authenticated
  using (patient_id = auth.uid() or public.is_admin()
    or public.can_read_shared_health_record(id, auth.uid()));
create policy "Patients add own health records"
  on public.health_records for insert to authenticated
  with check (patient_id = auth.uid() and public.current_user_role() = 'patient');
create policy "Patients delete own health records"
  on public.health_records for delete to authenticated
  using (patient_id = auth.uid() and public.current_user_role() = 'patient');

create policy "Patients upload own health record files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'patient-health-records'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.current_user_role() = 'patient'
  );
create policy "Patients and authorized doctors read health record files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'patient-health-records'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.can_read_shared_health_record_path(name, auth.uid())
    )
  );
create policy "Patients delete own health record files"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'patient-health-records'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.current_user_role() = 'patient'
  );

create function public.create_health_passport_share(
  target_doctor_id uuid,
  target_include_health_profile boolean,
  target_record_ids uuid[],
  target_prescription_ids uuid[],
  target_appointment_ids uuid[],
  target_token_hash text,
  target_expires_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  created_share_id uuid;
begin
  if public.current_user_role() is distinct from 'patient' then
    raise exception 'Only patients can create a health passport share';
  end if;
  if not public.is_approved_doctor(target_doctor_id) then
    raise exception 'Choose an approved MediConnect doctor';
  end if;
  if target_token_hash is null or target_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid passport share token';
  end if;
  if target_expires_at <= now() or target_expires_at > now() + interval '30 days' then
    raise exception 'Passport shares must expire within 30 days';
  end if;
  if coalesce(cardinality(target_record_ids), 0) > 100
    or coalesce(cardinality(target_prescription_ids), 0) > 100
    or coalesce(cardinality(target_appointment_ids), 0) > 100 then
    raise exception 'Select no more than 100 items of each record type';
  end if;
  if not coalesce(target_include_health_profile, false)
    and coalesce(cardinality(target_record_ids), 0) = 0
    and coalesce(cardinality(target_prescription_ids), 0) = 0
    and coalesce(cardinality(target_appointment_ids), 0) = 0 then
    raise exception 'Select at least one health record to share';
  end if;
  if exists (
    select 1 from unnest(coalesce(target_record_ids, '{}'::uuid[])) selected(id)
    where not exists (
      select 1 from public.health_records record
      where record.id = selected.id and record.patient_id = auth.uid()
    )
  ) then
    raise exception 'A selected health record is unavailable';
  end if;
  if exists (
    select 1 from unnest(coalesce(target_prescription_ids, '{}'::uuid[])) selected(id)
    where not exists (
      select 1 from public.prescriptions prescription
      where prescription.id = selected.id and prescription.patient_id = auth.uid()
    )
  ) then
    raise exception 'A selected prescription is unavailable';
  end if;
  if exists (
    select 1 from unnest(coalesce(target_appointment_ids, '{}'::uuid[])) selected(id)
    where not exists (
      select 1 from public.appointments appointment
      where appointment.id = selected.id and appointment.patient_id = auth.uid()
    )
  ) then
    raise exception 'A selected consultation is unavailable';
  end if;

  insert into public.health_record_shares (
    patient_id, doctor_id, token_hash, include_health_profile, record_ids,
    prescription_ids, appointment_ids, expires_at
  ) values (
    auth.uid(), target_doctor_id, target_token_hash, target_include_health_profile,
    coalesce(target_record_ids, '{}'::uuid[]),
    coalesce(target_prescription_ids, '{}'::uuid[]),
    coalesce(target_appointment_ids, '{}'::uuid[]),
    target_expires_at
  )
  returning id into created_share_id;
  insert into public.health_passport_access_logs (share_id, patient_id, doctor_id, action)
  values (created_share_id, auth.uid(), target_doctor_id, 'share_created');
  return created_share_id;
end;
$$;

create function public.get_shared_health_passport(target_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  share_row public.health_record_shares;
begin
  if public.current_user_role() is distinct from 'doctor'
    or not public.is_approved_doctor(auth.uid()) then
    raise exception 'Only approved doctors can view a shared health passport';
  end if;
  select * into share_row
  from public.health_record_shares
  where token_hash = target_token_hash
    and doctor_id = auth.uid()
    and revoked_at is null
    and expires_at > now()
  for update;
  if not found then
    raise exception 'This health passport link is invalid, expired, or revoked';
  end if;
  update public.health_record_shares
    set last_accessed_at = now()
    where id = share_row.id;
  insert into public.health_passport_access_logs (share_id, patient_id, doctor_id, action)
  values (share_row.id, share_row.patient_id, share_row.doctor_id, 'share_accessed');

  return jsonb_build_object(
    'share_id', share_row.id,
    'expires_at', share_row.expires_at,
    'patient', (
      select jsonb_build_object(
        'id', profile.id,
        'full_name', profile.full_name,
        'date_of_birth', patient.date_of_birth,
        'gender', patient.gender
      )
      from public.profiles profile
      join public.patient_profiles patient on patient.id = profile.id
      where profile.id = share_row.patient_id
    ),
    'health_profile', case when share_row.include_health_profile then (
      select jsonb_build_object(
        'blood_group', health.blood_group,
        'allergies', health.allergies,
        'conditions', health.conditions,
        'active_medications', health.active_medications
      )
      from public.health_profiles health
      where health.patient_id = share_row.patient_id
    ) else null end,
    'records', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', record.id,
        'record_type', record.record_type,
        'title', record.title,
        'record_date', record.record_date,
        'file_name', record.file_name,
        'content_type', record.content_type,
        'size_bytes', record.size_bytes,
        'storage_path', record.storage_path,
        'legacy_reference', record.legacy_reference
      ) order by record.record_date desc nulls last, record.created_at desc)
      from public.health_records record
      where record.id = any(share_row.record_ids)
        and record.patient_id = share_row.patient_id
    ), '[]'::jsonb),
    'prescriptions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', prescription.id,
        'rx_number', prescription.rx_number,
        'diagnosis', prescription.diagnosis,
        'medicines', prescription.medicines,
        'tests', prescription.tests,
        'advice', prescription.advice,
        'issued_at', prescription.issued_at,
        'version', prescription.version,
        'status', prescription.status
      ) order by prescription.issued_at desc)
      from public.prescriptions prescription
      where prescription.id = any(share_row.prescription_ids)
        and prescription.patient_id = share_row.patient_id
    ), '[]'::jsonb),
    'consultations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', appointment.id,
        'status', appointment.status,
        'reason', appointment.reason,
        'clinical_notes', appointment.clinical_notes,
        'mode', appointment.mode,
        'starts_at', slot.starts_at,
        'created_at', appointment.created_at
      ) order by appointment.created_at desc)
      from public.appointments appointment
      join public.doctor_slots slot on slot.id = appointment.slot_id
      where appointment.id = any(share_row.appointment_ids)
        and appointment.patient_id = share_row.patient_id
    ), '[]'::jsonb)
  );
end;
$$;

create function public.revoke_health_passport_share(target_share_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  share_row public.health_record_shares;
begin
  if public.current_user_role() is distinct from 'patient' then
    raise exception 'Only patients can revoke their health passport shares';
  end if;
  update public.health_record_shares
    set revoked_at = now()
    where id = target_share_id
      and patient_id = auth.uid()
      and revoked_at is null
    returning * into share_row;
  if not found then
    raise exception 'Passport share was not found or is already revoked';
  end if;
  insert into public.health_passport_access_logs (share_id, patient_id, doctor_id, action)
  values (share_row.id, share_row.patient_id, share_row.doctor_id, 'share_revoked');
end;
$$;

revoke all on function public.create_health_passport_share(uuid, boolean, uuid[], uuid[], uuid[], text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.get_shared_health_passport(text) from public, anon, authenticated;
revoke all on function public.revoke_health_passport_share(uuid) from public, anon, authenticated;
grant execute on function public.create_health_passport_share(uuid, boolean, uuid[], uuid[], uuid[], text, timestamptz)
  to authenticated;
grant execute on function public.get_shared_health_passport(text) to authenticated;
grant execute on function public.revoke_health_passport_share(uuid) to authenticated;
