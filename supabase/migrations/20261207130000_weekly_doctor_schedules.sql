alter table public.doctor_slots
  add column appointment_duration_minutes smallint not null default 30
    check (appointment_duration_minutes in (15, 20, 30, 45, 60)),
  add column generated_by_schedule boolean not null default false,
  add column day_blocked boolean not null default false;

create table public.doctor_schedule_settings (
  doctor_id uuid primary key references public.doctor_profiles (id) on delete cascade,
  slot_duration_minutes smallint not null default 30
    check (slot_duration_minutes in (15, 20, 30, 45)),
  booking_window_days smallint not null default 7
    check (booking_window_days in (7, 15, 30)),
  max_appointments_per_day smallint
    check (max_appointments_per_day between 1 and 60),
  updated_at timestamptz not null default now()
);

create table public.doctor_weekly_hours (
  doctor_id uuid not null references public.doctor_profiles (id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  break_start time,
  break_end time,
  primary key (doctor_id, weekday),
  check (start_time < end_time),
  check ((break_start is null) = (break_end is null)),
  check (
    break_start is null
    or (
      start_time <= break_start
      and break_start < break_end
      and break_end <= end_time
    )
  )
);

create table public.doctor_schedule_blocks (
  doctor_id uuid not null references public.doctor_profiles (id) on delete cascade,
  blocked_date date not null,
  created_at timestamptz not null default now(),
  primary key (doctor_id, blocked_date)
);

alter table public.doctor_schedule_settings enable row level security;
alter table public.doctor_weekly_hours enable row level security;
alter table public.doctor_schedule_blocks enable row level security;

create policy "Doctors read own schedule settings"
  on public.doctor_schedule_settings for select to authenticated
  using (doctor_id = auth.uid());
create policy "Doctors read own weekly hours"
  on public.doctor_weekly_hours for select to authenticated
  using (doctor_id = auth.uid());
create policy "Doctors read own schedule blocks"
  on public.doctor_schedule_blocks for select to authenticated
  using (doctor_id = auth.uid());

revoke all on public.doctor_schedule_settings, public.doctor_weekly_hours,
  public.doctor_schedule_blocks from anon, authenticated;
grant select on public.doctor_schedule_settings, public.doctor_weekly_hours,
  public.doctor_schedule_blocks to authenticated;

create function public.sync_doctor_weekly_schedule_slots(
  target_doctor_id uuid,
  rebuild_open_slots boolean
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  schedule_settings public.doctor_schedule_settings;
  weekly_hours record;
  period_row record;
  slot_modes text[];
  today_in_dhaka date;
  scheduled_date date;
  day_offset integer;
  final_day_offset integer;
  daily_appointment_count integer;
  local_slot_start timestamp without time zone;
  local_slot_end timestamp without time zone;
  slot_interval interval;
  inserted_count integer := 0;
  inserted_for_period integer;
begin
  perform 1
  from public.doctor_profiles
  where id = target_doctor_id
  for update;

  select * into schedule_settings
  from public.doctor_schedule_settings
  where doctor_id = target_doctor_id
  for update;
  if not found then
    return 0;
  end if;

  select modes into slot_modes
  from public.doctor_profiles
  where id = target_doctor_id;
  if coalesce(cardinality(slot_modes), 0) = 0 then
    return 0;
  end if;

  if rebuild_open_slots then
    delete from public.doctor_slots
    where doctor_id = target_doctor_id
      and generated_by_schedule
      and status = 'available'
      and starts_at > now()
      and held_by_appointment_id is null;
  end if;

  today_in_dhaka := (now() at time zone 'Asia/Dhaka')::date;
  final_day_offset := schedule_settings.booking_window_days - 1;
  slot_interval := make_interval(mins => schedule_settings.slot_duration_minutes);

  for weekly_hours in
    select * from public.doctor_weekly_hours
    where doctor_id = target_doctor_id
    order by weekday
  loop
    for day_offset in 0..final_day_offset loop
      scheduled_date := today_in_dhaka + day_offset;
      if extract(dow from scheduled_date)::integer <> weekly_hours.weekday
        or exists (
          select 1 from public.doctor_schedule_blocks
          where doctor_id = target_doctor_id and blocked_date = scheduled_date
        ) then
        continue;
      end if;
      select
        (
          select count(*)::integer
          from public.appointments appointment
          join public.doctor_slots slot on slot.id = appointment.slot_id
          where appointment.doctor_id = target_doctor_id
            and appointment.status not in ('Rejected', 'Cancelled')
            and (slot.starts_at at time zone 'Asia/Dhaka')::date = scheduled_date
        ) + (
          select count(*)::integer
          from public.doctor_slots slot
          where slot.doctor_id = target_doctor_id
            and slot.status = 'available'
            and slot.starts_at > now()
            and (slot.starts_at at time zone 'Asia/Dhaka')::date = scheduled_date
        )
      into daily_appointment_count;

      for period_row in
        select periods.period_start, periods.period_end
        from (values
          (
            weekly_hours.start_time,
            coalesce(weekly_hours.break_start, weekly_hours.end_time)
          ),
          (
            coalesce(weekly_hours.break_end, weekly_hours.end_time),
            weekly_hours.end_time
          )
        ) as periods(period_start, period_end)
        where periods.period_start < periods.period_end
        order by periods.period_start
      loop
        local_slot_start := scheduled_date + period_row.period_start;
        local_slot_end := scheduled_date + period_row.period_end;
        while local_slot_start + slot_interval <= local_slot_end
          and (
            schedule_settings.max_appointments_per_day is null
            or daily_appointment_count < schedule_settings.max_appointments_per_day
          )
        loop
          if (local_slot_start at time zone 'Asia/Dhaka') > now() then
            insert into public.doctor_slots (
              doctor_id,
              starts_at,
              modes,
              appointment_duration_minutes,
              generated_by_schedule
            )
            values (
              target_doctor_id,
              local_slot_start at time zone 'Asia/Dhaka',
              slot_modes,
              schedule_settings.slot_duration_minutes,
              true
            )
            on conflict (doctor_id, starts_at) do nothing;
            get diagnostics inserted_for_period = row_count;
            inserted_count := inserted_count + inserted_for_period;
            daily_appointment_count := daily_appointment_count + inserted_for_period;
          end if;
          local_slot_start := local_slot_start + slot_interval;
        end loop;
      end loop;
    end loop;
  end loop;

  return inserted_count;
end;
$$;

create function public.save_doctor_weekly_schedule(
  target_slot_duration_minutes smallint,
  target_booking_window_days smallint,
  target_max_appointments_per_day smallint,
  target_weekly_hours jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slot_modes text[];
begin
  if auth.uid() is null
    or public.current_user_role() is distinct from 'doctor'
    or not public.is_approved_doctor(auth.uid()) then
    raise exception 'Only approved doctors can publish a weekly schedule';
  end if;
  perform 1
  from public.doctor_profiles
  where id = auth.uid()
  for update;
  if target_slot_duration_minutes is null
    or target_slot_duration_minutes not in (15, 20, 30, 45) then
    raise exception 'Choose a supported appointment duration';
  end if;
  if target_booking_window_days is null
    or target_booking_window_days not in (7, 15, 30) then
    raise exception 'Choose a supported booking window';
  end if;
  if target_max_appointments_per_day is not null
    and target_max_appointments_per_day not between 1 and 60 then
    raise exception 'The daily appointment limit must be between 1 and 60';
  end if;
  if target_weekly_hours is null or jsonb_typeof(target_weekly_hours) <> 'array' then
    raise exception 'Provide up to seven weekly working-day entries';
  end if;
  if jsonb_array_length(target_weekly_hours) > 7 then
    raise exception 'Provide up to seven weekly working-day entries';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(target_weekly_hours) as hours(
      weekday integer,
      start_time time,
      end_time time,
      break_start time,
      break_end time
    )
    where weekday is null
      or weekday not between 0 and 6
      or start_time is null
      or end_time is null
      or start_time >= end_time
      or ((break_start is null) <> (break_end is null))
      or (
        break_start is not null
        and (
          break_start < start_time
          or break_start >= break_end
          or break_end > end_time
        )
      )
  ) then
    raise exception 'Check each selected day’s hours and optional break';
  end if;
  if exists (
    select weekday
    from jsonb_to_recordset(target_weekly_hours) as hours(weekday integer)
    group by weekday
    having count(*) > 1
  ) then
    raise exception 'Each weekday can only have one working-hours entry';
  end if;

  select modes into slot_modes
  from public.doctor_profiles
  where id = auth.uid();
  if coalesce(cardinality(slot_modes), 0) = 0 then
    raise exception 'Add a consultation type to your doctor profile before publishing availability';
  end if;

  insert into public.doctor_schedule_settings (
    doctor_id, slot_duration_minutes, booking_window_days,
    max_appointments_per_day, updated_at
  )
  values (
    auth.uid(), target_slot_duration_minutes, target_booking_window_days,
    target_max_appointments_per_day, now()
  )
  on conflict (doctor_id) do update
  set slot_duration_minutes = excluded.slot_duration_minutes,
      booking_window_days = excluded.booking_window_days,
      max_appointments_per_day = excluded.max_appointments_per_day,
      updated_at = excluded.updated_at;

  delete from public.doctor_weekly_hours
  where doctor_id = auth.uid();
  insert into public.doctor_weekly_hours (
    doctor_id, weekday, start_time, end_time, break_start, break_end
  )
  select
    auth.uid(), hours.weekday, hours.start_time, hours.end_time,
    hours.break_start, hours.break_end
  from jsonb_to_recordset(target_weekly_hours) as hours(
    weekday smallint,
    start_time time,
    end_time time,
    break_start time,
    break_end time
  );

  return public.sync_doctor_weekly_schedule_slots(auth.uid(), true);
end;
$$;

create function public.ensure_doctor_schedule_slots(target_doctor_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to view appointment availability';
  end if;
  if public.current_user_role() = 'doctor' then
    if auth.uid() <> target_doctor_id or not public.is_approved_doctor(auth.uid()) then
      raise exception 'Doctors can only refresh their own approved schedule';
    end if;
  elsif public.current_user_role() = 'patient' then
    if not exists (
      select 1 from public.profiles
      where id = auth.uid() and status = 'Verified'
    ) then
      raise exception 'Only verified patients can view booking availability';
    end if;
  else
    raise exception 'This account cannot view booking availability';
  end if;
  if not public.is_approved_doctor(target_doctor_id) then
    raise exception 'The selected doctor is not approved';
  end if;

  return public.sync_doctor_weekly_schedule_slots(target_doctor_id, false);
end;
$$;

create function public.set_doctor_schedule_day_block(
  target_date date,
  block_date boolean
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  changed_count integer := 0;
  row_change_count integer;
begin
  if auth.uid() is null
    or public.current_user_role() is distinct from 'doctor'
    or not public.is_approved_doctor(auth.uid()) then
    raise exception 'Only approved doctors can block schedule dates';
  end if;
  perform 1
  from public.doctor_profiles
  where id = auth.uid()
  for update;
  if target_date is null or target_date < (now() at time zone 'Asia/Dhaka')::date then
    raise exception 'Choose today or a future date';
  end if;
  if block_date is null then
    raise exception 'Choose whether to block or reopen the date';
  end if;

  if block_date then
    insert into public.doctor_schedule_blocks (doctor_id, blocked_date)
    values (auth.uid(), target_date)
    on conflict (doctor_id, blocked_date) do nothing;

    update public.doctor_slots
    set status = 'unavailable', day_blocked = true
    where doctor_id = auth.uid()
      and (starts_at at time zone 'Asia/Dhaka')::date = target_date
      and starts_at > now()
      and status = 'available'
      and held_by_appointment_id is null;
    get diagnostics changed_count = row_count;
  else
    delete from public.doctor_schedule_blocks
    where doctor_id = auth.uid() and blocked_date = target_date;
    if not found then
      raise exception 'This date is not blocked';
    end if;

    delete from public.doctor_slots
    where doctor_id = auth.uid()
      and generated_by_schedule
      and day_blocked
      and status = 'unavailable'
      and (starts_at at time zone 'Asia/Dhaka')::date = target_date
      and held_by_appointment_id is null;

    update public.doctor_slots
    set status = 'available', day_blocked = false
    where doctor_id = auth.uid()
      and day_blocked
      and status = 'unavailable'
      and (starts_at at time zone 'Asia/Dhaka')::date = target_date
      and held_by_appointment_id is null;
    get diagnostics row_change_count = row_count;
    changed_count := changed_count + row_change_count;
    changed_count := changed_count + public.sync_doctor_weekly_schedule_slots(auth.uid(), false);
  end if;

  return changed_count;
end;
$$;

create or replace function public.set_doctor_slot_availability(
  target_slot_id uuid,
  make_available boolean
)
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
  perform 1
  from public.doctor_profiles
  where id = auth.uid()
  for update;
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
  if make_available and exists (
    select 1 from public.doctor_schedule_blocks
    where doctor_id = auth.uid()
      and blocked_date = (slot_row.starts_at at time zone 'Asia/Dhaka')::date
  ) then
    raise exception 'Unblock this date before reopening an individual slot';
  end if;

  update public.doctor_slots
  set status = case when make_available then 'available' else 'unavailable' end,
      day_blocked = false
  where id = target_slot_id
  returning * into slot_row;
  return slot_row;
end;
$$;

create function public.publish_doctor_one_off_slots(target_slots jsonb)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  doctor_modes text[];
  daily_limit smallint;
  slot_row record;
  requested_count integer;
  existing_count integer;
  inserted_count integer;
begin
  if auth.uid() is null
    or public.current_user_role() is distinct from 'doctor'
    or not public.is_approved_doctor(auth.uid()) then
    raise exception 'Only approved doctors can publish one-time appointments';
  end if;
  if target_slots is null or jsonb_typeof(target_slots) <> 'array' then
    raise exception 'Provide a list of one-time appointments';
  end if;
  if jsonb_array_length(target_slots) < 1 or jsonb_array_length(target_slots) > 12 then
    raise exception 'Publish between 1 and 12 one-time appointments';
  end if;

  perform 1
  from public.doctor_profiles
  where id = auth.uid()
  for update;

  select modes into doctor_modes
  from public.doctor_profiles
  where id = auth.uid();
  if coalesce(cardinality(doctor_modes), 0) = 0 then
    raise exception 'Add a consultation type to your doctor profile first';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(target_slots) as requested(
      starts_at timestamptz,
      modes text[],
      appointment_duration_minutes smallint
    )
    where starts_at is null
      or starts_at <= now()
      or modes is null
      or cardinality(modes) = 0
      or not (modes <@ doctor_modes)
      or appointment_duration_minutes is null
      or appointment_duration_minutes not in (15, 20, 30, 45, 60)
      or exists (
        select 1 from public.doctor_schedule_blocks block
        where block.doctor_id = auth.uid()
          and block.blocked_date = (requested.starts_at at time zone 'Asia/Dhaka')::date
      )
  ) then
    raise exception 'Check that each time is future, uses an enabled consultation type, and is not on a blocked date';
  end if;
  if exists (
    select starts_at
    from jsonb_to_recordset(target_slots) as requested(starts_at timestamptz)
    group by starts_at
    having count(*) > 1
  ) then
    raise exception 'A one-time schedule cannot contain duplicate appointment times';
  end if;

  select max_appointments_per_day into daily_limit
  from public.doctor_schedule_settings
  where doctor_id = auth.uid();

  for slot_row in
    select
      (requested.starts_at at time zone 'Asia/Dhaka')::date as appointment_date,
      count(*)::integer as requested_count
    from jsonb_to_recordset(target_slots) as requested(starts_at timestamptz)
    group by appointment_date
    order by appointment_date
  loop
    if daily_limit is not null then
      select
        (
          select count(*)::integer
          from public.appointments appointment
          join public.doctor_slots slot on slot.id = appointment.slot_id
          where appointment.doctor_id = auth.uid()
            and appointment.status not in ('Rejected', 'Cancelled')
            and (slot.starts_at at time zone 'Asia/Dhaka')::date = slot_row.appointment_date
        ) + (
          select count(*)::integer
          from public.doctor_slots slot
          where slot.doctor_id = auth.uid()
            and slot.status = 'available'
            and slot.starts_at > now()
            and (slot.starts_at at time zone 'Asia/Dhaka')::date = slot_row.appointment_date
        )
      into existing_count;
      if existing_count + slot_row.requested_count > daily_limit then
        raise exception 'This would exceed your daily appointment limit of %', daily_limit;
      end if;
    end if;
  end loop;

  insert into public.doctor_slots (
    doctor_id, starts_at, modes, appointment_duration_minutes
  )
  select
    auth.uid(), requested.starts_at, requested.modes,
    requested.appointment_duration_minutes
  from jsonb_to_recordset(target_slots) as requested(
    starts_at timestamptz,
    modes text[],
    appointment_duration_minutes smallint
  )
  order by requested.starts_at;
  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;

create or replace function public.guard_appointment_booking()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  selected_slot public.doctor_slots;
  daily_limit smallint;
  booked_count integer;
begin
  perform 1
  from public.doctor_profiles
  where id = new.doctor_id
  for update;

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

  select max_appointments_per_day into daily_limit
  from public.doctor_schedule_settings
  where doctor_id = new.doctor_id;
  if daily_limit is not null then
    select count(*)::integer into booked_count
    from public.appointments appointment
    join public.doctor_slots slot on slot.id = appointment.slot_id
    where appointment.doctor_id = new.doctor_id
      and appointment.status not in ('Rejected', 'Cancelled')
      and (slot.starts_at at time zone 'Asia/Dhaka')::date =
        (selected_slot.starts_at at time zone 'Asia/Dhaka')::date;
    if booked_count >= daily_limit then
      raise exception 'The doctor has reached the daily appointment limit for this date';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.sync_doctor_weekly_schedule_slots(uuid, boolean)
  from public, anon, authenticated;
revoke all on function public.save_doctor_weekly_schedule(smallint, smallint, smallint, jsonb)
  from public, anon, authenticated;
revoke all on function public.ensure_doctor_schedule_slots(uuid)
  from public, anon, authenticated;
revoke all on function public.set_doctor_schedule_day_block(date, boolean)
  from public, anon, authenticated;
revoke all on function public.set_doctor_slot_availability(uuid, boolean)
  from public, anon, authenticated;
revoke all on function public.publish_doctor_one_off_slots(jsonb)
  from public, anon, authenticated;
revoke insert on public.doctor_slots from authenticated;
revoke insert (doctor_id, starts_at, modes, appointment_duration_minutes)
  on public.doctor_slots from authenticated;
revoke update on public.doctor_slots from authenticated;
revoke update (starts_at, modes) on public.doctor_slots from authenticated;

grant execute on function public.save_doctor_weekly_schedule(smallint, smallint, smallint, jsonb)
  to authenticated;
grant execute on function public.ensure_doctor_schedule_slots(uuid)
  to authenticated;
grant execute on function public.set_doctor_schedule_day_block(date, boolean)
  to authenticated;
grant execute on function public.set_doctor_slot_availability(uuid, boolean)
  to authenticated;
grant execute on function public.publish_doctor_one_off_slots(jsonb)
  to authenticated;
