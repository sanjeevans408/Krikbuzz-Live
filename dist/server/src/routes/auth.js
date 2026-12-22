"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createAuthRouter = createAuthRouter;
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = require("express");
const auth_js_1 = require("../auth.js");
function createAuthRouter(db) {
    const router = (0, express_1.Router)();
    router.post('/signup', (req, res) => {
        const { email, password, name } = req.body ?? {};
        if (typeof email !== 'string' ||
            typeof password !== 'string' ||
            typeof name !== 'string' ||
            !email.includes('@') ||
            password.length < 6 ||
            name.trim().length === 0) {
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
            id: node_crypto_1.default.randomUUID(),
            email: normalizedEmail,
            name: name.trim(),
            role: 'fan', // Always enforce 'fan' on public signup
        };
        db.prepare('INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(user.id, user.email, (0, auth_js_1.hashPassword)(password), user.name, user.role, new Date().toISOString());
        const token = (0, auth_js_1.signToken)(user);
        res.status(201).json({ token, user });
    });
    router.post('/login', (req, res) => {
        const { email, password } = req.body ?? {};
        if (typeof email !== 'string' || typeof password !== 'string') {
            res.status(400).json({ error: 'Email and password are required' });
            return;
        }
        const normalizedEmail = email.trim().toLowerCase();
        const row = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);
        if (!row || !(0, auth_js_1.verifyPassword)(password, row.password_hash)) {
            res.status(401).json({ error: 'Invalid email or password' });
            return;
        }
        const user = {
            id: row.id,
            email: row.email,
            name: row.name,
            role: row.role,
        };
        const token = (0, auth_js_1.signToken)(user);
        res.json({ token, user });
    });
    router.get('/me', (0, auth_js_1.requireAuth)(db), (req, res) => {
        res.json({ user: req.user });
    });
    return router;
}
