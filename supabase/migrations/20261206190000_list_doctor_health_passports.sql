create function public.get_doctor_health_passport_share_data(target_share_id uuid)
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
  where id = target_share_id
    and doctor_id = auth.uid()
    and revoked_at is null
    and expires_at > now()
  for update;
  if not found then
    raise exception 'This health passport is unavailable, expired, or revoked';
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

create function public.list_doctor_health_passport_shares()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.current_user_role() is distinct from 'doctor'
    or not public.is_approved_doctor(auth.uid()) then
    raise exception 'Only approved doctors can view shared health passports';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'share_id', share.id,
      'patient_name', profile.full_name,
      'include_health_profile', share.include_health_profile,
      'record_count', cardinality(share.record_ids),
      'prescription_count', cardinality(share.prescription_ids),
      'consultation_count', cardinality(share.appointment_ids),
      'expires_at', share.expires_at,
      'created_at', share.created_at,
      'last_accessed_at', share.last_accessed_at
    ) order by share.created_at desc)
    from public.health_record_shares share
    join public.profiles profile on profile.id = share.patient_id
    where share.doctor_id = auth.uid()
      and share.revoked_at is null
      and share.expires_at > now()
  ), '[]'::jsonb);
end;
$$;

create function public.get_doctor_health_passport_share(target_share_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.get_doctor_health_passport_share_data(target_share_id);
end;
$$;

create or replace function public.get_shared_health_passport(target_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  target_share_id uuid;
begin
  if public.current_user_role() is distinct from 'doctor'
    or not public.is_approved_doctor(auth.uid()) then
    raise exception 'Only approved doctors can view a shared health passport';
  end if;

  select share.id into target_share_id
  from public.health_record_shares share
  where share.token_hash = target_token_hash
    and share.doctor_id = auth.uid()
    and share.revoked_at is null
    and share.expires_at > now();
  if not found then
    raise exception 'This health passport link is invalid, expired, or revoked';
  end if;

  return public.get_doctor_health_passport_share_data(target_share_id);
end;
$$;

revoke all on function public.get_doctor_health_passport_share_data(uuid)
  from public, anon, authenticated;
revoke all on function public.list_doctor_health_passport_shares()
  from public, anon, authenticated;
revoke all on function public.get_doctor_health_passport_share(uuid)
  from public, anon, authenticated;
grant execute on function public.list_doctor_health_passport_shares() to authenticated;
grant execute on function public.get_doctor_health_passport_share(uuid) to authenticated;
