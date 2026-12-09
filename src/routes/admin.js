const fs = require('node:fs');
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, dbPath, getSetting, setSetting } = require('../db');
const { requireAuth, requireAdmin, generateToken } = require('../auth');
const { detectRegion } = require('../regions');

const router = express.Router();

router.use(requireAuth, requireAdmin);

// GET /api/admin/overview
router.get('/overview', (_req, res) => {
  const users = db.prepare(`
    SELECT
      u.id, u.username, u.email, u.display_name, u.default_region,
      u.is_admin, u.is_active, u.created_at,
      (SELECT COUNT(*) FROM cart_items c WHERE c.user_id = u.id AND c.in_cart = 1) AS active_items,
      (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS orders_count,
      (SELECT MAX(created_at) FROM sync_logs s WHERE s.user_id = u.id) AS last_sync_at
    FROM users u
    ORDER BY u.is_admin DESC, u.id ASC
  `).all();

  const totalItems = db.prepare(`SELECT COUNT(*) AS cnt FROM cart_items`).get().cnt;
  const totalOrders = db.prepare(`SELECT COUNT(*) AS cnt FROM orders`).get().cnt;
  const totalSyncs = db.prepare(`SELECT COUNT(*) AS cnt FROM sync_logs`).get().cnt;

  let dbSizeBytes = 0;
  try {
    dbSizeBytes = fs.statSync(dbPath).size;
  } catch (_) {}

  res.json({
    settings: {
      allowRegistration: getSetting('allow_registration', 'true') === 'true'
    },
    stats: {
      totalUsers: users.length,
      activeUsers: users.filter((u) => u.is_active).length,
      totalItems,
      totalOrders,
      totalSyncs,
      dbSizeBytes
    },
    users: users.map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email,
      displayName: u.display_name,
      defaultRegion: u.default_region,
      isAdmin: Boolean(u.is_admin),
      isActive: Boolean(u.is_active),
      createdAt: u.created_at,
      activeItems: u.active_items,
      ordersCount: u.orders_count,
      lastSyncAt: u.last_sync_at
    }))
  });
});

// PATCH /api/admin/settings
router.patch('/settings', (req, res) => {
  const { allowRegistration } = req.body || {};
  if (typeof allowRegistration === 'boolean') {
    setSetting('allow_registration', allowRegistration ? 'true' : 'false');
  }
  res.json({
    ok: true,
    settings: {
      allowRegistration: getSetting('allow_registration', 'true') === 'true'
    }
  });
});

// POST /api/admin/users — Create a user directly (email as username)
router.post('/users', (req, res) => {
  const { email, displayName, password, defaultRegion, isAdmin } = req.body || {};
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
    return res.status(409).json({ error: 'That username or email already exists.' });
  }

  const region = detectRegion(defaultRegion || 'MY').code;
  const hash = bcrypt.hashSync(cleanPassword, 10);
  const syncToken = generateToken(24);

  const info = db.prepare(`
    INSERT INTO users (username, email, display_name, password_hash, default_region, sync_token, is_admin, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `).run(cleanUsername, cleanEmail, cleanDisplay || cleanUsername, hash, region, syncToken, isAdmin ? 1 : 0);

  return res.status(201).json({ ok: true, userId: info.lastInsertRowid });
});

// PATCH /api/admin/users/:id — Update role, active status, or reset password
router.patch('/users/:id', (req, res) => {
  const targetId = Number(req.params.id);
  const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId);
  if (!target) return res.status(404).json({ error: 'User not found.' });

  const { isAdmin, isActive, newPassword } = req.body || {};

  if (targetId === req.user.id) {
    if (isAdmin === false) {
      return res.status(400).json({ error: 'You cannot remove your own admin privileges.' });
    }
    if (isActive === false) {
      return res.status(400).json({ error: 'You cannot disable your own account.' });
    }
  }

  if (typeof isAdmin === 'boolean') {
    db.prepare(`UPDATE users SET is_admin = ? WHERE id = ?`).run(isAdmin ? 1 : 0, targetId);
  }

  if (typeof isActive === 'boolean') {
    db.prepare(`UPDATE users SET is_active = ? WHERE id = ?`).run(isActive ? 1 : 0, targetId);
    if (!isActive) {
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(targetId);
    }
  }

  if (newPassword !== undefined && newPassword !== '') {
    const cleanPass = String(newPassword);
    if (cleanPass.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }
    const hash = bcrypt.hashSync(cleanPass, 10);
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hash, targetId);
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(targetId);
  }

  res.json({ ok: true });
});

// DELETE /api/admin/users/:id
router.delete('/users/:id', (req, res) => {
  const targetId = Number(req.params.id);
  if (targetId === req.user.id) {
    return res.status(400).json({ error: 'You cannot delete your own admin account.' });
  }
  const info = db.prepare(`DELETE FROM users WHERE id = ?`).run(targetId);
  if (info.changes === 0) return res.status(404).json({ error: 'User not found.' });
  res.json({ ok: true });
});

module.exports = router;
