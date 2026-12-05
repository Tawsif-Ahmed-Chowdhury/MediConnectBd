import { createClient } from '@supabase/supabase-js';
import { env } from '../config/env.js';
import { createUserClient } from '../config/supabase.js';
import { HttpError } from '../utils/http-error.js';

const authClient = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});

export async function authenticate(req, res, next) {
  try {
    const token = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) throw new HttpError(401, 'A valid bearer token is required.', 'UNAUTHENTICATED');

    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data.user) throw new HttpError(401, 'The access token is invalid or expired.', 'UNAUTHENTICATED');

    const supabase = createUserClient(token);
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('id, role, status')
      .eq('id', data.user.id)
      .maybeSingle();
    if (profileError) throw new HttpError(503, 'Could not verify the account profile.', 'PROFILE_LOOKUP_FAILED');

    req.auth = { user: data.user, profile, supabase };
    next();
  } catch (error) {
    next(error);
  }
}
