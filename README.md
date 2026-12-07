# MediConnectBd

MediConnectBd is a Vite multi-page healthcare application with a small Express API boundary. Supabase remains the authentication, database, Row Level Security, Realtime, and private file storage provider.

## Architecture

- `frontend/` contains the HTML pages, CSS, and browser JavaScript. Consultation media uses peer-to-peer WebRTC; Supabase Realtime Broadcast carries only call signaling and is restricted to the appointment's assigned patient and doctor.
- `backend/` contains the Express REST API. `GET /api/health` is the service health check. Authenticated calls to `/api/consultations/:id/ice-servers` verify active appointment access and return short-lived TURN credentials when configured. The API does not use a service-role key.
- `supabase/` contains the schema and RLS policies. Apply all migrations through the Supabase CLI; the consultation signaling migration adds participant-scoped Realtime policies.

Prescription submission and appointment transitions remain database RPCs enforced by RLS. TURN credentials are generated server-side from the configured shared secret and are short-lived; never put the TURN shared secret in a `VITE_` variable or frontend file.

## Local development

1. Copy `frontend/.env.example` to `frontend/.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Set `VITE_API_URL=http://localhost:3000` when using the backend for short-lived TURN credentials.
2. Copy `backend/.env.example` to `backend/.env` and set matching `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `ALLOWED_ORIGINS=http://localhost:5173`. Configure `TURN_URLS` and `TURN_SHARED_SECRET` with your coturn-compatible TURN service for reliable calls across restrictive networks; `TURN_CREDENTIAL_TTL_SECONDS` controls the lifetime of issued credentials.
3. In `frontend/`, run `npm install` and `npm run dev`.
4. In `backend/`, run `npm install` and `npm run dev`.
5. Add the local frontend login/callback URL (for example `http://localhost:5173/login.html`) to Supabase Authentication URL Configuration.
6. In Supabase Realtime settings, disable public channel access so the private appointment-scoped signaling policies are enforced. Configure the local and deployed frontend origins and HTTPS as usual; browsers require a secure context for camera and microphone access.

Without `VITE_API_URL` or TURN configured, calls use STUN and may fail on restrictive networks. TURN media is relayed by your configured TURN provider; with direct peer-to-peer ICE routes, the participants may see each other's network addresses. Calls are not recorded by this application.

The browser publishable key is expected to be public and is restricted by Supabase RLS. Never put a Supabase secret or service-role key in a `VITE_` variable or frontend file. The backend accepts the Supabase anon key only to verify access tokens and perform caller-scoped database reads.

## Deployment

### Vercel frontend

- Set the Vercel project root directory to `frontend`.
- Build command: `npm install && npm run build`.
- Output directory: `dist`.
- Set `VITE_API_URL` to the Render API origin, `VITE_SUPABASE_URL` to the Supabase project URL, and `VITE_SUPABASE_PUBLISHABLE_KEY` to the project's publishable key.
- Deploy. Vite discovers every root HTML page as a separate production entry, preserving the current `.html` navigation paths.

### Render backend

- Create a Web Service with root directory `backend`.
- Build command: `npm install`.
- Start command: `npm start`.
- Set `NODE_ENV=production`, `ALLOWED_ORIGINS` to the exact deployed Vercel origin (comma-separated if multiple trusted origins are used), `SUPABASE_URL`, and `SUPABASE_ANON_KEY`. Add `TURN_URLS`, `TURN_SHARED_SECRET`, and `TURN_CREDENTIAL_TTL_SECONDS` for calls that need a relay. Render supplies `PORT` automatically; the server binds to it.
- Check `https://<render-service>/api/health` after deployment.

### Supabase

- Apply all migrations, including consultation RPC permissions and appointment-scoped Realtime signaling policies. In Realtime settings, disable public channel access to enforce private-channel policies.
- In Authentication → URL Configuration, set the deployed Vercel site URL and add its login redirect URL (for example `https://<vercel-domain>/login.html`). Retain any required local URLs for development.
- Keep the publishable key in Vercel frontend environment settings. Store the anon key in Render backend settings. Do not configure a service-role key unless a separately reviewed requirement needs it.

## Build

From `frontend/`, run `npm run build`. The build output is `frontend/dist/`.
