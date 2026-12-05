# MediConnectBd

MediConnectBd is a Vite multi-page healthcare application with a small Express API boundary. Supabase remains the authentication, database, Row Level Security, Realtime, and private file storage provider.

## Architecture

- `frontend/` contains the existing HTML pages, CSS, and browser JavaScript. Authentication remains in Supabase Auth. Existing table access, business mutations, database RPC calls, Realtime, QR generation, and private file operations remain in the browser under the existing RLS and Storage policies.
- `backend/` contains the Express REST API. `GET /api/health` is the deployed service health check. Token verification and database-backed role middleware are provided for any future route that is proven to need server execution. The API does not use a service-role key.
- `supabase/` retains the existing migrations, seed data, and local Supabase configuration unchanged. Apply the existing migrations through the Supabase CLI as before; this refactor adds no database objects.

The current application does not have operations that require a privileged application server: its sensitive transitions are already implemented as database RPCs and enforced by RLS. Duplicating them in Express would risk weakening those controls or changing established contracts. Use `frontend/js/api-client.js` for future API requests and pass the current Supabase access token for authenticated endpoints.

## Local development

1. Copy `frontend/.env.example` to `frontend/.env` and set `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_API_URL=http://localhost:3000`.
2. Copy `backend/.env.example` to `backend/.env` and set matching `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `ALLOWED_ORIGINS=http://localhost:5173`.
3. In `frontend/`, run `npm install` and `npm run dev`.
4. In `backend/`, run `npm install` and `npm run dev`.
5. Add the local frontend login/callback URL (for example `http://localhost:5173/login.html`) to Supabase Authentication URL Configuration.

The browser publishable key is expected to be public and is restricted by Supabase RLS. Never put a Supabase secret or service-role key in a `VITE_` variable or frontend file. The backend accepts the Supabase anon key only to verify access tokens and perform caller-scoped profile reads.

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
- Set `NODE_ENV=production`, `ALLOWED_ORIGINS` to the exact deployed Vercel origin (comma-separated if multiple trusted origins are used), `SUPABASE_URL`, and `SUPABASE_ANON_KEY`. Render supplies `PORT` automatically; the server binds to it.
- Check `https://<render-service>/api/health` after deployment.

### Supabase

- Preserve the current project, schema, RLS policies, RPCs, and `patient-health-records` storage bucket. No migration is needed for this refactor.
- In Authentication → URL Configuration, set the deployed Vercel site URL and add its login redirect URL (for example `https://<vercel-domain>/login.html`). Retain any required local URLs for development.
- Keep the publishable key in Vercel frontend environment settings. Store the anon key in Render backend settings. Do not configure a service-role key unless a separately reviewed requirement needs it.

## Build

From `frontend/`, run `npm run build`. The build output is `frontend/dist/`.
