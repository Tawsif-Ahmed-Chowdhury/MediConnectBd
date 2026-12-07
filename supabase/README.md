# Supabase Cloud setup

The browser app in `../frontend` uses Supabase Auth, the project database, and Supabase Realtime. It uses only the project's publishable key; never put a `service_role` or secret key in the frontend.

## Run the app locally

1. Copy `frontend/.env.example` to `frontend/.env` and set the Supabase URL and publishable key.
2. In `frontend`, run `npm install` and `npm run dev`.
3. Open `http://localhost:5173`.
4. In Supabase Dashboard → Authentication → URL Configuration, allow `http://127.0.0.1:5173/login.html` as a redirect URL. Enable email confirmation for account signup.

`frontend/js/supabase-config.js` reads `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Publishable keys are intended for browser use; Row Level Security is the access boundary.

## Database

The linked Cloud project is `ksmgeuszgacfmpvgzwer`. Apply future migrations from the repository root with:

```powershell
npx supabase db push --linked
```

The migrations create the schema, RLS policies, consultation RPCs, safe public prescription verification, Realtime publication entries, and curated medicine and diagnostic-test catalogs. The catalogs are not exhaustive; doctors can add custom non-controlled medicines and custom tests to a signed prescription. The Care Passport migration adds a private `patient-health-records` Storage bucket for PDF, JPG, and PNG files up to 5 MB. Existing report metadata is migrated as reference-only records because those old files were never stored. The `seed.sql` file can also be run repeatedly in the Supabase SQL Editor.

## First administrator

Public registration creates only Pending patient or doctor accounts. Create an account with the intended administrator email, confirm it, then promote that account in the Supabase SQL Editor after verifying the exact email:

```sql
update public.profiles
set role = 'admin', status = 'Active'
where email = 'your-admin-email@example.com';
```

Do not expose database passwords, access tokens, or service-role keys. Administrators approve patient and doctor accounts from the admin page; patients must be Verified and doctors Approved before booking or publishing slots.

## Current limits

- The publishable key is public by design. RLS and database-side transition functions enforce account and appointment access.
- Existing browser-only demo records are not imported into Supabase; the former demo logins are not cloud accounts.
- Care Passport access is limited to the approved doctor selected by the patient and the records individually selected for that share. Separately, an approved doctor assigned to an accepted, active consultation can view the patient's health summary, record metadata, prescription history, and prior consultation status/reason; each history retrieval is audit-logged. Private clinical notes are excluded. Active shares appear on that doctor's Care Passport page; share tokens are stored as hashes, expire within 30 days, and can be revoked. File links are short-lived; revocation cannot erase information already viewed, downloaded, or copied.
- Files attached to a new booking are uploaded to the patient's private health-record storage, then referenced by that appointment. The assigned doctor can open those files through short-lived links while the consultation is accepted and active. The uploaded records appear in the patient's Care Passport selection list, but must be separately selected and shared by the patient for Care Passport access. Existing bookings created before this change stored filenames only; their file contents must be uploaded again by the patient.
- Doctor recommendations match a specialty explicitly selected by the patient and optional fee, mode, language, and availability preferences. Symptom text is passed to the booking form as patient-entered notes; it is not interpreted to recommend a specialty or diagnose a condition.
- Doctors can publish a rolling 7-, 15-, or 30-day window from weekly working hours, optional daily breaks, 15-, 20-, 30-, or 45-minute appointment durations, and an optional daily appointment cap. One-time slots remain available for exceptions; doctors can block dates or individual times. Booking pages materialize the latest schedule as needed, show dates and morning/afternoon/evening times, and label unavailable slots. Database-side row locking and reservation transitions continue to prevent two patients from booking the same time.
- Medical history overviews organize patient-entered profile data, uploaded-record metadata, consultation entries, and prescription diagnoses. They are deterministic summaries of stored data, not AI analysis or clinical advice.
- Older booking attachments and report references may contain filenames only, with no underlying file; new booking attachments and Care Passport uploads are stored privately.
- Medical catalogs are common selections, not clinical guidance. Doctors remain responsible for verifying each medicine and test order; controlled medicines are blocked.
- The consultation room currently provides status and chat UI, not live audio/video transport.
- Medicine reminders run only while the site is open in a browser.
- Do not use real patient information until the full deployment, account-verification process, document storage, and production security controls have been independently reviewed.
