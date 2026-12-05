import { HttpError } from '../utils/http-error.js';

export function notFound(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'The requested endpoint was not found.' } });
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  const status = error instanceof HttpError ? error.status : 500;
  const code = error instanceof HttpError ? error.code : 'INTERNAL_ERROR';
  const message = status === 500 ? 'An unexpected server error occurred.' : error.message;
  if (status === 500) console.error(error);
  res.status(status).json({ error: { code, message } });
}
