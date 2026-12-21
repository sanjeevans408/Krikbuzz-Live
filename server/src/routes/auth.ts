import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  hashPassword,
  verifyPassword,
  signToken,
  requireAuth,
  type AuthRequest,
} from '../auth.js';
import type { UserRow } from '../db.js';

export function createAuthRouter(db: DatabaseSync): Router {
  const router = Router();

  router.post('/signup', (req, res) => {
    const { email, password, name } = req.body ?? {};
    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      typeof name !== 'string' ||
      !email.includes('@') ||
      password.length < 6 ||
      name.trim().length === 0
    ) {
      res.status(400).json({
        error: 'Valid email, name, and password (min 6 chars) are required',
      });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (existing) {
      res.status(409).json({ error: 'Email already registered' });
      return;
    }

    const user = {
      id: crypto.randomUUID(),
      email: normalizedEmail,
      name: name.trim(),
      role: 'fan' as const, // Always enforce 'fan' on public signup
    };

    db.prepare(
      'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      user.id,
      user.email,
      hashPassword(password),
      user.name,
      user.role,
      new Date().toISOString(),
    );

    const token = signToken(user);
    res.status(201).json({ token, user });
  });

  router.post('/login', (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail) as
      | UserRow
      | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const user = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
    };
    const token = signToken(user);
    res.json({ token, user });
  });

  router.get('/me', requireAuth(db), (req: AuthRequest, res) => {
    res.json({ user: req.user });
  });

  return router;
}
