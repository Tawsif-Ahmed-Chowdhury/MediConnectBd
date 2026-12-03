grant insert (id, patient_id, doctor_id, slot_id, mode, reason, attached_reports, chat)
  on public.appointments to authenticated;
