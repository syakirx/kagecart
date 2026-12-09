const crypto = require('node:crypto');
const express = require('express');
const { db } = require('../db');
const { requireAuth, resolveUserFromAuthOrSyncToken } = require('../auth');
const { REGIONS, detectRegion } = require('../regions');
const { upsertOrdersForUser } = require('./spending');

const router = express.Router();

function sanitizeHttpUrl(raw) {
  const s = String(raw || '').trim().slice(0, 500);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch (_) {}
  return '';
}

function buildExternalKey(item, regionCode) {
  if (item.externalKey && String(item.externalKey).trim()) {
    return String(item.externalKey).trim().slice(0, 160);
  }
  const url = String(item.productUrl || '').trim();
  const variation = String(item.variation || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const name = String(item.name || '').trim().toLowerCase().replace(/\s+/g, ' ');

  // Match Shopee URL patterns: -i.<shopId>.<itemId> or /product/<shopId>/<itemId>
  const match =
    url.match(/-i\.(\d+)\.(\d+)/) ||
    url.match(/\/product\/(\d+)\/(\d+)/);

  if (match) {
    return `shopee:${regionCode}:${match[1]}:${match[2]}:${variation}`.slice(0, 160);
  }

  const hash = crypto
    .createHash('sha1')
    .update(`${regionCode}|${name}|${variation}`)
    .digest('hex')
    .slice(0, 20);
  return `item:${regionCode}:${hash}`;
}

function parsePrice(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  if (typeof val !== 'string') return NaN;
  const cleaned = val.replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return NaN;
  // Handle Indonesian/Vietnamese thousands separator (e.g. 1.250.000) vs decimal (129.90)
  const dotCount = (cleaned.match(/\./g) || []).length;
  const commaCount = (cleaned.match(/,/g) || []).length;
  let normalized = cleaned;
  if (dotCount > 1 && commaCount === 0) {
    normalized = cleaned.replace(/\./g, '');
  } else if (commaCount > 1 && dotCount === 0) {
    normalized = cleaned.replace(/,/g, '');
  } else if (dotCount === 1 && commaCount === 0 && /\.\d{3}$/.test(cleaned) && cleaned.length >= 5) {
    // Likely thousands separator e.g. 250.000
    normalized = cleaned.replace(/\./g, '');
  } else {
    normalized = cleaned.replace(/,/g, '');
  }
  return Number(normalized);
}

function formatItemRow(row) {
  const prev = row.previous_price !== null && row.previous_price !== undefined ? Number(row.previous_price) : null;
  const curr = Number(row.current_price);
  const listed = row.listed_price !== null && row.listed_price !== undefined ? Number(row.listed_price) : curr;
  const voucherDiscount = Number(row.voucher_discount || 0);
  let delta = 0;
  let percentChange = 0;
  if (prev !== null && prev > 0) {
    delta = Number((curr - prev).toFixed(2));
    percentChange = Number(((delta / prev) * 100).toFixed(2));
  }
  const targetHit = row.target_price !== null && row.target_price !== undefined && curr <= Number(row.target_price);
  const reg = detectRegion(row.region);

  return {
    id: row.id,
    externalKey: row.external_key,
    name: row.name,
    variation: row.variation || '',
    shopName: row.shop_name || '',
    region: reg.code,
    currency: reg.currency,
    symbol: reg.symbol,
    decimals: reg.decimals,
    productUrl: row.product_url || '',
    imageUrl: row.image_url || '',
    quantity: row.quantity,
    listedPrice: listed,
    voucherDiscount,
    voucherLabel: row.voucher_label || '',
    currentPrice: curr,
    previousPrice: prev,
    lowestPrice: Number(row.lowest_price),
    highestPrice: Number(row.highest_price),
    targetPrice: row.target_price !== null && row.target_price !== undefined ? Number(row.target_price) : null,
    targetHit,
    delta,
    percentChange,
    inCart: Boolean(row.in_cart),
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at
  };
}

// GET /api/regions
router.get('/regions', (_req, res) => {
  res.json({ regions: Object.values(REGIONS) });
});

// POST /api/sync — Accepts authenticated session OR personal sync token
router.post('/sync', (req, res) => {
  const user = resolveUserFromAuthOrSyncToken(req);
  if (!user) {
    return res.status(401).json({ error: 'Invalid or missing sync token. Please sign in or regenerate your bookmarklet.' });
  }

  const body = req.body || {};
  const rawItems = Array.isArray(body.items) ? body.items : [];
  const rawOrders = Array.isArray(body.orders) ? body.orders : [];
  if (rawItems.length === 0 && rawOrders.length === 0) {
    return res.status(400).json({ error: 'No cart items or order history provided in sync payload.' });
  }
  if (rawItems.length > 250) {
    return res.status(400).json({ error: 'Too many items in a single sync (max 250).' });
  }

  const fallbackRegion = detectRegion(body.region || body.domain || user.default_region);
  const source = String(body.source || 'bookmarklet').slice(0, 40);
  const fullSync = body.fullSync !== false;

  const findExisting = db.prepare(`SELECT * FROM cart_items WHERE user_id = ? AND external_key = ?`);
  const insertItem = db.prepare(`
    INSERT INTO cart_items (
      user_id, external_key, name, variation, shop_name, region, currency,
      product_url, image_url, quantity, listed_price, voucher_discount, voucher_label,
      current_price, previous_price, lowest_price, highest_price, in_cart, first_seen_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 1, datetime('now'), datetime('now'))
  `);
  const updateItem = db.prepare(`
    UPDATE cart_items SET
      name = ?,
      variation = ?,
      shop_name = CASE WHEN ? != '' THEN ? ELSE shop_name END,
      product_url = CASE WHEN ? != '' THEN ? ELSE product_url END,
      image_url = CASE WHEN ? != '' THEN ? ELSE image_url END,
      quantity = ?,
      listed_price = ?,
      voucher_discount = ?,
      voucher_label = ?,
      current_price = ?,
      previous_price = ?,
      lowest_price = ?,
      highest_price = ?,
      in_cart = 1,
      last_seen_at = datetime('now')
    WHERE id = ?
  `);
  const insertHistory = db.prepare(`
    INSERT INTO price_history (item_id, price, listed_price, voucher_discount, recorded_at)
    VALUES (?, ?, ?, ?, datetime('now'))
  `);
  const insertAlert = db.prepare(`
    INSERT INTO alerts (user_id, item_id, type, old_price, new_price, delta, percent_change)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  let syncedCount = 0;
  let newCount = 0;
  let updatedCount = 0;
  let dropsFound = 0;
  const drops = [];
  const syncedKeysByRegion = new Map();

  for (const raw of rawItems) {
    const name = String(raw.name || '').trim().slice(0, 240);
    const rawListed = parsePrice(raw.listedPrice ?? raw.price ?? raw.currentPrice);
    if (!name || !Number.isFinite(rawListed) || rawListed <= 0) continue;

    const rawVoucher = Number(raw.voucherDiscount ?? 0);
    const voucherDiscount = Number.isFinite(rawVoucher) && rawVoucher > 0 ? Math.min(rawListed - 0.01, Number(rawVoucher.toFixed(2))) : 0;
    const voucherLabel = String(raw.voucherLabel || '').trim().slice(0, 120);
    const explicitFinal = raw.finalPrice !== undefined ? parsePrice(raw.finalPrice) : NaN;
    const price = Number.isFinite(explicitFinal) && explicitFinal > 0
      ? Number(explicitFinal.toFixed(2))
      : Number(Math.max(0.01, rawListed - voucherDiscount).toFixed(2));

    const reg = detectRegion(raw.region || raw.domain || fallbackRegion.code);
    const variation = String(raw.variation || '').trim().slice(0, 140);
    const shopName = String(raw.shopName || raw.shop || '').trim().slice(0, 120);
    const productUrl = sanitizeHttpUrl(raw.productUrl || raw.url);
    const imageUrl = sanitizeHttpUrl(raw.imageUrl || raw.image);
    const quantity = Math.max(1, Math.min(999, parseInt(raw.quantity, 10) || 1));
    const externalKey = buildExternalKey({ externalKey: raw.externalKey, name, variation, productUrl }, reg.code);

    if (!syncedKeysByRegion.has(reg.code)) {
      syncedKeysByRegion.set(reg.code, new Set());
    }
    syncedKeysByRegion.get(reg.code).add(externalKey);

    const existing = findExisting.get(user.id, externalKey);
    if (!existing) {
      const info = insertItem.run(
        user.id, externalKey, name, variation, shopName, reg.code, reg.currency,
        productUrl, imageUrl, quantity, rawListed, voucherDiscount, voucherLabel, price, price, price
      );
      insertHistory.run(info.lastInsertRowid, price, rawListed, voucherDiscount);
      newCount++;
      syncedCount++;
    } else {
      const oldPrice = Number(existing.current_price);
      const priceChanged = Math.abs(price - oldPrice) >= 0.005;
      const nextPrevious = priceChanged ? oldPrice : existing.previous_price;
      const nextLowest = Math.min(Number(existing.lowest_price), price);
      const nextHighest = Math.max(Number(existing.highest_price), price);

      updateItem.run(
        name, variation, shopName, shopName, productUrl, productUrl, imageUrl, imageUrl,
        quantity, rawListed, voucherDiscount, voucherLabel, price, nextPrevious, nextLowest, nextHighest, existing.id
      );

      if (priceChanged) {
        insertHistory.run(existing.id, price, rawListed, voucherDiscount);
        const delta = Number((price - oldPrice).toFixed(2));
        const percentChange = oldPrice > 0 ? Number(((delta / oldPrice) * 100).toFixed(2)) : 0;

        if (price < oldPrice) {
          const hitTarget = existing.target_price !== null && price <= Number(existing.target_price);
          const alertType = hitTarget ? 'target_hit' : 'price_drop';
          insertAlert.run(user.id, existing.id, alertType, oldPrice, price, delta, percentChange);
          dropsFound++;
          drops.push({
            id: existing.id,
            name,
            region: reg.code,
            symbol: reg.symbol,
            oldPrice,
            newPrice: price,
            percentChange,
            type: alertType
          });
        } else if (percentChange >= 3) {
          insertAlert.run(user.id, existing.id, 'price_increase', oldPrice, price, delta, percentChange);
        }
      }
      updatedCount++;
      syncedCount++;
    }
  }

  const { ordersSynced, ordersNew } = upsertOrdersForUser(user.id, rawOrders, fallbackRegion.code, source);

  if (syncedCount === 0 && ordersSynced === 0) {
    return res.status(400).json({ error: 'Could not parse any valid cart items or orders from the payload.' });
  }

  // Archive items no longer present in a full cart sync for synced regions
  if (fullSync && syncedCount > 0) {
    for (const [regCode, keysSet] of syncedKeysByRegion.entries()) {
      const activeRows = db.prepare(
        `SELECT id, external_key FROM cart_items WHERE user_id = ? AND region = ? AND in_cart = 1`
      ).all(user.id, regCode);
      const archiveStmt = db.prepare(`UPDATE cart_items SET in_cart = 0 WHERE id = ?`);
      for (const row of activeRows) {
        if (!keysSet.has(row.external_key)) {
          archiveStmt.run(row.id);
        }
      }
    }
  }

  db.prepare(`
    INSERT INTO sync_logs (user_id, region, items_synced, drops_found, source)
    VALUES (?, ?, ?, ?, ?)
  `).run(user.id, fallbackRegion.code, syncedCount, dropsFound, source);

  return res.json({
    ok: true,
    syncedCount,
    newCount,
    updatedCount,
    dropsFound,
    drops,
    ordersSynced,
    ordersNew,
    region: fallbackRegion.code
  });
});

// GET /api/items — List items + dashboard KPIs
router.get('/items', requireAuth, (req, res) => {
  const { region, status = 'active', search = '', sort = 'updated' } = req.query;

  const allUserItems = db.prepare(`SELECT * FROM cart_items WHERE user_id = ?`).all(req.user.id);
  const formattedAll = allUserItems.map(formatItemRow);

  // KPIs computed across active cart items (respecting region filter if selected)
  const kpiPool = formattedAll.filter((it) => {
    if (!it.inCart) return false;
    if (region && region !== 'ALL' && it.region !== region) return false;
    return true;
  });

  const totalsByCurrency = {};
  const voucherSavingsByCurrency = {};
  let dropsCount = 0;
  let targetHitsCount = 0;
  const savingsByCurrency = {};

  for (const it of kpiPool) {
    if (!totalsByCurrency[it.region]) {
      totalsByCurrency[it.region] = { region: it.region, symbol: it.symbol, currency: it.currency, decimals: it.decimals, total: 0 };
    }
    totalsByCurrency[it.region].total += it.currentPrice * it.quantity;

    if (it.voucherDiscount > 0) {
      if (!voucherSavingsByCurrency[it.region]) {
        voucherSavingsByCurrency[it.region] = { region: it.region, symbol: it.symbol, currency: it.currency, decimals: it.decimals, total: 0 };
      }
      voucherSavingsByCurrency[it.region].total += it.voucherDiscount * it.quantity;
    }

    if (it.delta < 0) {
      dropsCount++;
    }
    if (it.targetHit) {
      targetHitsCount++;
    }
    const peakSaving = Math.max(0, (it.highestPrice - it.currentPrice) * it.quantity);
    if (peakSaving > 0) {
      if (!savingsByCurrency[it.region]) {
        savingsByCurrency[it.region] = { region: it.region, symbol: it.symbol, currency: it.currency, decimals: it.decimals, total: 0 };
      }
      savingsByCurrency[it.region].total += peakSaving;
    }
  }

  // Filter items for display
  const q = String(search).trim().toLowerCase();
  let filtered = formattedAll.filter((it) => {
    if (status === 'active' && !it.inCart) return false;
    if (status === 'archived' && it.inCart) return false;
    if (status === 'drops' && (!it.inCart || it.delta >= 0)) return false;
    if (status === 'targets' && (!it.inCart || !it.targetHit)) return false;
    if (region && region !== 'ALL' && it.region !== region) return false;
    if (q) {
      const hay = `${it.name} ${it.variation} ${it.shopName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Sort
  if (sort === 'drop') {
    filtered.sort((a, b) => a.percentChange - b.percentChange);
  } else if (sort === 'price_asc') {
    filtered.sort((a, b) => a.currentPrice - b.currentPrice);
  } else if (sort === 'price_desc') {
    filtered.sort((a, b) => b.currentPrice - a.currentPrice);
  } else if (sort === 'name') {
    filtered.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    filtered.sort((a, b) => String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));
  }

  const unreadAlerts = db.prepare(
    `SELECT COUNT(*) AS cnt FROM alerts WHERE user_id = ? AND is_read = 0`
  ).get(req.user.id).cnt;

  const lastSync = db.prepare(
    `SELECT * FROM sync_logs WHERE user_id = ? ORDER BY id DESC LIMIT 1`
  ).get(req.user.id);

  const regionsUsed = [...new Set(formattedAll.map((i) => i.region))];

  res.json({
    items: filtered,
    summary: {
      activeCount: kpiPool.length,
      archivedCount: formattedAll.filter((i) => !i.inCart).length,
      dropsCount,
      targetHitsCount,
      unreadAlerts,
      totalsByCurrency: Object.values(totalsByCurrency),
      voucherSavingsByCurrency: Object.values(voucherSavingsByCurrency),
      savingsByCurrency: Object.values(savingsByCurrency),
      regionsUsed,
      lastSync: lastSync || null
    }
  });
});

// POST /api/items — Manually add an item
router.post('/items', requireAuth, (req, res) => {
  const { name, variation, shopName, region, productUrl, imageUrl, quantity, currentPrice, targetPrice } = req.body || {};
  const cleanName = String(name || '').trim().slice(0, 240);
  const price = parsePrice(currentPrice);

  if (!cleanName) return res.status(400).json({ error: 'Product name is required.' });
  if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'A valid positive price is required.' });

  const reg = detectRegion(region || productUrl || req.user.default_region);
  const qty = Math.max(1, Math.min(999, parseInt(quantity, 10) || 1));
  const parsedTarget = targetPrice !== undefined && targetPrice !== '' && targetPrice !== null ? parsePrice(targetPrice) : null;
  const externalKey = buildExternalKey({ name: cleanName, variation, productUrl }, reg.code);

  const existing = db.prepare(`SELECT id FROM cart_items WHERE user_id = ? AND external_key = ?`).get(req.user.id, externalKey);
  if (existing) {
    return res.status(409).json({ error: 'This item is already in your tracker. Update its price directly instead.' });
  }

  const info = db.prepare(`
    INSERT INTO cart_items (
      user_id, external_key, name, variation, shop_name, region, currency,
      product_url, image_url, quantity, current_price, previous_price,
      lowest_price, highest_price, target_price, in_cart
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 1)
  `).run(
    req.user.id,
    externalKey,
    cleanName,
    String(variation || '').trim().slice(0, 140),
    String(shopName || '').trim().slice(0, 120),
    reg.code,
    reg.currency,
    sanitizeHttpUrl(productUrl),
    sanitizeHttpUrl(imageUrl),
    qty,
    price,
    price,
    price,
    Number.isFinite(parsedTarget) && parsedTarget > 0 ? parsedTarget : null
  );

  db.prepare(`INSERT INTO price_history (item_id, price) VALUES (?, ?)`).run(info.lastInsertRowid, price);

  const created = db.prepare(`SELECT * FROM cart_items WHERE id = ?`).get(info.lastInsertRowid);
  return res.status(201).json({ item: formatItemRow(created) });
});

// PATCH /api/items/:id — Update target price, current price, quantity, or archive state
router.patch('/items/:id', requireAuth, (req, res) => {
  const itemId = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM cart_items WHERE id = ? AND user_id = ?`).get(itemId, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Item not found.' });

  const body = req.body || {};
  let nextPrice = Number(existing.current_price);
  let nextPrev = existing.previous_price;
  let nextLowest = Number(existing.lowest_price);
  let nextHighest = Number(existing.highest_price);
  let nextTarget = existing.target_price;
  let nextQty = existing.quantity;
  let nextInCart = existing.in_cart;

  if (body.targetPrice !== undefined) {
    if (body.targetPrice === null || body.targetPrice === '') {
      nextTarget = null;
    } else {
      const parsed = parsePrice(body.targetPrice);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return res.status(400).json({ error: 'Target price must be a positive number.' });
      }
      nextTarget = parsed;
    }
  }

  if (body.quantity !== undefined) {
    nextQty = Math.max(1, Math.min(999, parseInt(body.quantity, 10) || 1));
  }

  if (body.inCart !== undefined) {
    nextInCart = body.inCart ? 1 : 0;
  }

  if (body.currentPrice !== undefined) {
    const parsed = parsePrice(body.currentPrice);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return res.status(400).json({ error: 'Price must be a positive number.' });
    }
    if (Math.abs(parsed - nextPrice) >= 0.005) {
      const oldPrice = nextPrice;
      nextPrev = oldPrice;
      nextPrice = parsed;
      nextLowest = Math.min(nextLowest, parsed);
      nextHighest = Math.max(nextHighest, parsed);

      db.prepare(`INSERT INTO price_history (item_id, price) VALUES (?, ?)`).run(itemId, parsed);
      const delta = Number((parsed - oldPrice).toFixed(2));
      const pct = oldPrice > 0 ? Number(((delta / oldPrice) * 100).toFixed(2)) : 0;

      if (parsed < oldPrice) {
        const hit = nextTarget !== null && parsed <= Number(nextTarget);
        db.prepare(`
          INSERT INTO alerts (user_id, item_id, type, old_price, new_price, delta, percent_change)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(req.user.id, itemId, hit ? 'target_hit' : 'price_drop', oldPrice, parsed, delta, pct);
      } else if (pct >= 3) {
        db.prepare(`
          INSERT INTO alerts (user_id, item_id, type, old_price, new_price, delta, percent_change)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(req.user.id, itemId, 'price_increase', oldPrice, parsed, delta, pct);
      }
    }
  }

  db.prepare(`
    UPDATE cart_items SET
      current_price = ?,
      previous_price = ?,
      lowest_price = ?,
      highest_price = ?,
      target_price = ?,
      quantity = ?,
      in_cart = ?,
      last_seen_at = datetime('now')
    WHERE id = ?
  `).run(nextPrice, nextPrev, nextLowest, nextHighest, nextTarget, nextQty, nextInCart, itemId);

  const updated = db.prepare(`SELECT * FROM cart_items WHERE id = ?`).get(itemId);
  return res.json({ item: formatItemRow(updated) });
});

// POST /api/items/bulk-delete — Delete selected items (or all archived items) for current user
router.post('/items/bulk-delete', requireAuth, (req, res) => {
  const { ids, allArchived } = req.body || {};

  if (allArchived === true) {
    const info = db.prepare(`DELETE FROM cart_items WHERE user_id = ? AND in_cart = 0`).run(req.user.id);
    return res.json({ ok: true, deletedCount: info.changes });
  }

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'No item IDs provided.' });
  }

  const cleanIds = ids
    .map((x) => Number(x))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 500);

  if (cleanIds.length === 0) {
    return res.status(400).json({ error: 'No valid item IDs provided.' });
  }

  const delStmt = db.prepare(`DELETE FROM cart_items WHERE id = ? AND user_id = ?`);
  let deletedCount = 0;
  db.exec('BEGIN');
  try {
    for (const id of cleanIds) {
      deletedCount += delStmt.run(id, req.user.id).changes;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return res.json({ ok: true, deletedCount });
});

// DELETE /api/items/:id
router.delete('/items/:id', requireAuth, (req, res) => {
  const itemId = Number(req.params.id);
  const info = db.prepare(`DELETE FROM cart_items WHERE id = ? AND user_id = ?`).run(itemId, req.user.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Item not found.' });
  return res.json({ ok: true });
});

// GET /api/items/:id/history
router.get('/items/:id/history', requireAuth, (req, res) => {
  const itemId = Number(req.params.id);
  const item = db.prepare(`SELECT * FROM cart_items WHERE id = ? AND user_id = ?`).get(itemId, req.user.id);
  if (!item) return res.status(404).json({ error: 'Item not found.' });

  const history = db.prepare(`
    SELECT id, price, recorded_at
    FROM price_history
    WHERE item_id = ?
    ORDER BY datetime(recorded_at) ASC, id ASC
  `).all(itemId);

  return res.json({
    item: formatItemRow(item),
    history: history.map((h) => ({
      id: h.id,
      price: Number(h.price),
      recordedAt: h.recorded_at
    }))
  });
});

// GET /api/alerts
router.get('/alerts', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT a.*, c.name AS item_name, c.region, c.product_url, c.image_url
    FROM alerts a
    JOIN cart_items c ON c.id = a.item_id
    WHERE a.user_id = ?
    ORDER BY a.id DESC
    LIMIT 60
  `).all(req.user.id);

  const alerts = rows.map((r) => {
    const reg = detectRegion(r.region);
    return {
      id: r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      region: reg.code,
      symbol: reg.symbol,
      decimals: reg.decimals,
      productUrl: r.product_url,
      imageUrl: r.image_url,
      type: r.type,
      oldPrice: Number(r.old_price),
      newPrice: Number(r.new_price),
      delta: Number(r.delta),
      percentChange: Number(r.percent_change),
      isRead: Boolean(r.is_read),
      createdAt: r.created_at
    };
  });

  const unreadCount = alerts.filter((a) => !a.isRead).length;
  res.json({ alerts, unreadCount });
});

// POST /api/alerts/read
router.post('/alerts/read', requireAuth, (req, res) => {
  const { alertId } = req.body || {};
  if (alertId) {
    db.prepare(`UPDATE alerts SET is_read = 1 WHERE id = ? AND user_id = ?`).run(Number(alertId), req.user.id);
  } else {
    db.prepare(`UPDATE alerts SET is_read = 1 WHERE user_id = ?`).run(req.user.id);
  }
  res.json({ ok: true });
});

// GET /api/sync/logs
router.get('/sync/logs', requireAuth, (req, res) => {
  const logs = db.prepare(`
    SELECT * FROM sync_logs WHERE user_id = ? ORDER BY id DESC LIMIT 20
  `).all(req.user.id);
  res.json({ logs });
});

// POST /api/demo — Load realistic sample cart data for quick exploration
router.post('/demo', requireAuth, (req, res) => {
  const region = detectRegion(req.user.default_region || 'MY');
  const rate =
    region.code === 'SG' ? 0.31 :
    region.code === 'ID' ? 3500 :
    region.code === 'PH' ? 13 :
    region.code === 'TH' ? 7.8 :
    region.code === 'VN' ? 5600 : 1;

  const round = (v) => region.decimals === 0 ? Math.round(v * rate / 1000) * 1000 : Number((v * rate).toFixed(2));

  const demoItems = [
    {
      key: `demo:${region.code}:sony-xm5`,
      name: 'Sony WH-1000XM5 Wireless Noise Cancelling Headphones',
      variation: 'Midnight Blue',
      shop: 'Sony Official Store',
      url: `https://${region.domain}/search?keyword=Sony+WH-1000XM5`,
      qty: 1,
      target: round(1200),
      series: [round(1499), round(1499), round(1449), round(1399), round(1349), round(1189)]
    },
    {
      key: `demo:${region.code}:keychron-k2`,
      name: 'Keychron K2 Pro QMK/VIA Wireless Mechanical Keyboard',
      variation: 'Gateron Brown / Aluminum Frame',
      shop: 'Keychron Official Mall',
      url: `https://${region.domain}/search?keyword=Keychron+K2+Pro`,
      qty: 1,
      target: round(420),
      series: [round(489), round(489), round(469), round(459), round(429)]
    },
    {
      key: `demo:${region.code}:anker-65w`,
      name: 'Anker 735 Nano II 65W 3-Port GaN Fast Charger (UK 3-Pin)',
      variation: 'Black 65W',
      shop: 'Anker Official Store',
      url: `https://${region.domain}/search?keyword=Anker+735+65W`,
      qty: 2,
      target: round(130),
      series: [round(169), round(159), round(159), round(145), round(128)]
    },
    {
      key: `demo:${region.code}:logitech-mx3s`,
      name: 'Logitech MX Master 3S Performance Wireless Mouse',
      variation: 'Graphite',
      shop: 'Logitech Official Store',
      url: `https://${region.domain}/search?keyword=Logitech+MX+Master+3S`,
      qty: 1,
      target: round(380),
      series: [round(419), round(429), round(419), round(439)]
    },
    {
      key: `demo:${region.code}:samsung-t7`,
      name: 'Samsung T7 Shield 2TB Portable External SSD USB 3.2',
      variation: '2TB / Black',
      shop: 'Samsung Storage Mall',
      url: `https://${region.domain}/search?keyword=Samsung+T7+Shield+2TB`,
      qty: 1,
      target: round(650),
      series: [round(749), round(729), round(719), round(699), round(679)]
    }
  ];

  const findExisting = db.prepare(`SELECT id FROM cart_items WHERE user_id = ? AND external_key = ?`);
  let createdCount = 0;

  for (const d of demoItems) {
    if (findExisting.get(req.user.id, d.key)) continue;

    const curr = d.series[d.series.length - 1];
    const prev = d.series[d.series.length - 2];
    const low = Math.min(...d.series);
    const high = Math.max(...d.series);

    const info = db.prepare(`
      INSERT INTO cart_items (
        user_id, external_key, name, variation, shop_name, region, currency,
        product_url, image_url, quantity, current_price, previous_price,
        lowest_price, highest_price, target_price, in_cart
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, 1)
    `).run(
      req.user.id, d.key, d.name, d.variation, d.shop, region.code, region.currency,
      d.url, d.qty, curr, prev, low, high, d.target
    );

    const itemId = info.lastInsertRowid;
    const totalPoints = d.series.length;
    d.series.forEach((p, idx) => {
      const daysAgo = (totalPoints - 1 - idx) * 2;
      db.prepare(`
        INSERT INTO price_history (item_id, price, recorded_at)
        VALUES (?, ?, datetime('now', ?))
      `).run(itemId, p, `-${daysAgo} days`);
    });

    const delta = Number((curr - prev).toFixed(2));
    const pct = prev > 0 ? Number(((delta / prev) * 100).toFixed(2)) : 0;
    if (curr < prev) {
      const hit = curr <= d.target;
      db.prepare(`
        INSERT INTO alerts (user_id, item_id, type, old_price, new_price, delta, percent_change)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(req.user.id, itemId, hit ? 'target_hit' : 'price_drop', prev, curr, delta, pct);
    } else if (pct >= 3) {
      db.prepare(`
        INSERT INTO alerts (user_id, item_id, type, old_price, new_price, delta, percent_change)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(req.user.id, itemId, 'price_increase', prev, curr, delta, pct);
    }
    createdCount++;
  }

  if (createdCount > 0) {
    db.prepare(`
      INSERT INTO sync_logs (user_id, region, items_synced, drops_found, source)
      VALUES (?, ?, ?, 3, 'demo')
    `).run(req.user.id, region.code, createdCount);
  }

  return res.json({ ok: true, createdCount });
});

module.exports = router;
