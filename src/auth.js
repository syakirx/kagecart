const crypto = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, cleanExpiredSessions, getSetting } = require('./db');
const { detectRegion } = require('./regions');

const router = express.Router();
const SESSION_COOKIE = 'cp_session';
const SESSION_DAYS = Math.max(1, Number(process.env.SESSION_DAYS) || 30);
const COOKIE_SECURE = String(process.env.COOKIE_SECURE || 'false').toLowerCase() === 'true';

// Simple in-memory per-IP rate limiter to mitigate brute-force login & signup spam
function createRateLimiter({ windowMs, max, message }) {
  const hits = new Map();
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const rec = hits.get(ip);
    if (!rec || now > rec.resetAt) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      if (hits.size > 5000) {
        for (const [k, v] of hits.entries()) {
          if (now > v.resetAt) hits.delete(k);
        }
      }
      return next();
    }
    rec.count += 1;
    if (rec.count > max) {
      const retrySec = Math.ceil((rec.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({ error: message });
    }
    return next();
  };
}

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many login attempts. Please try again in 15 minutes.'
});

const registerLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 8,
  message: 'Too many registration attempts from this IP. Please try again later.'
});

function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function createSession(res, userId) {
  cleanExpiredSessions();
  const token = generateToken(32);
  const expiresDate = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const expiresIso = expiresDate.toISOString().replace('T', ' ').slice(0, 19);

  db.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(token, userId, expiresIso);

  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE,
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    path: '/'
  });
  return token;
}

function getSessionUser(req) {
  const token = req.cookies && req.cookies[SESSION_COOKIE];
  if (!token) return null;

  const row = db.prepare(`
    SELECT u.id, u.username, u.email, u.display_name, u.default_region, u.sync_token, u.is_admin, u.is_active, u.created_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND datetime(s.expires_at) > datetime('now') AND u.is_active = 1
  `).get(token);

  return row || null;
}

function requireAuth(req, res, next) {
  const user = getSessionUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || !req.user.is_admin) {
    return res.status(403).json({ error: 'Administrator privileges required.' });
  }
  next();
}

function resolveUserFromAuthOrSyncToken(req) {
  const sessionUser = getSessionUser(req);
  if (sessionUser) return sessionUser;

  const syncToken =
    req.headers['x-sync-token'] ||
    (req.body && req.body.token) ||
    req.query.token;

  if (!syncToken || typeof syncToken !== 'string') return null;

  const row = db.prepare(`
    SELECT id, username, email, display_name, default_region, sync_token, is_admin, is_active, created_at
    FROM users
    WHERE sync_token = ? AND is_active = 1
  `).get(syncToken.trim());

  return row || null;
}

function sanitizeUser(u) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    displayName: u.display_name,
    defaultRegion: u.default_region,
    syncToken: u.sync_token,
    isAdmin: Boolean(u.is_admin),
    isActive: u.is_active !== 0,
    createdAt: u.created_at
  };
}

// GET /api/auth/config — Public auth config
router.get('/config', (_req, res) => {
  res.json({
    allowRegistration: getSetting('allow_registration', 'true') === 'true'
  });
});

// POST /api/auth/register
router.post('/register', registerLimiter, (req, res) => {
  if (getSetting('allow_registration', 'true') !== 'true') {
    return res.status(403).json({ error: 'New registrations are currently disabled by the administrator.' });
  }
  const { email, password, displayName, defaultRegion } = req.body || {};

  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPassword = String(password || '');
  const fallbackDisplay = cleanEmail.includes('@') ? cleanEmail.split('@')[0] : cleanEmail;
  const cleanDisplay = String(displayName || fallbackDisplay).trim();

  if (!cleanEmail || cleanEmail.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }
  if (cleanPassword.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }

  const cleanUsername = cleanEmail;

  const existing = db.prepare(
    `SELECT id FROM users WHERE username = ? OR email = ?`
  ).get(cleanUsername, cleanEmail);

  if (existing) {
    return res.status(409).json({ error: 'That username or email is already registered.' });
  }

  const region = detectRegion(defaultRegion || 'MY').code;
  const passwordHash = bcrypt.hashSync(cleanPassword, 10);
  const syncToken = generateToken(24);
  const hasAdmin = db.prepare(`SELECT 1 FROM users WHERE is_admin = 1 LIMIT 1`).get();
  const isFirstAdmin = hasAdmin ? 0 : 1;

  const result = db.prepare(`
    INSERT INTO users (username, email, display_name, password_hash, default_region, sync_token, is_admin, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `).run(cleanUsername, cleanEmail, cleanDisplay || cleanUsername, passwordHash, region, syncToken, isFirstAdmin);

  const user = db.prepare(`
    SELECT id, username, email, display_name, default_region, sync_token, is_admin, is_active, created_at
    FROM users WHERE id = ?
  `).get(result.lastInsertRowid);

  createSession(res, user.id);
  return res.status(201).json({ user: sanitizeUser(user) });
});

// POST /api/auth/login
router.post('/login', loginLimiter, (req, res) => {
  const { identifier, username, password } = req.body || {};
  const loginId = String(identifier || username || '').trim();
  const cleanPassword = String(password || '');

  if (!loginId || !cleanPassword) {
    return res.status(400).json({ error: 'Username/email and password are required.' });
  }

  const user = db.prepare(`
    SELECT id, username, email, display_name, password_hash, default_region, sync_token, is_admin, is_active, created_at
    FROM users
    WHERE username = ? OR email = ?
  `).get(loginId, loginId.toLowerCase());

  if (!user || !bcrypt.compareSync(cleanPassword, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid username/email or password.' });
  }
  if (!user.is_active) {
    return res.status(403).json({ error: 'This account has been disabled by an administrator.' });
  }

  createSession(res, user.id);
  return res.json({ user: sanitizeUser(user) });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  const token = req.cookies && req.cookies[SESSION_COOKIE];
  if (token) {
    db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
  }
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  return res.json({ ok: true });
});

// GET /api/auth/me
router.get('/me', (req, res) => {
  const user = getSessionUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Not signed in' });
  }
  return res.json({ user: sanitizeUser(user) });
});

// PATCH /api/auth/profile
router.patch('/profile', requireAuth, (req, res) => {
  const { displayName, defaultRegion } = req.body || {};
  const nextDisplay = displayName ? String(displayName).trim().slice(0, 60) : req.user.display_name;
  const nextRegion = defaultRegion ? detectRegion(defaultRegion).code : req.user.default_region;

  db.prepare(`UPDATE users SET display_name = ?, default_region = ? WHERE id = ?`)
    .run(nextDisplay, nextRegion, req.user.id);

  const updated = db.prepare(`
    SELECT id, username, email, display_name, default_region, sync_token, created_at
    FROM users WHERE id = ?
  `).get(req.user.id);

  return res.json({ user: sanitizeUser(updated) });
});

// POST /api/auth/regenerate-token
router.post('/regenerate-token', requireAuth, (req, res) => {
  const nextToken = generateToken(24);
  db.prepare(`UPDATE users SET sync_token = ? WHERE id = ?`).run(nextToken, req.user.id);
  return res.json({ syncToken: nextToken });
});

module.exports = {
  router,
  requireAuth,
  requireAdmin,
  getSessionUser,
  resolveUserFromAuthOrSyncToken,
  generateToken
};
