drop policy if exists "Assigned consultation participants receive signaling" on realtime.messages;
drop policy if exists "Assigned consultation participants send signaling" on realtime.messages;
drop policy if exists "Users receive own application sync channel" on realtime.messages;
drop policy if exists "Users send on own application sync channel" on realtime.messages;

create policy "Users receive own application sync channel"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and (select realtime.topic()) = 'mediconnect-' || auth.uid()::text
  );

create policy "Users send on own application sync channel"
  on realtime.messages for insert to authenticated
  with check (
    realtime.messages.extension in ('broadcast', 'presence')
    and (select realtime.topic()) = 'mediconnect-' || auth.uid()::text
  );

create policy "Assigned consultation participants receive signaling"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and exists (
      select 1
      from public.appointments appointment
      where 'consultation:' || appointment.id::text = (select realtime.topic())
        and appointment.status = 'InProgress'
        and auth.uid() in (appointment.patient_id, appointment.doctor_id)
    )
  );

create policy "Assigned consultation participants send signaling"
  on realtime.messages for insert to authenticated
  with check (
    realtime.messages.extension = 'broadcast'
    and exists (
      select 1
      from public.appointments appointment
      where 'consultation:' || appointment.id::text = (select realtime.topic())
        and appointment.status = 'InProgress'
        and auth.uid() in (appointment.patient_id, appointment.doctor_id)
    )
  );
