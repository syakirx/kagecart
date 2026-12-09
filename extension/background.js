const REGION_DOMAINS = {
  MY: 'shopee.com.my',
  SG: 'shopee.sg',
  ID: 'shopee.co.id',
  PH: 'shopee.ph',
  TH: 'shopee.co.th',
  VN: 'shopee.vn'
};

const ALARM_NAME = 'cartpulse_auto_sync';

function scalePrice(raw) {
  const n = Number(raw || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n >= 1000 ? Number((n / 100000).toFixed(2)) : Number(n.toFixed(2));
}

function computeBestVoucherDiscount(vouchers, subtotal) {
  if (!Array.isArray(vouchers) || vouchers.length === 0 || subtotal <= 0) {
    return { discount: 0, label: '' };
  }
  let best = { discount: 0, label: '' };
  for (const v of vouchers) {
    if (!v) continue;
    // Skip cashback-only coin vouchers when calculating direct price reduction
    const rewardType = Number(v.reward_type ?? 0);
    if (rewardType === 1) continue; // 1 = coins cashback, 0 = instant discount

    const minSpend = scalePrice(v.min_spend || v.min_spend_value || 0);
    if (minSpend > subtotal) continue;

    let disc = 0;
    let label = '';
    const pct = Number(v.discount_percentage || v.percentage || 0);
    const val = scalePrice(v.discount_value || v.value || 0);
    const cap = scalePrice(v.discount_cap || v.cap || 0);

    if (pct > 0) {
      disc = (subtotal * pct) / 100;
      if (cap > 0) disc = Math.min(disc, cap);
      label = `${pct}% off${cap > 0 ? ` (cap ${cap})` : ''}`;
    } else if (val > 0) {
      disc = val;
      label = `${val} off`;
    }

    disc = Math.min(subtotal - 0.01, Number(disc.toFixed(2)));
    if (disc > best.discount) {
      best = { discount: disc, label: v.voucher_code ? `${label} (${v.voucher_code})` : label };
    }
  }
  return best;
}

async function fetchShopeeCartAndVouchers(domain, region) {
  const origin = `https://${domain}`;
  const items = [];

  // 1. Try Shopee's authenticated Cart API
  try {
    const res = await fetch(`${origin}/api/v4/cart/get`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'x-api-source': 'pc',
        'x-requested-with': 'XMLHttpRequest'
      },
      body: JSON.stringify({ pre_selected_item_list: [], version: 3 })
    });

    if (res.ok) {
      const json = await res.json();
      const data = json && json.data ? json.data : {};
      const shopOrders = Array.isArray(data.shop_orders) ? data.shop_orders : [];

      // Collect any platform vouchers attached to cart response or user voucher wallet
      let platformVouchers = [];
      if (Array.isArray(data.platform_vouchers)) {
        platformVouchers = platformVouchers.concat(data.platform_vouchers);
      }
      try {
        const pvRes = await fetch(`${origin}/api/v2/voucher_wallet/get_user_voucher_list?type=0&limit=30&offset=0`, {
          credentials: 'include',
          headers: { 'x-api-source': 'pc', 'x-requested-with': 'XMLHttpRequest' }
        });
        if (pvRes.ok) {
          const pvJson = await pvRes.json();
          const walletList = (pvJson && pvJson.data && pvJson.data.voucher_list) || [];
          for (const w of walletList) {
            if (w && w.voucher_info && !w.voucher_info.shop_id) {
              platformVouchers.push(w.voucher_info);
            }
          }
        }
      } catch (_) {}

      let cartTotalAfterShopVouchers = 0;
      const parsedItems = [];

      for (const so of shopOrders) {
        const shopName = (so.shop && so.shop.shop_name) || '';
        const shopId = (so.shop && so.shop.shopid) || '';
        const shopItems = Array.isArray(so.items) ? so.items : [];
        if (shopItems.length === 0) continue;

        let shopSubtotal = 0;
        const localRows = [];
        for (const it of shopItems) {
          const listedPrice = scalePrice(it.price || it.origin_cart_item_price || 0);
          if (!listedPrice || listedPrice <= 0) continue;
          const qty = Math.max(1, Number(it.quantity || 1));
          shopSubtotal += listedPrice * qty;
          localRows.push({
            name: String(it.name || '').slice(0, 220),
            variation: String(it.model_name || '').slice(0, 120),
            shopName: shopName.slice(0, 100),
            region,
            productUrl: it.itemid && shopId ? `${origin}/product/${shopId}/${it.itemid}` : '',
            imageUrl: it.image ? `https://cf.${domain}/file/${it.image}` : '',
            quantity: qty,
            listedPrice,
            voucherDiscount: 0,
            voucherLabel: ''
          });
        }

        // Gather shop vouchers from cart payload or shop voucher endpoint
        let shopVouchers = [];
        if (Array.isArray(so.shop_vouchers)) shopVouchers = shopVouchers.concat(so.shop_vouchers);
        if (so.voucher_info && Array.isArray(so.voucher_info.vouchers)) {
          shopVouchers = shopVouchers.concat(so.voucher_info.vouchers);
        }
        if (shopVouchers.length === 0 && shopId) {
          try {
            const svRes = await fetch(`${origin}/api/v4/voucher/get_shop_vouchers?shopid=${shopId}`, {
              credentials: 'include',
              headers: { 'x-api-source': 'pc', 'x-requested-with': 'XMLHttpRequest' }
            });
            if (svRes.ok) {
              const svJson = await svRes.json();
              const list = (svJson && svJson.data && (svJson.data.voucher_list || svJson.data.shop_vouchers)) || [];
              shopVouchers = shopVouchers.concat(list);
            }
          } catch (_) {}
        }

        const bestShop = computeBestVoucherDiscount(shopVouchers, shopSubtotal);
        for (const row of localRows) {
          if (bestShop.discount > 0 && shopSubtotal > 0) {
            const share = ((row.listedPrice * row.quantity) / shopSubtotal) * bestShop.discount;
            const perUnit = Number((share / row.quantity).toFixed(2));
            row.voucherDiscount += perUnit;
            row.voucherLabel = `Shop Voucher: ${bestShop.label}`;
          }
          cartTotalAfterShopVouchers += Math.max(0.01, row.listedPrice - row.voucherDiscount) * row.quantity;
          parsedItems.push(row);
        }
      }

      // Apply best eligible platform voucher proportionally across cart items
      const bestPlatform = computeBestVoucherDiscount(platformVouchers, cartTotalAfterShopVouchers);
      for (const row of parsedItems) {
        if (bestPlatform.discount > 0 && cartTotalAfterShopVouchers > 0) {
          const itemNet = Math.max(0.01, row.listedPrice - row.voucherDiscount) * row.quantity;
          const share = (itemNet / cartTotalAfterShopVouchers) * bestPlatform.discount;
          const perUnit = Number((share / row.quantity).toFixed(2));
          row.voucherDiscount = Number((row.voucherDiscount + perUnit).toFixed(2));
          row.voucherLabel = row.voucherLabel
            ? `${row.voucherLabel} + Platform: ${bestPlatform.label}`
            : `Platform Voucher: ${bestPlatform.label}`;
        }
        row.finalPrice = Number(Math.max(0.01, row.listedPrice - row.voucherDiscount).toFixed(2));
        items.push(row);
      }

      // Enrich API items with shop vouchers from open Shopee tab (MAIN-world API + visible Cart DOM vouchers)
      if (items.length > 0) {
        try {
          const cartTabs = await chrome.tabs.query({ url: `https://${domain}/cart*` });
          if (cartTabs.length > 0) {
            const [{ result: domVouchers }] = await chrome.scripting.executeScript({
              target: { tabId: cartTabs[0].id },
              func: () => {
                const parseP = (s) => {
                  const c = String(s || '').replace(/[^\d.,]/g, '').trim();
                  if (!c) return NaN;
                  const dc = (c.match(/\./g) || []).length;
                  const cc = (c.match(/,/g) || []).length;
                  if (dc > 1 && cc === 0) return Number(c.replace(/\./g, ''));
                  if (cc > 1 && dc === 0) return Number(c.replace(/,/g, ''));
                  if (dc === 1 && cc === 0 && /\.\d{3}$/.test(c) && c.length >= 5) return Number(c.replace(/\./g, ''));
                  return Number(c.replace(/,/g, ''));
                };
                const exactRe = /^(?:RM|S\$|Rp|₱|฿|₫)\s*[\d.,]+$/;
                const links = Array.from(document.querySelectorAll('a[href*="-i."],a[href*="/product/"]'));
                const byItemId = {};

                for (const a of links) {
                  const url = (a.href || '').split('?')[0];
                  const idMatch = url.match(/-i\.\d+\.(\d+)/) || url.match(/\/product\/\d+\/(\d+)/);
                  if (!idMatch) continue;
                  const itemId = idMatch[1];
                  if (byItemId[itemId]) continue;

                  let row = a;
                  for (let i = 0; i < 8 && row && row.parentElement; i++) {
                    row = row.parentElement;
                    if (row.querySelector('input')) break;
                  }
                  if (!row) continue;

                  const prices = [];
                  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, null, false);
                  let node;
                  while ((node = walker.nextNode())) {
                    const pEl = node.parentElement;
                    if (!pEl || pEl.closest('del,s,a')) continue;
                    const st = getComputedStyle(pEl);
                    if (st.textDecorationLine && st.textDecorationLine.includes('line-through')) continue;
                    const tr = (node.nodeValue || '').trim();
                    if (exactRe.test(tr)) {
                      const n = parseP(tr);
                      if (n > 0) prices.push(n);
                    }
                  }

                  let shopBox = null;
                  let cur = row;
                  for (let k = 0; k < 7 && cur && cur.parentElement; k++) {
                    cur = cur.parentElement;
                    const t = cur.innerText || '';
                    if (/more vouchers|shop vouchers|off applied|save\s+(?:RM|S\$|Rp|₱|฿|₫)/i.test(t)) {
                      if (cur.querySelectorAll('a[href*="-i."],a[href*="/product/"]').length <= 15) {
                        shopBox = cur;
                        break;
                      }
                    }
                  }

                  const rowText = row.innerText || '';
                  const isAfterVoucher = /after\s+voucher/i.test(rowText);
                  const secText = shopBox ? (shopBox.innerText || '') : '';
                  const vMatch = secText.match(/(?:RM|S\$|Rp|₱|฿|₫)\s*([\d.,]+)\s*off(?:\s+applied)?/i);
                  const pctMatch = secText.match(/(\d{1,2})%\s*off(?:\s+applied)?/i);
                  const qtyEl = row.querySelector('input[type="text"],input[type="number"],input[role="spinbutton"]');
                  const qty = qtyEl ? Math.max(1, parseInt(qtyEl.value, 10) || 1) : 1;

                  byItemId[itemId] = {
                    domPrice: prices[0] || 0,
                    isAfterVoucher,
                    flatOff: vMatch ? parseP(vMatch[1]) : 0,
                    flatText: vMatch ? vMatch[0] : '',
                    pctOff: pctMatch ? Number(pctMatch[1]) : 0,
                    qty
                  };
                }
                return byItemId;
              }
            });

            if (domVouchers && typeof domVouchers === 'object') {
              for (const it of items) {
                if (it.voucherDiscount > 0) continue;
                const m = (it.productUrl || '').match(/\/product\/\d+\/(\d+)/) || (it.productUrl || '').match(/-i\.\d+\.(\d+)/);
                if (!m) continue;
                const dv = domVouchers[m[1]];
                if (!dv) continue;

                const qty = it.quantity || dv.qty || 1;
                if (dv.isAfterVoucher && dv.domPrice > 0 && dv.domPrice < it.listedPrice) {
                  it.finalPrice = Number(dv.domPrice.toFixed(2));
                  it.voucherDiscount = Number((it.listedPrice - it.finalPrice).toFixed(2));
                  it.voucherLabel = dv.flatText ? `Shop Voucher: ${dv.flatText}` : 'After Voucher';
                } else if (dv.flatOff > 0 && dv.flatOff < it.listedPrice * qty) {
                  it.voucherDiscount = Number((dv.flatOff / qty).toFixed(2));
                  it.finalPrice = Number(Math.max(0.01, it.listedPrice - it.voucherDiscount).toFixed(2));
                  it.voucherLabel = `Shop Voucher: ${dv.flatText}`;
                } else if (dv.pctOff > 0 && dv.pctOff <= 50) {
                  it.voucherDiscount = Number(((it.listedPrice * dv.pctOff) / 100).toFixed(2));
                  it.finalPrice = Number(Math.max(0.01, it.listedPrice - it.voucherDiscount).toFixed(2));
                  it.voucherLabel = `Shop Voucher: ${dv.pctOff}% off`;
                } else if (dv.isAfterVoucher) {
                  it.voucherLabel = 'After Voucher';
                }
              }
            }
          }
        } catch (err) {
          console.warn('[CartPulse] Voucher enrichment skipped:', err);
        }
      }
    }
  } catch (err) {
    console.warn('[CartPulse] Direct cart API fetch failed, trying tab fallback:', err);
  }

  // 2. Fallback: If Cart API returned 0 items, read from an open Shopee Cart tab if present
  if (items.length === 0) {
    try {
      const tabs = await chrome.tabs.query({ url: `https://${domain}/cart*` });
      if (tabs.length > 0) {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tabs[0].id },
          func: async (reg) => {
            const priceRe = /(?:RM|S\$|Rp|₱|฿|₫)\s*[\d.,]+/g;
            const parseP = (s) => {
              const c = String(s || '').replace(/[^\d.,]/g, '').trim();
              if (!c) return NaN;
              const dc = (c.match(/\./g) || []).length;
              const cc = (c.match(/,/g) || []).length;
              if (dc > 1 && cc === 0) return Number(c.replace(/\./g, ''));
              if (cc > 1 && dc === 0) return Number(c.replace(/,/g, ''));
              if (dc === 1 && cc === 0 && /\.\d{3}$/.test(c) && c.length >= 5) return Number(c.replace(/\./g, ''));
              return Number(c.replace(/,/g, ''));
            };
            const scaleP = (raw) => {
              const n = Number(raw || 0);
              if (!Number.isFinite(n) || n <= 0) return 0;
              return n >= 1000 ? Number((n / 100000).toFixed(2)) : Number(n.toFixed(2));
            };

            // Try fetching user's platform vouchers from inside the authenticated Shopee tab
            let platformVouchers = [];
            try {
              const pv = await fetch('/api/v2/voucher_wallet/get_user_voucher_list?type=0&limit=30&offset=0', {
                credentials: 'include'
              });
              if (pv.ok) {
                const pj = await pv.json();
                const list = (pj && pj.data && pj.data.voucher_list) || [];
                for (const w of list) {
                  if (w && w.voucher_info && !w.voucher_info.shop_id && Number(w.voucher_info.reward_type ?? 0) === 0) {
                    platformVouchers.push(w.voucher_info);
                  }
                }
              }
            } catch (_) {}

            const links = Array.from(document.querySelectorAll('a[href*="-i."],a[href*="/product/"]'));
            const seen = new Set();
            const out = [];
            for (const a of links) {
              const url = (a.href || '').split('?')[0];
              if (!url || seen.has(url)) continue;
              const name = (a.getAttribute('title') || a.textContent || '').replace(/\s+/g, ' ').trim();
              if (!name || name.length < 3) continue;
              let row = a;
              for (let i = 0; i < 8 && row && row.parentElement; i++) {
                row = row.parentElement;
                const txt = row.innerText || '';
                if (priceRe.test(txt) && (row.querySelector('input') || row.querySelectorAll('a[href*="-i."],a[href*="/product/"]').length <= 3)) {
                  priceRe.lastIndex = 0;
                  break;
                }
                priceRe.lastIndex = 0;
              }
              if (!row) continue;
              const prices = [];
              const standalonePriceRe = /^(?:RM|S\$|Rp|₱|฿|₫)\s*[\d.,]+$/;
              const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, null, false);
              let node;
              while ((node = walker.nextNode())) {
                const pEl = node.parentElement;
                if (!pEl) continue;
                const st = getComputedStyle(pEl);
                if (st.textDecorationLine && st.textDecorationLine.includes('line-through')) continue;
                if (pEl.closest('del,s,a')) continue;
                const trimmed = (node.nodeValue || '').trim();
                if (standalonePriceRe.test(trimmed)) {
                  const n = parseP(trimmed);
                  if (n > 0) prices.push(n);
                }
              }
              if (!prices.length) continue;
              const qtyEl = row.querySelector('input[type="text"],input[type="number"],input[role="spinbutton"]');
              const qty = qtyEl ? Math.max(1, parseInt(qtyEl.value, 10) || 1) : 1;
              const imgEl = row.querySelector('img[src]');

              // Walk up to find the enclosing shop card containing "More Vouchers" / "off applied" / shop vouchers
              let shopBox = null;
              let cur = row;
              for (let k = 0; k < 7 && cur && cur.parentElement; k++) {
                cur = cur.parentElement;
                const t = cur.innerText || '';
                if (/more vouchers|shop vouchers|off applied|save\s+(?:RM|S\$|Rp|₱|฿|₫)/i.test(t)) {
                  // Make sure we didn't walk all the way up to the entire cart container
                  const prodCount = cur.querySelectorAll('a[href*="-i."],a[href*="/product/"]').length;
                  if (prodCount <= 15) {
                    shopBox = cur;
                    break;
                  }
                }
              }

              const rowText = row.innerText || '';
              const isAfterVoucherPrice = /after\s+voucher/i.test(rowText);
              const secText = shopBox ? (shopBox.innerText || '') : '';
              const vMatch = secText.match(/(?:RM|S\$|Rp|₱|฿|₫)\s*([\d.,]+)\s*off(?:\s+applied)?/i);
              const pctMatch = secText.match(/(\d{1,2})%\s*off(?:\s+applied)?/i);

              let listed = prices[0];
              let voucherDiscount = 0;
              let voucherLabel = '';
              let finalPrice = prices[0];

              if (isAfterVoucherPrice) {
                // Shopee is already showing the discounted "After Voucher" price in prices[0]
                finalPrice = prices[0];
                voucherLabel = 'After Voucher';
                if (vMatch) {
                  const off = parseP(vMatch[1]);
                  if (off > 0) {
                    voucherDiscount = Number((off / qty).toFixed(2));
                    listed = Number((finalPrice + voucherDiscount).toFixed(2));
                    voucherLabel = `Shop Voucher: ${vMatch[0]}`;
                  }
                } else if (pctMatch) {
                  const pct = Number(pctMatch[1]);
                  if (pct > 0 && pct <= 50) {
                    listed = Number((finalPrice / (1 - pct / 100)).toFixed(2));
                    voucherDiscount = Number((listed - finalPrice).toFixed(2));
                    voucherLabel = `Shop Voucher: ${pct}% off`;
                  }
                }
              } else {
                // Shopee is showing the pre-voucher listed price
                listed = prices[0];
                if (vMatch) {
                  const off = parseP(vMatch[1]);
                  if (off > 0 && off < listed * qty) {
                    voucherDiscount = Number((off / qty).toFixed(2));
                    voucherLabel = `Shop Voucher: ${vMatch[0]}`;
                  }
                } else if (pctMatch) {
                  const pct = Number(pctMatch[1]);
                  if (pct > 0 && pct <= 50) {
                    voucherDiscount = Number(((listed * pct) / 100).toFixed(2));
                    voucherLabel = `Shop Voucher: ${pct}% off`;
                  }
                }
                finalPrice = Number(Math.max(0.01, listed - voucherDiscount).toFixed(2));
              }

              seen.add(url);
              out.push({
                name: name.slice(0, 220),
                listedPrice: listed,
                voucherDiscount,
                voucherLabel,
                finalPrice,
                quantity: qty,
                productUrl: url,
                imageUrl: imgEl ? imgEl.src : '',
                region: reg
              });
            }

            // Apply best eligible platform voucher from wallet if any
            const cartNet = out.reduce((s, x) => s + x.finalPrice * x.quantity, 0);
            let bestP = { disc: 0, label: '' };
            for (const v of platformVouchers) {
              const minS = scaleP(v.min_spend || 0);
              if (minS > cartNet) continue;
              const pct = Number(v.discount_percentage || 0);
              const val = scaleP(v.discount_value || 0);
              const cap = scaleP(v.discount_cap || 0);
              let d = pct > 0 ? (cartNet * pct) / 100 : val;
              if (pct > 0 && cap > 0) d = Math.min(d, cap);
              d = Math.min(cartNet - 0.01, Number(d.toFixed(2)));
              if (d > bestP.disc) {
                bestP = { disc: d, label: pct > 0 ? `Platform ${pct}% off` : `Platform ${val} off` };
              }
            }
            if (bestP.disc > 0 && cartNet > 0) {
              for (const x of out) {
                const share = ((x.finalPrice * x.quantity) / cartNet) * bestP.disc;
                const perUnit = Number((share / x.quantity).toFixed(2));
                x.voucherDiscount = Number((x.voucherDiscount + perUnit).toFixed(2));
                x.voucherLabel = x.voucherLabel ? `${x.voucherLabel} + ${bestP.label}` : bestP.label;
                x.finalPrice = Number(Math.max(0.01, x.listedPrice - x.voucherDiscount).toFixed(2));
              }
            }
            return out;
          },
          args: [region]
        });
        if (Array.isArray(result)) items.push(...result);
      }
    } catch (err) {
      console.warn('[CartPulse] Tab fallback failed:', err);
    }
  }

  return items;
}

async function fetchShopeeOrders(domain, region, maxCompletedPages = 2, onProgress = null) {
  const origin = `https://${domain}`;

  // Prefer executing inside an open Shopee tab so requests have same-origin Referer & full Shopee cookies
  const shopeeTabs = await chrome.tabs.query({ url: `https://${domain}/*` });
  if (shopeeTabs.length > 0) {
    try {
      if (onProgress) onProgress('fetching inside Shopee tab...');
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: shopeeTabs[0].id },
        func: async (reg, maxPagesArg) => {
          const scaleP = (raw) => {
            const n = Number(raw || 0);
            if (!Number.isFinite(n) || n <= 0) return 0;
            return n >= 1000 ? Number((n / 100000).toFixed(2)) : Number(n.toFixed(2));
          };
          const orders = [];
          const seen = new Set();

          function ingest(list, fallbackStatus) {
            let added = 0;
            for (const entry of list) {
              const ic = entry.info_card || {};
              const oid = String(ic.order_id || entry.order_id || '');
              if (!oid || seen.has(oid)) continue;
              const total = scaleP(ic.final_total || ic.subtotal || 0);
              if (!total || total <= 0) continue;

              const statusText = String(
                (entry.status && entry.status.list_view_status_label && entry.status.list_view_status_label.text) ||
                entry.list_type_str ||
                fallbackStatus
              ).toLowerCase();
              let st = fallbackStatus;
              if (statusText.includes('cancel')) st = 'cancelled';
              else if (statusText.includes('refund') || statusText.includes('return')) st = 'refunded';
              else if (statusText.includes('complet') || statusText.includes('selesai')) st = 'completed';

              const cards = ic.order_list_cards || [];
              const firstCard = cards[0] || {};
              const shop = (firstCard.shop_info && firstCard.shop_info.shop_name) || '';
              const groups = (firstCard.product_info && firstCard.product_info.item_groups) || [];
              const names = [];
              let cnt = 0;
              for (const g of groups) {
                for (const it of (g.items || [])) {
                  if (it.name) names.push(it.name);
                  cnt += Number(it.amount || 1);
                }
              }
              const title = names.length
                ? names[0].slice(0, 140) + (names.length > 1 ? ` (+${names.length - 1} more)` : '')
                : `Shopee Order #${oid}`;
              const ts =
                (entry.shipping && entry.shipping.tracking_info && entry.shipping.tracking_info.ctime) ||
                ic.ctime ||
                Math.floor(Date.now() / 1000);
              const dt = new Date(ts > 1e12 ? ts : ts * 1000).toISOString().slice(0, 10);

              seen.add(oid);
              added++;
              orders.push({
                id: oid,
                total,
                date: dt,
                shop: shop.slice(0, 80),
                title,
                itemsCount: cnt || 1,
                status: st,
                region: reg
              });
            }
            return added;
          }

          async function pull(endpoint, listType, statusLabel, maxP) {
            let offset = 0;
            let emptyStreak = 0;
            for (let p = 0; p < maxP; p++) {
              try {
                const qs = listType !== null
                  ? `limit=20&list_type=${listType}&offset=${offset}`
                  : `limit=20&offset=${offset}`;
                const r = await fetch(`${endpoint}?${qs}`, { credentials: 'include' });
                if (!r.ok) break;
                const j = await r.json();
                const data = (j && j.data) || {};
                const list = data.details_list || (data.order_data && data.order_data.details_list) || [];
                if (!list.length) break;

                const added = ingest(list, statusLabel);
                const nextOff = typeof data.next_offset === 'number' ? data.next_offset : -1;
                if (nextOff === -1) break;
                if (added === 0) {
                  emptyStreak++;
                  if (emptyStreak >= 2) break;
                } else {
                  emptyStreak = 0;
                }
                offset = nextOff > offset ? nextOff : offset + list.length;
                await new Promise((res) => setTimeout(res, 140));
              } catch (_) {
                break;
              }
            }
          }

          await pull('/api/v4/order/get_order_list', 3, 'completed', maxPagesArg);
          if (maxPagesArg > 5) {
            await pull('/api/v4/order/get_all_order_and_checkout_list', null, 'completed', maxPagesArg);
          }
          await pull('/api/v4/order/get_order_list', 8, 'in_progress', maxPagesArg > 5 ? 10 : 2);
          await pull('/api/v4/order/get_order_list', 7, 'in_progress', maxPagesArg > 5 ? 5 : 1);
          return orders;
        },
        args: [region, maxCompletedPages]
      });
      if (Array.isArray(result) && result.length > 0) {
        return result;
      }
    } catch (err) {
      console.warn('[CartPulse] In-tab order fetch failed, falling back:', err);
    }
  }

  // Fallback: direct fetch from service worker if no Shopee tab is open
  const orders = [];
  const seen = new Set();

  function ingestList(list, fallbackStatus) {
    let added = 0;
    for (const entry of list) {
      const ic = entry.info_card || {};
      const oid = String(ic.order_id || entry.order_id || '');
      if (!oid || seen.has(oid)) continue;
      const total = scalePrice(ic.final_total || ic.subtotal || 0);
      if (!total || total <= 0) continue;

      const statusText = String(
        (entry.status && entry.status.list_view_status_label && entry.status.list_view_status_label.text) ||
        entry.list_type_str ||
        fallbackStatus
      ).toLowerCase();
      let st = fallbackStatus;
      if (statusText.includes('cancel')) st = 'cancelled';
      else if (statusText.includes('refund') || statusText.includes('return')) st = 'refunded';
      else if (statusText.includes('complet') || statusText.includes('selesai')) st = 'completed';

      const cards = ic.order_list_cards || [];
      const firstCard = cards[0] || {};
      const shop = (firstCard.shop_info && firstCard.shop_info.shop_name) || '';
      const groups = (firstCard.product_info && firstCard.product_info.item_groups) || [];
      const names = [];
      let cnt = 0;
      for (const g of groups) {
        for (const it of (g.items || [])) {
          if (it.name) names.push(it.name);
          cnt += Number(it.amount || 1);
        }
      }
      const title = names.length
        ? names[0].slice(0, 140) + (names.length > 1 ? ` (+${names.length - 1} more)` : '')
        : `Shopee Order #${oid}`;
      const ts =
        (entry.shipping && entry.shipping.tracking_info && entry.shipping.tracking_info.ctime) ||
        ic.ctime ||
        Math.floor(Date.now() / 1000);
      const dt = new Date(ts > 1e12 ? ts : ts * 1000).toISOString().slice(0, 10);

      seen.add(oid);
      added++;
      orders.push({
        id: oid,
        total,
        date: dt,
        shop: shop.slice(0, 80),
        title,
        itemsCount: cnt || 1,
        status: st,
        region
      });
    }
    return added;
  }

  async function pull(endpoint, listType, statusLabel, maxPages) {
    let offset = 0;
    let emptyStreak = 0;
    for (let p = 0; p < maxPages; p++) {
      try {
        const qs = listType !== null
          ? `limit=20&list_type=${listType}&offset=${offset}`
          : `limit=20&offset=${offset}`;
        const r = await fetch(`${origin}${endpoint}?${qs}`, {
          credentials: 'include',
          headers: { 'x-api-source': 'pc', 'x-requested-with': 'XMLHttpRequest' }
        });
        if (!r.ok) break;
        const j = await r.json();
        const data = (j && j.data) || {};
        const list = data.details_list || (data.order_data && data.order_data.details_list) || [];
        if (!list.length) break;

        const added = ingestList(list, statusLabel);
        if (onProgress) onProgress(orders.length);

        const nextOff = typeof data.next_offset === 'number' ? data.next_offset : -1;
        if (nextOff === -1) break;
        if (added === 0) {
          emptyStreak++;
          if (emptyStreak >= 2) break;
        } else {
          emptyStreak = 0;
        }
        offset = nextOff > offset ? nextOff : offset + list.length;
        await new Promise((res) => setTimeout(res, 150));
      } catch (_) {
        break;
      }
    }
  }

  await pull('/api/v4/order/get_order_list', 3, 'completed', maxCompletedPages);
  if (maxCompletedPages > 5) {
    // Also pull from Shopee's combined all-orders endpoint in case list_type=3 had a narrower window
    await pull('/api/v4/order/get_all_order_and_checkout_list', null, 'completed', maxCompletedPages);
  }
  await pull('/api/v4/order/get_order_list', 8, 'in_progress', maxCompletedPages > 5 ? 10 : 2);
  await pull('/api/v4/order/get_order_list', 7, 'in_progress', maxCompletedPages > 5 ? 5 : 1);
  return orders;
}

async function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);
    function listener(id, info) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function pushOrdersBatchToServer({ region, domain, orders }) {
  const cfg = await chrome.storage.local.get({
    serverUrl: 'http://192.168.69.43:3456',
    syncToken: '',
    region: 'MY'
  });
  if (!cfg.serverUrl || !cfg.syncToken) {
    return { ok: false, error: 'Set Server URL & Sync Token in CartPulse extension first.' };
  }
  const baseUrl = cfg.serverUrl.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/api/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sync-Token': cfg.syncToken.trim()
    },
    body: JSON.stringify({
      region: region || cfg.region || 'MY',
      domain: domain || REGION_DOMAINS[cfg.region] || 'shopee.com.my',
      fullSync: false,
      source: 'extension-scroll',
      items: [],
      orders
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || `HTTP ${res.status}` };

  await chrome.storage.local.set({
    syncProgressText: `Synced ${data.ordersSynced} orders (${data.ordersNew} new)...`
  });
  return { ok: true, ordersSynced: data.ordersSynced || 0, ordersNew: data.ordersNew || 0 };
}

async function collectAllOrdersViaScrollTab(domain, region) {
  let tabs = await chrome.tabs.query({ url: `https://${domain}/*` });
  let tabId;

  if (tabs.length > 0) {
    tabId = tabs[0].id;
    await chrome.tabs.update(tabId, { active: true });
  } else {
    const created = await chrome.tabs.create({ url: `https://${domain}/user/purchase`, active: true });
    tabId = created.id;
    await waitForTabComplete(tabId);
  }

  // 1. Ensure isolated-world bridge (content.js) is loaded to forward batches to CartPulse server
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js']
  }).catch(() => {});

  // 2. Run the paginated order fetcher in the page's MAIN world so it uses Shopee's patched fetch()
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (reg) => {
      if (window.__cpMainOrderSyncRunning) return;
      window.__cpMainOrderSyncRunning = true;
      let stopRequested = false;
      const onStop = (ev) => {
        if (ev.data && ev.data.source === 'CARTPULSE_STOP') stopRequested = true;
      };
      window.addEventListener('message', onStop);

      const scaleP = (raw) => {
        const n = Number(raw || 0);
        if (!Number.isFinite(n) || n <= 0) return 0;
        return n >= 1000 ? Number((n / 100000).toFixed(2)) : Number(n.toFixed(2));
      };

      let lastKnownDate = '';

      const parseOrder = (entry, fallbackStatus) => {
        const ic = entry.info_card || {};
        const oid = String(ic.order_id || entry.order_id || '');
        if (!oid) return null;
        const total = scaleP(ic.final_total || ic.subtotal || 0);
        if (!total || total <= 0) return null;

        const statusText = String(
          (entry.status && entry.status.list_view_status_label && entry.status.list_view_status_label.text) ||
          (entry.status && entry.status.header_text) ||
          entry.list_type_str ||
          fallbackStatus
        ).toLowerCase();

        let status = fallbackStatus;
        if (statusText.includes('cancel') || statusText.includes('batal')) status = 'cancelled';
        else if (statusText.includes('refund') || statusText.includes('return') || statusText.includes('pulang')) status = 'refunded';
        else if (statusText.includes('unpaid') || statusText.includes('to pay')) status = 'cancelled';
        else if (statusText.includes('complet') || statusText.includes('selesai')) status = 'completed';

        const cards = ic.order_list_cards || [];
        const firstCard = cards[0] || {};
        const shop = (firstCard.shop_info && firstCard.shop_info.shop_name) || '';
        const groups = (firstCard.product_info && firstCard.product_info.item_groups) || [];
        const names = [];
        let cnt = 0;
        for (const g of groups) {
          for (const it of (g.items || [])) {
            if (it.name) names.push(it.name);
            cnt += Number(it.amount || 1);
          }
        }
        const title = names.length
          ? names[0].slice(0, 140) + (names.length > 1 ? ` (+${names.length - 1} more)` : '')
          : `Shopee Order #${oid}`;

        // Extract real timestamp from all known Shopee order fields (never guess from order_id or stamp today!)
        const candidates = [
          entry.shipping && entry.shipping.tracking_info && entry.shipping.tracking_info.ctime,
          entry.shipping && entry.shipping.ctime,
          ic.ctime,
          entry.ctime,
          entry.create_time,
          entry.complete_time,
          firstCard.ctime
        ];
        let dt = '';
        for (const ts of candidates) {
          const n = Number(ts);
          if (Number.isFinite(n) && n > 1451606400) { // after 2016-01-01
            const d = new Date(n > 1e12 ? n : n * 1000);
            const yr = d.getUTCFullYear();
            if (!Number.isNaN(d.getTime()) && yr >= 2016 && yr <= 2030) {
              dt = d.toISOString().slice(0, 10);
              break;
            }
          }
        }
        let hasExactDate = false;
        if (dt) {
          lastKnownDate = dt;
          hasExactDate = true;
        } else {
          // Temporary date until get_order_detail backfills exact create_time
          dt = lastKnownDate || '2020-01-01';
        }

        return {
          id: oid,
          total,
          date: dt,
          shop: shop.slice(0, 80),
          title,
          itemsCount: cnt || 1,
          status,
          region: reg,
          _missingDate: !hasExactDate
        };
      };

      function parseDateFromOrderSn(sn) {
        if (!sn || typeof sn !== 'string') return '';
        const m = sn.trim().match(/^(\d{2})(\d{2})(\d{2})[A-Z0-9]{6,}$/i);
        if (!m) return '';
        const yr = 2000 + Number(m[1]);
        const mo = Number(m[2]);
        const dy = Number(m[3]);
        if (yr >= 2016 && yr <= 2030 && mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
          return `${yr}-${String(mo).padStart(2, '0')}-${String(dy).padStart(2, '0')}`;
        }
        return '';
      }

      function extractExactDateFromDetail(obj) {
        let bestTs = 0;
        let snDate = '';
        let strDate = '';
        const visited = new Set();
        const keyRe = /create_time|order_time|pay_time|ctime|checkout_time|time/i;
        function walk(node, depth) {
          if (!node || typeof node !== 'object' || depth > 8 || visited.has(node)) return;
          visited.add(node);
          if (Array.isArray(node)) {
            for (const x of node) walk(x, depth + 1);
            return;
          }
          for (const [k, v] of Object.entries(node)) {
            if (typeof v === 'string') {
              if (!snDate && /order_sn|ordersn/i.test(k)) {
                snDate = parseDateFromOrderSn(v);
              }
              if (!snDate && /^[12]\d[01]\d[0-3]\d[A-Z0-9]{8}$/.test(v.trim())) {
                snDate = parseDateFromOrderSn(v);
              }
              if (!strDate) {
                const dm = v.match(/\b(\d{2})-(\d{2})-(20\d{2})\b/);
                if (dm) {
                  const dy = Number(dm[1]), mo = Number(dm[2]), yr = Number(dm[3]);
                  if (yr >= 2016 && yr <= 2030 && mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
                    strDate = `${yr}-${String(mo).padStart(2, '0')}-${String(dy).padStart(2, '0')}`;
                  }
                }
              }
            } else if (typeof v === 'number' && keyRe.test(k) && v > 1451606400 && v < 1924992000) {
              if (!bestTs || v < bestTs) bestTs = v;
            } else if (v && typeof v === 'object') {
              walk(v, depth + 1);
            }
          }
        }
        walk(obj, 0);
        if (snDate) return snDate;
        if (bestTs) {
          const d = new Date(bestTs * 1000);
          if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
        }
        return strDate;
      }

      const seen = new Set();
      const missingDateOrders = [];
      let lastReason = '';
      let totalPages = 0;
      window.postMessage({ source: 'CARTPULSE_MAIN_START' }, '*');

      async function pull(endpoint, listType, fallbackStatus, maxPages) {
        let offset = 0;
        let emptyStreak = 0;
        for (let p = 0; p < maxPages && !stopRequested; p++) {
          try {
            const qs = listType !== null
              ? `limit=20&list_type=${listType}&offset=${offset}`
              : `limit=20&offset=${offset}`;
            const res = await window.fetch(`${endpoint}?${qs}`, { credentials: 'include' });
            if (!res.ok) {
              lastReason = `HTTP ${res.status} at offset ${offset}`;
              break;
            }
            const json = await res.json();
            const data = (json && json.data) || {};
            const list =
              (data.order_data && data.order_data.details_list) ||
              data.details_list ||
              [];
            if (!list.length) {
              lastReason = `end at offset ${offset}`;
              break;
            }

            const batch = [];
            for (const entry of list) {
              const parsed = parseOrder(entry, fallbackStatus);
              if (parsed && !seen.has(parsed.id)) {
                seen.add(parsed.id);
                if (parsed._missingDate) missingDateOrders.push(parsed);
                batch.push(parsed);
              }
            }

            totalPages++;
            if (batch.length > 0) {
              window.postMessage({ source: 'CARTPULSE_MAIN_BATCH', region: reg, page: totalPages, orders: batch }, '*');
              emptyStreak = 0;
            } else {
              emptyStreak++;
              if (emptyStreak >= 3) break;
            }

            const nextOff =
              typeof (data.order_data && data.order_data.next_offset) === 'number'
                ? data.order_data.next_offset
                : typeof data.next_offset === 'number'
                  ? data.next_offset
                  : -1;
            if (nextOff === -1) break;
            offset = nextOff > offset ? nextOff : offset + list.length;
            await new Promise((r) => setTimeout(r, 200));
          } catch (err) {
            lastReason = err.message || 'fetch error';
            break;
          }
        }
      }

      try {
        // Pull specific status buckets FIRST so In Progress, Cancelled & Refunded keep their exact status
        lastKnownDate = '';
        await pull('/api/v4/order/get_order_list', 7, 'in_progress', 5);   // To Ship
        if (!stopRequested) {
          lastKnownDate = '';
          await pull('/api/v4/order/get_order_list', 8, 'in_progress', 10); // To Receive
        }
        if (!stopRequested) {
          lastKnownDate = '';
          await pull('/api/v4/order/get_order_list', 4, 'cancelled', 30);   // Cancelled
        }
        if (!stopRequested) {
          lastKnownDate = '';
          await pull('/api/v4/order/get_order_list', 9, 'refunded', 20);    // Return / Refund
          await pull('/api/v4/order/get_order_list', 12, 'refunded', 20);   // Return / Refund (alt)
        }
        if (!stopRequested) {
          lastKnownDate = '';
          await pull('/api/v4/order/get_order_list', 3, 'completed', 300);  // Completed
        }
        if (!stopRequested) {
          lastKnownDate = '';
          await pull('/api/v4/order/get_all_order_and_checkout_list', null, 'completed', 300);
        }

        // Exact Date Backfill: fetch original create_time for orders missing a list timestamp
        if (!stopRequested && missingDateOrders.length > 0) {
          let done = 0;
          let oldestFound = '';
          const updatedBatch = [];
          const chunkSize = 4;

          for (let i = 0; i < missingDateOrders.length && !stopRequested; i += chunkSize) {
            const chunk = missingDateOrders.slice(i, i + chunkSize);
            await Promise.all(chunk.map(async (ord) => {
              try {
                const r = await window.fetch(`/api/v4/order/get_order_detail?order_id=${ord.id}`, { credentials: 'include' });
                if (!r.ok) return;
                const j = await r.json();
                const exactDt = extractExactDateFromDetail(j && j.data);
                if (exactDt) {
                  ord.date = exactDt;
                  if (!oldestFound || exactDt < oldestFound) oldestFound = exactDt;
                  updatedBatch.push(ord);
                }
              } catch (_) {}
            }));

            done = Math.min(missingDateOrders.length, i + chunk.length);
            window.postMessage({
              source: 'CARTPULSE_MAIN_PROGRESS',
              text: `🛒 KageCart: Backfilling exact dates ${done}/${missingDateOrders.length}${oldestFound ? ` • oldest: ${oldestFound}` : ''}`
            }, '*');

            if (updatedBatch.length >= 20 || done >= missingDateOrders.length) {
              if (updatedBatch.length > 0) {
                window.postMessage({
                  source: 'CARTPULSE_MAIN_BATCH',
                  region: reg,
                  page: totalPages,
                  orders: updatedBatch.splice(0, updatedBatch.length)
                }, '*');
              }
            }
            await new Promise((r) => setTimeout(r, 160));
          }
        }
      } finally {
        window.removeEventListener('message', onStop);
        window.__cpMainOrderSyncRunning = false;
        window.postMessage({ source: 'CARTPULSE_MAIN_DONE', reason: lastReason }, '*');
      }
    },
    args: [region]
  });

  return { started: true };
}

async function performSync({ includeCart = true, fullOrders = false } = {}) {
  const cfg = await chrome.storage.local.get({
    serverUrl: 'http://192.168.69.43:3456',
    syncToken: '',
    region: 'MY'
  });

  if (!cfg.serverUrl || !cfg.syncToken) {
    return { ok: false, error: 'Please set your CartPulse Server URL and Sync Token first.' };
  }

  const region = REGION_DOMAINS[cfg.region] ? cfg.region : 'MY';
  const domain = REGION_DOMAINS[region];

  await chrome.storage.local.set({ syncInProgress: true, syncProgressText: 'Fetching Shopee data...' });

  try {
    if (fullOrders) {
      // Kick off live incremental scroll-sync in the My Purchases tab (never times out!)
      await collectAllOrdersViaScrollTab(domain, region);
      await chrome.storage.local.set({
        syncInProgress: false,
        syncProgressText: ''
      });
      return {
        ok: true,
        at: new Date().toISOString(),
        syncedCount: 0,
        dropsFound: 0,
        ordersSynced: 0,
        ordersNew: 0,
        voucherSavings: 0,
        region,
        liveScrollStarted: true
      };
    }

    const items = includeCart ? await fetchShopeeCartAndVouchers(domain, region) : [];
    const orders = await fetchShopeeOrders(domain, region, 2, (cnt) => {
      chrome.storage.local.set({ syncProgressText: `Fetched ${cnt} recent orders...` });
    });

    if (items.length === 0 && orders.length === 0) {
      throw new Error(`No cart items or orders found on ${domain}. Make sure you are logged into Shopee in this browser.`);
    }

    const baseUrl = cfg.serverUrl.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sync-Token': cfg.syncToken.trim()
      },
      body: JSON.stringify({
        region,
        domain,
        fullSync: items.length > 0,
        source: fullOrders ? 'extension-full' : 'extension-auto',
        items,
        orders
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Server error (${res.status})`);
    }

    const voucherSavings = items.reduce((acc, it) => acc + Number(it.voucherDiscount || 0) * Number(it.quantity || 1), 0);
    const statusObj = {
      ok: true,
      at: new Date().toISOString(),
      syncedCount: data.syncedCount || 0,
      dropsFound: data.dropsFound || 0,
      ordersSynced: data.ordersSynced || 0,
      ordersNew: data.ordersNew || 0,
      voucherSavings: Number(voucherSavings.toFixed(2)),
      region
    };

    await chrome.storage.local.set({
      lastSync: statusObj,
      lastError: '',
      syncInProgress: false,
      syncProgressText: ''
    });

    if (data.dropsFound > 0) {
      chrome.action.setBadgeBackgroundColor({ color: '#059669' });
      chrome.action.setBadgeText({ text: String(data.dropsFound) });
    } else {
      chrome.action.setBadgeText({ text: '' });
    }

    return statusObj;
  } catch (err) {
    await chrome.storage.local.set({
      lastError: err.message || 'Sync failed',
      syncInProgress: false,
      syncProgressText: ''
    });
    return { ok: false, error: err.message || 'Sync failed' };
  }
}

async function configureAlarm(intervalMinutes) {
  await chrome.alarms.clear(ALARM_NAME);
  const mins = Number(intervalMinutes || 0);
  if (mins >= 15) {
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: mins });
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const cfg = await chrome.storage.local.get({ intervalMinutes: 60 });
  await configureAlarm(cfg.intervalMinutes);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    performSync({ includeCart: true, fullOrders: false });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'PUSH_ORDERS_BATCH') {
    pushOrdersBatchToServer(msg).then(sendResponse);
    return true;
  }
  if (msg.type === 'ORDER_PROGRESS') {
    chrome.storage.local.set({ syncProgressText: `Captured ${msg.count} all-time orders...` });
    return false;
  }
  if (msg.type === 'SAVE_CONFIG') {
    chrome.storage.local.set({
      serverUrl: msg.serverUrl,
      syncToken: msg.syncToken,
      region: msg.region,
      intervalMinutes: msg.intervalMinutes
    }).then(async () => {
      await configureAlarm(msg.intervalMinutes);
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg.type === 'SYNC_NOW') {
    performSync({ includeCart: true, fullOrders: Boolean(msg.fullOrders) }).then(sendResponse);
    return true;
  }
});
