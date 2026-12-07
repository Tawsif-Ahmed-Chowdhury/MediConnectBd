create function public.get_consultation_medical_history(target_appointment_id uuid)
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

create function public.set_doctor_slot_availability(target_slot_id uuid, make_available boolean)
returns public.doctor_slots
language plpgsql
security definer
set search_path = public
as $$
declare
  slot_row public.doctor_slots;
begin
  if auth.uid() is null
    or public.current_user_role() is distinct from 'doctor'
    or not public.is_approved_doctor(auth.uid()) then
    raise exception 'Only approved doctors can manage slot availability';
  end if;
  if make_available is null then
    raise exception 'Choose whether the slot should be available';
  end if;

  select * into slot_row
  from public.doctor_slots
  where id = target_slot_id
    and doctor_id = auth.uid()
  for update;
  if not found then
    raise exception 'Slot was not found for this doctor';
  end if;
  if slot_row.status = 'held' or slot_row.held_by_appointment_id is not null then
    raise exception 'A held slot cannot be changed; resolve its consultation first';
  end if;
  if slot_row.starts_at <= now() then
    raise exception 'Past slots cannot be changed';
  end if;

  update public.doctor_slots
  set status = case when make_available then 'available' else 'unavailable' end
  where id = target_slot_id
  returning * into slot_row;
  return slot_row;
end;
$$;

revoke all on function public.set_doctor_slot_availability(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.set_doctor_slot_availability(uuid, boolean)
  to authenticated;
