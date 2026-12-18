import { randomBytes } from 'node:crypto';

export type SessionKind = 'passenger' | 'driver' | 'admin';

export interface AuthSession {
  token: string;
  kind: SessionKind;
  userId: number | string;
  username: string;
  displayName: string;
  employeePositionId?: number;
  expiresAt: number;
}

const SESSION_LIFETIME_MS = 12 * 60 * 60 * 1000;
const sessions = new Map<string, AuthSession>();

export function createSession(session: Omit<AuthSession, 'token' | 'expiresAt'>): AuthSession {
  const token = randomBytes(32).toString('base64url');
  const value: AuthSession = {
    ...session,
    token,
    expiresAt: Date.now() + SESSION_LIFETIME_MS,
  };
  sessions.set(token, value);
  return value;
}

export function getSession(token: string): AuthSession | undefined {
  const value = sessions.get(token);
  if (!value) return undefined;
  if (value.expiresAt <= Date.now()) {
    sessions.delete(token);
    return undefined;
  }
  return value;
}

export function deleteSession(token: string): void {
  sessions.delete(token);
}

export function publicSession(session: AuthSession) {
  return {
    kind: session.kind,
    user_id: session.userId,
    username: session.username,
    name: session.displayName,
    expires_at: new Date(session.expiresAt).toISOString(),
  };
}
