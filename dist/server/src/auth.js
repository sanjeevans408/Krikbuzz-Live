"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.hashPassword = hashPassword;
exports.verifyPassword = verifyPassword;
exports.signToken = signToken;
exports.verifyToken = verifyToken;
exports.extractBearerToken = extractBearerToken;
exports.requireAuth = requireAuth;
exports.requireAdmin = requireAdmin;
exports.seedUsers = seedUsers;
const node_crypto_1 = __importDefault(require("node:crypto"));
const JWT_SECRET = process.env.JWT_SECRET ?? 'krikbuzz-live-dev-secret-change-in-prod';
function hashPassword(password) {
    const salt = node_crypto_1.default.randomBytes(16).toString('hex');
    const derived = node_crypto_1.default.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
}
function verifyPassword(password, stored) {
    const parts = stored.split(':');
    if (parts.length !== 2)
        return false;
    const [salt, hashHex] = parts;
    const derived = node_crypto_1.default.scryptSync(password, salt, 64);
    const storedBuf = Buffer.from(hashHex, 'hex');
    if (derived.length !== storedBuf.length)
        return false;
    return node_crypto_1.default.timingSafeEqual(derived, storedBuf);
}
function base64UrlEncode(input) {
    const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
    return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function base64UrlDecode(input) {
    const pad = 4 - (input.length % 4 || 4);
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad === 4 ? 0 : pad);
    return Buffer.from(normalized, 'base64').toString('utf8');
}
function signToken(user, expiresInSec = 60 * 60 * 24 * 7) {
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const now = Math.floor(Date.now() / 1000);
    const payload = base64UrlEncode(JSON.stringify({
        sub: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        iat: now,
        exp: now + expiresInSec,
    }));
    const signingInput = `${header}.${payload}`;
    const sig = base64UrlEncode(node_crypto_1.default.createHmac('sha256', JWT_SECRET).update(signingInput).digest());
    return `${signingInput}.${sig}`;
}
function verifyToken(token) {
    const parts = token.split('.');
    if (parts.length !== 3)
        return null;
    const [header, payload, sig] = parts;
    const expectedSig = base64UrlEncode(node_crypto_1.default.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest());
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !node_crypto_1.default.timingSafeEqual(sigBuf, expBuf)) {
        return null;
    }
    try {
        const parsed = JSON.parse(base64UrlDecode(payload));
        if (parsed.exp < Math.floor(Date.now() / 1000))
            return null;
        return {
            id: parsed.sub,
            email: parsed.email,
            name: parsed.name,
            role: parsed.role,
        };
    }
    catch {
        return null;
    }
}
function extractBearerToken(req) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer '))
        return null;
    return authHeader.slice(7).trim() || null;
}
function requireAuth(db) {
    return (req, res, next) => {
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
            .get(decoded.id);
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
function requireAdmin(req, res, next) {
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
function seedUsers(db) {
    const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live';
    const adminPassword = process.env.ADMIN_PASSWORD ?? 'Admin@1234';
    const existingAdmin = db.prepare('SELECT id FROM users WHERE email = ?').get(adminEmail);
    if (!existingAdmin) {
        db.prepare('INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(node_crypto_1.default.randomUUID(), adminEmail, hashPassword(adminPassword), 'Match Referee (Admin)', 'admin', new Date().toISOString());
    }
    const fanEmail = 'fan@krikbuzz.live';
    const existingFan = db.prepare('SELECT id FROM users WHERE email = ?').get(fanEmail);
    if (!existingFan) {
        db.prepare('INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(node_crypto_1.default.randomUUID(), fanEmail, hashPassword('Fan@1234'), 'Virat Fan', 'fan', new Date().toISOString());
    }
}
