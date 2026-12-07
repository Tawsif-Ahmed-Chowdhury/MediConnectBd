import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  ALLOWED_ORIGINS: z.string().min(1),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  TURN_URLS: z.string().default(''),
  TURN_SHARED_SECRET: z.string().default(''),
  TURN_CREDENTIAL_TTL_SECONDS: z.coerce.number().int().min(300).max(86400).default(3600)
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
  throw new Error(`Invalid backend environment: ${details}`);
}
const turnUrls = parsed.data.TURN_URLS.split(',').map((url) => url.trim()).filter(Boolean);
if (Boolean(turnUrls.length) !== Boolean(parsed.data.TURN_SHARED_SECRET)) {
  throw new Error('TURN_URLS and TURN_SHARED_SECRET must both be configured to enable TURN.');
}

export const env = Object.freeze({
  ...parsed.data,
  allowedOrigins: parsed.data.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean),
  turnUrls
});
