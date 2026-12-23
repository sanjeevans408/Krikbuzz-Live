import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { UserRow } from './db.js';

const DEVELOPMENT_JWT_SECRET = 'krikbuzz-live-dev-secret-change-in-prod';
const configuredJwtSecret = process.env.JWT_SECRET?.trim();
const isProduction = process.env.NODE_ENV === 'production';

if (
  isProduction &&
  (
    !configuredJwtSecret ||
    configuredJwtSecret.length < 32 ||
    configuredJwtSecret === DEVELOPMENT_JWT_SECRET ||
    configuredJwtSecret.toLowerCase().startsWith('replace-with')
  )
) {
  throw new Error('Set JWT_SECRET to at least 32 non-default characters in production');
}

const JWT_SECRET = configuredJwtSecret || DEVELOPMENT_JWT_SECRET;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const pad = 4 - (input.length % 4 || 4);
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad === 4 ? 0 : pad);
  return Buffer.from(normalized, 'base64').toString('utf8');
}

export function signToken(user: AuthUser, expiresInSec = 60 * 60 * 24 * 7): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      iat: now,
      exp: now + expiresInSec,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const sig = base64UrlEncode(crypto.createHmac('sha256', JWT_SECRET).update(signingInput).digest());
  return `${signingInput}.${sig}`;
}

export function verifyToken(token: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest(),
  );
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(base64UrlDecode(payload)) as {
      sub: string;
      email: string;
      name: string;
      role: 'fan' | 'admin';
      exp: number;
    };
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return {
      id: parsed.sub,
      email: parsed.email,
      name: parsed.name,
      role: parsed.role,
    };
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim() || null;
}

export function requireAuth(db: DatabaseSync) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const decoded = verifyToken(token);
    if (!decoded) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    const row = db
      .prepare('SELECT id, email, name, role FROM users WHERE id = ?')
      .get(decoded.id) as Pick<UserRow, 'id' | 'email' | 'name' | 'role'> | undefined;
    if (!row) {
      res.status(401).json({ error: 'User not found' });
      return;
    }
    req.user = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
    };
    next();
  };
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin role required' });
    return;
  }
  next();
}

export function seedUsers(db: DatabaseSync): void {
  const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live';
  const configuredAdminPassword = process.env.ADMIN_PASSWORD;
  if (
    isProduction &&
    (
      !configuredAdminPassword ||
      configuredAdminPassword.length < 12 ||
      configuredAdminPassword === 'Admin@1234' ||
      configuredAdminPassword.toLowerCase().startsWith('replace-with')
    )
  ) {
    throw new Error('Set ADMIN_PASSWORD to at least 12 non-default characters in production');
  }

  const adminPassword = configuredAdminPassword ?? 'Admin@1234';
  const existingSeedAdmin = db
    .prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .get('admin@krikbuzz.live') as Pick<UserRow, 'id' | 'password_hash'> | undefined;
  if (isProduction && existingSeedAdmin && verifyPassword('Admin@1234', existingSeedAdmin.password_hash)) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
      .run(hashPassword(adminPassword), existingSeedAdmin.id);
  }

  const existingAdmin = db.prepare('SELECT id FROM users WHERE email = ?').get(adminEmail);
  if (!existingAdmin) {
    db.prepare(
      'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      crypto.randomUUID(),
      adminEmail,
      hashPassword(adminPassword),
      'Match Referee (Admin)',
      'admin',
      new Date().toISOString(),
    );
  }

  const fanEmail = 'fan@krikbuzz.live';
  const existingFan = db.prepare('SELECT id FROM users WHERE email = ?').get(fanEmail);
  if (!existingFan) {
    db.prepare(
      'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      crypto.randomUUID(),
      fanEmail,
      hashPassword('Fan@1234'),
      'Virat Fan',
      'fan',
      new Date().toISOString(),
    );
  }
}
