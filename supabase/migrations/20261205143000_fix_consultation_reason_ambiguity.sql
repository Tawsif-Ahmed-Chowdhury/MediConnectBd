create or replace function public.respond_to_consultation(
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
    if not found
      or slot_row.starts_at <= now()
      or not (
        (slot_row.status = 'available' and slot_row.held_by_appointment_id is null)
        or (slot_row.status = 'held' and slot_row.held_by_appointment_id = target_appointment_id)
      ) then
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
      set status = 'Rejected', decision_reason = nullif(trim($3), '')
      where id = target_appointment_id
      returning * into appointment_row;
    update public.doctor_slots
      set status = 'available', held_by_appointment_id = null
      where id = appointment_row.slot_id
        and held_by_appointment_id = target_appointment_id;
  end if;
  return appointment_row;
end;
$$;
