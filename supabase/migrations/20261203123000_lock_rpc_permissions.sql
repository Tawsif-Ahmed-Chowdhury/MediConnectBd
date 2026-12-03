revoke all on function public.admin_cancel_appointment(uuid) from public, anon, authenticated;
grant execute on function public.admin_cancel_appointment(uuid) to authenticated;

revoke all on function public.verify_prescription(text, text) from public, anon, authenticated;
grant execute on function public.verify_prescription(text, text) to anon, authenticated;
