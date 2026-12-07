create or replace function public.can_read_shared_health_record_path(
  target_storage_path text,
  target_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select target_user_id = auth.uid()
    and public.is_approved_doctor(target_user_id)
    and (
      exists (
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
      or exists (
        select 1
        from public.health_records record
        join public.appointments appointment
          on appointment.patient_id = record.patient_id
        where record.storage_path = target_storage_path
          and appointment.doctor_id = target_user_id
          and appointment.status in ('Confirmed', 'InProgress', 'Awaiting Prescription')
          and appointment.attached_reports @> jsonb_build_array(
            jsonb_build_object('recordId', record.id::text)
          )
      )
    )
$$;

revoke all on function public.can_read_shared_health_record_path(text, uuid)
  from public, anon, authenticated;
grant execute on function public.can_read_shared_health_record_path(text, uuid)
  to authenticated;

create or replace function public.get_consultation_medical_history(target_appointment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_row public.appointments;
begin
  if auth.uid() is null
    or public.current_user_role() is distinct from 'doctor'
    or not public.is_approved_doctor(auth.uid()) then
    raise exception 'Only approved doctors can view consultation medical history';
  end if;

  select * into appointment_row
  from public.appointments
  where id = target_appointment_id
    and doctor_id = auth.uid()
    and status in ('Confirmed', 'InProgress', 'Awaiting Prescription')
  for share;

  if not found then
    raise exception 'Medical history is available only to the assigned doctor for an active consultation';
  end if;

  insert into public.audit_logs (actor_id, actor_name, action, target, details)
  select auth.uid(),
         profile.full_name,
         'ACCESS_MEDICAL_HISTORY',
         'Patient ' || appointment_row.patient_id::text,
         'Consultation ' || appointment_row.id::text || ' medical history retrieved.'
  from public.profiles profile
  where profile.id = auth.uid();

  return jsonb_build_object(
    'generated_at', now(),
    'patient', (
      select jsonb_build_object(
        'full_name', profile.full_name,
        'date_of_birth', patient.date_of_birth,
        'gender', patient.gender
      )
      from public.profiles profile
      join public.patient_profiles patient on patient.id = profile.id
      where profile.id = appointment_row.patient_id
    ),
    'health_profile', coalesce((
      select jsonb_build_object(
        'blood_group', health.blood_group,
        'allergies', health.allergies,
        'conditions', health.conditions,
        'active_medications', health.active_medications
      )
      from public.health_profiles health
      where health.patient_id = appointment_row.patient_id
    ), jsonb_build_object(
      'blood_group', null,
      'allergies', '[]'::jsonb,
      'conditions', '[]'::jsonb,
      'active_medications', '[]'::jsonb
    )),
    'records', coalesce((
      select jsonb_agg(jsonb_build_object(
        'record_type', record.record_type,
        'title', record.title,
        'record_date', record.record_date,
        'file_name', record.file_name,
        'legacy_reference', record.legacy_reference
      ) order by record.record_date desc nulls last, record.created_at desc)
      from public.health_records record
      where record.patient_id = appointment_row.patient_id
    ), '[]'::jsonb),
    'attachments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', record.id,
        'title', record.title,
        'file_name', record.file_name,
        'record_date', record.record_date,
        'storage_path', record.storage_path,
        'legacy_reference', record.legacy_reference
      ) order by record.record_date desc nulls last, record.created_at desc)
      from jsonb_array_elements(appointment_row.attached_reports) attached(value)
      join public.health_records record
        on record.id::text = (attached.value ->> 'recordId')
       and record.patient_id = appointment_row.patient_id
      where jsonb_typeof(attached.value) = 'object'
    ), '[]'::jsonb),
    'prescriptions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'diagnosis', prescription.diagnosis,
        'medicines', prescription.medicines,
        'tests', prescription.tests,
        'advice', prescription.advice,
        'issued_at', prescription.issued_at,
        'status', prescription.status
      ) order by prescription.issued_at desc)
      from public.prescriptions prescription
      where prescription.patient_id = appointment_row.patient_id
    ), '[]'::jsonb),
    'consultations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'status', previous.status,
        'reason', previous.reason,
        'mode', previous.mode,
        'starts_at', slot.starts_at,
        'created_at', previous.created_at
      ) order by slot.starts_at desc)
      from public.appointments previous
      join public.doctor_slots slot on slot.id = previous.slot_id
      where previous.patient_id = appointment_row.patient_id
        and previous.id <> appointment_row.id
        and previous.status in ('Awaiting Prescription', 'Completed')
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.get_consultation_medical_history(uuid)
  from public, anon, authenticated;
grant execute on function public.get_consultation_medical_history(uuid)
  to authenticated;
