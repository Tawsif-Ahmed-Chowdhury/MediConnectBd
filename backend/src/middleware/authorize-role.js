import { HttpError } from '../utils/http-error.js';

export function authorizeRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.auth?.profile || !allowedRoles.includes(req.auth.profile.role)) {
      return next(new HttpError(403, 'This account is not allowed to perform this action.', 'FORBIDDEN'));
    }
    next();
  };
}

export const requireAdmin = authorizeRole('admin');
