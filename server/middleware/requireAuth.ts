import type { RequestHandler } from 'express';
import { HttpError } from '../http/errors';
import { AuthSession, getSession, SessionKind } from '../auth/sessions';

export function sessionFrom(response: import('express').Response): AuthSession {
  return response.locals.authSession as AuthSession;
}

export function requireAuth(kind?: SessionKind): RequestHandler {
  return (request, response, next) => {
    const authorization = request.header('authorization') ?? '';
    const match = /^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(authorization);
    const session = match ? getSession(match[1]) : undefined;
    if (!session || (kind && session.kind !== kind)) {
      next(new HttpError(401, 'Authentication required'));
      return;
    }
    response.locals.authSession = session;
    next();
  };
}
