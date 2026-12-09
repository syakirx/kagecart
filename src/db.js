const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, 'kagecart.db');
const legacyDbPath = path.join(dataDir, 'cartpulse.db');
if (!fs.existsSync(dbPath) && fs.existsSync(legacyDbPath)) {
  for (const suffix of ['', '-wal', '-shm']) {
    const src = `${legacyDbPath}${suffix}`;
    if (fs.existsSync(src)) {
      fs.renameSync(src, `${dbPath}${suffix}`);
    }
  }
  console.log('[DB] Migrated legacy cartpulse.db to kagecart.db');
}
const db = new DatabaseSync(dbPath);

// Performance and integrity pragmas
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA synchronous = NORMAL;
`);

// Schema initialization
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    default_region TEXT NOT NULL DEFAULT 'MY',
    sync_token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cart_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    external_key TEXT NOT NULL,
    name TEXT NOT NULL,
    variation TEXT DEFAULT '',
    shop_name TEXT DEFAULT '',
    region TEXT NOT NULL DEFAULT 'MY',
    currency TEXT NOT NULL DEFAULT 'MYR',
    product_url TEXT DEFAULT '',
    image_url TEXT DEFAULT '',
    quantity INTEGER NOT NULL DEFAULT 1,
    current_price REAL NOT NULL,
    previous_price REAL,
    lowest_price REAL NOT NULL,
    highest_price REAL NOT NULL,
    target_price REAL,
    in_cart INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, external_key),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS price_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    price REAL NOT NULL,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (item_id) REFERENCES cart_items(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    item_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    old_price REAL NOT NULL,
    new_price REAL NOT NULL,
    delta REAL NOT NULL,
    percent_change REAL NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (item_id) REFERENCES cart_items(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS sync_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    region TEXT NOT NULL DEFAULT 'MY',
    items_synced INTEGER NOT NULL DEFAULT 0,
    drops_found INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'bookmarklet',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    external_order_id TEXT NOT NULL,
    region TEXT NOT NULL DEFAULT 'MY',
    currency TEXT NOT NULL DEFAULT 'MYR',
    shop_name TEXT DEFAULT '',
    title TEXT NOT NULL,
    items_count INTEGER NOT NULL DEFAULT 1,
    total_amount REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'completed',
    order_date TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'bookmarklet',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, external_order_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_items_user ON cart_items(user_id, in_cart);
  CREATE INDEX IF NOT EXISTS idx_history_item ON price_history(item_id, recorded_at);
  CREATE INDEX IF NOT EXISTS idx_alerts_user ON alerts(user_id, is_read, created_at);
  CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, order_date DESC);
`);

// Safe idempotent migrations for existing databases
function ensureColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('cart_items', 'listed_price', 'REAL');
ensureColumn('cart_items', 'voucher_discount', 'REAL NOT NULL DEFAULT 0');
ensureColumn('cart_items', 'voucher_label', "TEXT NOT NULL DEFAULT ''");
ensureColumn('price_history', 'listed_price', 'REAL');
ensureColumn('price_history', 'voucher_discount', 'REAL NOT NULL DEFAULT 0');

// Default settings
db.prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('allow_registration', 'true')`).run();

// Backfill listed_price for existing rows where it is NULL
db.exec(`UPDATE cart_items SET listed_price = current_price WHERE listed_price IS NULL`);
db.exec(`UPDATE price_history SET listed_price = price WHERE listed_price IS NULL`);

function getSetting(key, fallback = '') {
  const row = db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .run(key, String(value));
}

function cleanExpiredSessions() {
  db.prepare(`DELETE FROM sessions WHERE datetime(expires_at) <= datetime('now')`).run();
}

module.exports = {
  db,
  dbPath,
  cleanExpiredSessions,
  getSetting,
  setSetting
};
