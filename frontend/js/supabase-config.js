import { createClient } from '@supabase/supabase-js';
import { apiRequest } from './api-client.js';

const { VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY } = import.meta.env;

if (!VITE_SUPABASE_URL || !VITE_SUPABASE_PUBLISHABLE_KEY) {
  throw new Error('Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in the frontend environment.');
}

window.supabase = { createClient };
window.MEDICONNECT_API_REQUEST = apiRequest;
window.MEDICONNECT_API_CONFIGURED = Boolean(import.meta.env.VITE_API_URL);
window.MEDICONNECT_SUPABASE_CONFIG = Object.freeze({
  url: VITE_SUPABASE_URL,
  anonKey: VITE_SUPABASE_PUBLISHABLE_KEY
});
