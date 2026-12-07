import { createHmac } from 'node:crypto';
import { env } from '../config/env.js';
import { HttpError } from '../utils/http-error.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function consultationIceServers(req, res, next) {
  try {
    if (!uuidPattern.test(req.params.id)) {
      throw new HttpError(400, 'A valid consultation ID is required.', 'INVALID_CONSULTATION_ID');
    }
    if (!req.auth.profile || !['doctor', 'patient'].includes(req.auth.profile.role)) {
      throw new HttpError(403, 'Only consultation participants can join a call.', 'FORBIDDEN');
    }

    const { data: appointment, error } = await req.auth.supabase
      .from('appointments')
      .select('id')
      .eq('id', req.params.id)
      .eq('status', 'InProgress')
      .maybeSingle();
    if (error) {
      throw new HttpError(503, 'Could not verify the active consultation.', 'CONSULTATION_LOOKUP_FAILED');
    }
    if (!appointment) {
      throw new HttpError(404, 'This active consultation is not available to your account.', 'CONSULTATION_NOT_FOUND');
    }

    const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
    const expiresAt = Math.floor(Date.now() / 1000) + env.TURN_CREDENTIAL_TTL_SECONDS;
    if (env.turnUrls.length) {
      const username = `${expiresAt}:${req.auth.user.id}`;
      const credential = createHmac('sha1', env.TURN_SHARED_SECRET).update(username).digest('base64');
      iceServers.push({
        urls: env.turnUrls,
        username,
        credential
      });
    }

    res.set('Cache-Control', 'no-store').status(200).json({
      data: {
        iceServers,
        credentialExpiresAt: env.turnUrls.length
          ? new Date(expiresAt * 1000).toISOString()
          : null
      }
    });
  } catch (error) {
    next(error);
  }
}
