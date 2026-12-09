const crypto = require('node:crypto');
const express = require('express');
const { db } = require('../db');
const { requireAuth } = require('../auth');
const { detectRegion } = require('../regions');

const router = express.Router();

function normalizeOrderDate(input) {
  if (!input) return new Date().toISOString().slice(0, 10);
  if (typeof input === 'number') {
    const ms = input > 1e12 ? input : input * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const str = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

function normalizeStatus(s) {
  const lower = String(s || 'completed').trim().toLowerCase();
  if (lower.includes('cancel')) return 'cancelled';
  if (lower.includes('refund') || lower.includes('return')) return 'refunded';
  if (
    lower === 'in_progress' ||
    lower.includes('progress') ||
    lower.includes('ship') ||
    lower.includes('receive') ||
    lower.includes('transit') ||
    lower.includes('deliver') ||
    lower.includes('pay')
  ) {
    return 'in_progress';
  }
  return 'completed';
}

function upsertOrdersForUser(userId, rawOrders, fallbackRegionCode, source = 'bookmarklet') {
  if (!Array.isArray(rawOrders) || rawOrders.length === 0) {
    return { ordersSynced: 0, ordersNew: 0 };
  }

  const findExisting = db.prepare(`SELECT id FROM orders WHERE user_id = ? AND external_order_id = ?`);
  const insertOrder = db.prepare(`
    INSERT INTO orders (
      user_id, external_order_id, region, currency, shop_name, title,
      items_count, total_amount, status, order_date, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateOrder = db.prepare(`
    UPDATE orders SET
      shop_name = CASE WHEN ? != '' THEN ? ELSE shop_name END,
      title = ?,
      items_count = ?,
      total_amount = ?,
      status = ?,
      order_date = ?
    WHERE id = ?
  `);

  let ordersSynced = 0;
  let ordersNew = 0;

  db.exec('BEGIN');
  try {
    for (const raw of rawOrders.slice(0, 10000)) {
      const amount = Number(raw.totalAmount ?? raw.total ?? raw.amount);
      if (!Number.isFinite(amount) || amount <= 0) continue;

      const reg = detectRegion(raw.region || fallbackRegionCode || 'MY');
      const title = String(raw.title || raw.name || 'Shopee Order').trim().slice(0, 240);
      const shopName = String(raw.shopName || raw.shop || '').trim().slice(0, 120);
      const itemsCount = Math.max(1, Math.min(999, parseInt(raw.itemsCount ?? raw.quantity, 10) || 1));
      const status = normalizeStatus(raw.status);
      const orderDate = normalizeOrderDate(raw.orderDate ?? raw.date ?? raw.ctime);

      let extId = String(raw.externalOrderId || raw.orderId || raw.id || '').trim();
      if (!extId) {
        extId = 'ord:' + crypto
          .createHash('sha1')
          .update(`${reg.code}|${orderDate}|${amount}|${title.toLowerCase()}`)
          .digest('hex')
          .slice(0, 20);
      }

      const existing = findExisting.get(userId, extId);
      if (!existing) {
        insertOrder.run(
          userId, extId, reg.code, reg.currency, shopName, title,
          itemsCount, amount, status, orderDate, source
        );
        ordersNew++;
      } else {
        updateOrder.run(shopName, shopName, title, itemsCount, amount, status, orderDate, existing.id);
      }
      ordersSynced++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { ordersSynced, ordersNew };
}

function formatOrderRow(r) {
  const reg = detectRegion(r.region);
  return {
    id: r.id,
    externalOrderId: r.external_order_id,
    region: reg.code,
    currency: reg.currency,
    symbol: reg.symbol,
    decimals: reg.decimals,
    shopName: r.shop_name || '',
    title: r.title,
    itemsCount: r.items_count,
    totalAmount: Number(r.total_amount),
    status: r.status,
    orderDate: r.order_date,
    source: r.source,
    createdAt: r.created_at
  };
}

// GET /api/spending — Orders list + summary analytics + monthly series + top shops
router.get('/spending', requireAuth, (req, res) => {
  const { region = 'ALL', year = 'ALL', status = 'paid', search = '' } = req.query;

  const allRows = db.prepare(`
    SELECT * FROM orders
    WHERE user_id = ?
    ORDER BY order_date DESC, id DESC
  `).all(req.user.id).map(formatOrderRow);

  const yearsSet = new Set();
  for (const o of allRows) {
    if (o.orderDate && o.orderDate.length >= 4) yearsSet.add(o.orderDate.slice(0, 4));
  }
  const availableYears = [...yearsSet].sort((a, b) => b.localeCompare(a));

  const q = String(search).trim().toLowerCase();
  const filtered = allRows.filter((o) => {
    if (region && region !== 'ALL' && o.region !== region) return false;
    if (year && year !== 'ALL' && !o.orderDate.startsWith(year)) return false;
    if (status === 'paid' && (o.status === 'cancelled' || o.status === 'refunded')) return false;
    if (status === 'completed' && o.status !== 'completed') return false;
    if (status === 'in_progress' && o.status !== 'in_progress') return false;
    if (status === 'cancelled' && o.status !== 'cancelled' && o.status !== 'refunded') return false;
    if (q) {
      const hay = `${o.title} ${o.shopName} ${o.externalOrderId}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Compute spending KPIs across paid (non-cancelled/non-refunded) orders matching region
  const now = new Date();
  const thisYearPrefix = String(now.getUTCFullYear());
  const thisMonthPrefix = now.toISOString().slice(0, 7);

  const paidInRegion = allRows.filter((o) => {
    if (o.status === 'cancelled' || o.status === 'refunded') return false;
    if (region && region !== 'ALL' && o.region !== region) return false;
    return true;
  });

  const totalsAllTime = {};
  const totalsThisYear = {};
  const totalsThisMonth = {};
  const monthlyMap = new Map();
  const shopMap = new Map();

  function addBucket(obj, o) {
    if (!obj[o.region]) {
      obj[o.region] = { region: o.region, symbol: o.symbol, currency: o.currency, decimals: o.decimals, total: 0, count: 0 };
    }
    obj[o.region].total += o.totalAmount;
    obj[o.region].count += 1;
  }

  for (const o of paidInRegion) {
    addBucket(totalsAllTime, o);
    if (o.orderDate.startsWith(thisYearPrefix)) addBucket(totalsThisYear, o);
    if (o.orderDate.startsWith(thisMonthPrefix)) addBucket(totalsThisMonth, o);
  }

  // Monthly chart & top shops use the currently filtered paid orders
  const chartPool = filtered.filter((o) => o.status !== 'cancelled' && o.status !== 'refunded');
  const primaryRegion =
    region && region !== 'ALL'
      ? region
      : chartPool[0]?.region || paidInRegion[0]?.region || req.user.default_region || 'MY';

  for (const o of chartPool) {
    if (o.region === primaryRegion) {
      const ym = o.orderDate.slice(0, 7);
      monthlyMap.set(ym, (monthlyMap.get(ym) || 0) + o.totalAmount);
    }
    const shopKey = (o.shopName || 'Other Shops').trim();
    const prev = shopMap.get(shopKey) || { shopName: shopKey, region: o.region, total: 0, orders: 0 };
    if (prev.region === o.region) {
      prev.total += o.totalAmount;
      prev.orders += 1;
      shopMap.set(shopKey, prev);
    }
  }

  const monthlySeries = [...monthlyMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-12)
    .map(([month, total]) => ({ month, total: Number(total.toFixed(2)) }));

  const topShops = [...shopMap.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, 6)
    .map((s) => ({ ...s, total: Number(s.total.toFixed(2)) }));

  res.json({
    orders: filtered,
    summary: {
      totalOrders: paidInRegion.length,
      filteredOrders: filtered.length,
      primaryRegion,
      availableYears,
      totalsAllTime: Object.values(totalsAllTime),
      totalsThisYear: Object.values(totalsThisYear),
      totalsThisMonth: Object.values(totalsThisMonth),
      monthlySeries,
      topShops
    }
  });
});

// GET /api/spending/export — Download filtered spending history as Excel-friendly UTF-8 CSV
router.get('/spending/export', requireAuth, (req, res) => {
  const { region = 'ALL', year = 'ALL', status = 'paid', search = '' } = req.query;

  const allRows = db.prepare(`
    SELECT * FROM orders
    WHERE user_id = ?
    ORDER BY order_date DESC, id DESC
  `).all(req.user.id).map(formatOrderRow);

  const q = String(search).trim().toLowerCase();
  const filtered = allRows.filter((o) => {
    if (region && region !== 'ALL' && o.region !== region) return false;
    if (year && year !== 'ALL' && !o.orderDate.startsWith(year)) return false;
    if (status === 'paid' && (o.status === 'cancelled' || o.status === 'refunded')) return false;
    if (status === 'completed' && o.status !== 'completed') return false;
    if (status === 'in_progress' && o.status !== 'in_progress') return false;
    if (status === 'cancelled' && o.status !== 'cancelled' && o.status !== 'refunded') return false;
    if (q) {
      const hay = `${o.title} ${o.shopName} ${o.externalOrderId}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const esc = (v) => {
    let s = String(v ?? '');
    // Neutralize CSV formula injection in Excel/Sheets
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const headers = [
    'Order Date',
    'Order ID',
    'Region',
    'Currency',
    'Shop Name',
    'Order / Items',
    'Items Count',
    'Total Paid',
    'Status',
    'Source'
  ];

  const lines = [headers.join(',')];
  for (const o of filtered) {
    lines.push([
      esc(o.orderDate),
      esc(o.externalOrderId),
      esc(o.region),
      esc(o.currency),
      esc(o.shopName),
      esc(o.title),
      o.itemsCount,
      o.totalAmount.toFixed(o.decimals),
      esc(o.status),
      esc(o.source)
    ].join(','));
  }

  const suffix = year !== 'ALL' ? `-${year}` : '-all-time';
  const filename = `kagecart-spending${suffix}-${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  // Prefix UTF-8 BOM so Excel opens Unicode/Chinese/currency characters cleanly
  res.send('\uFEFF' + lines.join('\r\n'));
});

// POST /api/spending/orders — Manually add a purchase
router.post('/spending/orders', requireAuth, (req, res) => {
  const { title, shopName, totalAmount, itemsCount, region, orderDate, status } = req.body || {};
  const cleanTitle = String(title || '').trim().slice(0, 240);
  const amount = Number(totalAmount);

  if (!cleanTitle) return res.status(400).json({ error: 'Order title or item name is required.' });
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'A valid positive amount is required.' });

  const reg = detectRegion(region || req.user.default_region);
  const extId = 'manual:' + crypto.randomBytes(8).toString('hex');
  const dateStr = normalizeOrderDate(orderDate);
  const cleanStatus = normalizeStatus(status || 'completed');
  const count = Math.max(1, Math.min(999, parseInt(itemsCount, 10) || 1));

  const info = db.prepare(`
    INSERT INTO orders (
      user_id, external_order_id, region, currency, shop_name, title,
      items_count, total_amount, status, order_date, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual')
  `).run(
    req.user.id, extId, reg.code, reg.currency,
    String(shopName || '').trim().slice(0, 120),
    cleanTitle, count, amount, cleanStatus, dateStr
  );

  const created = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(info.lastInsertRowid);
  return res.status(201).json({ order: formatOrderRow(created) });
});

// DELETE /api/spending/orders/:id
router.delete('/spending/orders/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const info = db.prepare(`DELETE FROM orders WHERE id = ? AND user_id = ?`).run(id, req.user.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Order not found.' });
  return res.json({ ok: true });
});

// POST /api/spending/demo — Load realistic sample purchase history
router.post('/spending/demo', requireAuth, (req, res) => {
  const reg = detectRegion(req.user.default_region || 'MY');
  const rate =
    reg.code === 'SG' ? 0.31 :
    reg.code === 'ID' ? 3500 :
    reg.code === 'PH' ? 13 :
    reg.code === 'TH' ? 7.8 :
    reg.code === 'VN' ? 5600 : 1;
  const round = (v) => reg.decimals === 0 ? Math.round(v * rate / 1000) * 1000 : Number((v * rate).toFixed(2));

  const today = new Date();
  const monthsAgo = (m, day = 12) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - m, day));
    return d.toISOString().slice(0, 10);
  };

  const sample = [
    { id: `demo-ord-${reg.code}-1`, title: 'Anker 735 Nano II 65W GaN Charger + USB-C Cable', shop: 'Anker Official Store', total: round(168.50), itemsCount: 2, date: monthsAgo(0, 4), status: 'completed' },
    { id: `demo-ord-${reg.code}-2`, title: 'Uniqlo AIRism Cotton Oversized Crew Neck T-Shirt (x3)', shop: 'Uniqlo Official', total: round(179.70), itemsCount: 3, date: monthsAgo(0, 1), status: 'in_progress' },
    { id: `demo-ord-${reg.code}-3`, title: 'Logitech MX Keys Mini Wireless Illuminated Keyboard', shop: 'Logitech Official Store', total: round(429.00), itemsCount: 1, date: monthsAgo(1, 19), status: 'completed' },
    { id: `demo-ord-${reg.code}-4`, title: 'Nescafe Gold Barista Style Coffee Refill Pack (x4)', shop: 'Nestle Official Mall', total: round(112.00), itemsCount: 4, date: monthsAgo(1, 7), status: 'completed' },
    { id: `demo-ord-${reg.code}-5`, title: 'UGREEN Revodok Pro 10-in-1 USB-C Hub 4K HDMI', shop: 'UGREEN Official Store', total: round(159.90), itemsCount: 1, date: monthsAgo(2, 22), status: 'completed' },
    { id: `demo-ord-${reg.code}-6`, title: 'Baseus Magnetic Wireless Power Bank 10000mAh 20W', shop: 'Baseus Official Mall', total: round(119.00), itemsCount: 1, date: monthsAgo(3, 14), status: 'completed' },
    { id: `demo-ord-${reg.code}-7`, title: 'Xiaomi Smart Air Purifier 4 Compact Filter (x2)', shop: 'Xiaomi Official Store', total: round(188.00), itemsCount: 2, date: monthsAgo(4, 10), status: 'completed' },
    { id: `demo-ord-${reg.code}-8`, title: 'Samsung EVO Plus 256GB microSDXC Memory Card', shop: 'Samsung Storage Mall', total: round(94.50), itemsCount: 1, date: monthsAgo(5, 16), status: 'completed' }
  ];

  const result = upsertOrdersForUser(req.user.id, sample, reg.code, 'demo');
  res.json({ ok: true, ...result });
});

module.exports = {
  router,
  upsertOrdersForUser
};
