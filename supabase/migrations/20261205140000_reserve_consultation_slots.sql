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
  where id = new.slot_id
  for update;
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

create function public.reserve_appointment_slot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.doctor_slots
  set status = 'held', held_by_appointment_id = new.id
  where id = new.slot_id and status = 'available' and held_by_appointment_id is null;
  if not found then
    raise exception 'The requested time is no longer available';
  end if;
  return new;
end;
$$;

revoke all on function public.reserve_appointment_slot() from public, anon, authenticated;

create trigger appointments_reserve_slot
after insert on public.appointments
for each row execute function public.reserve_appointment_slot();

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
      set status = 'Rejected', decision_reason = nullif(trim(reason), '')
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
