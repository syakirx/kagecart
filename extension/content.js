(() => {
  if (window.__cartpulseBridgeLoaded) return;
  window.__cartpulseBridgeLoaded = true;

  let totalSaved = 0;
  let oldestDate = '';

  function showHud(text, showStop = false) {
    if (!document.body) return;
    let hud = document.getElementById('cartpulse-scroll-hud');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'cartpulse-scroll-hud';
      hud.style.cssText =
        'position:fixed;bottom:20px;right:20px;z-index:999999;background:#0f172a;color:#fff;padding:12px 16px;border-radius:10px;font:600 13px/1.4 -apple-system,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35);display:flex;align-items:center;gap:10px;';
      document.body.appendChild(hud);
    }
    hud.innerHTML = `<span>${text}</span>` +
      (showStop
        ? `<button id="cpStopBtn" style="background:#ee4d2d;color:#fff;border:none;border-radius:6px;padding:4px 9px;font:700 12px sans-serif;cursor:pointer;">Stop</button>`
        : '');
    const stopBtn = document.getElementById('cpStopBtn');
    if (stopBtn) {
      stopBtn.onclick = () => window.postMessage({ source: 'CARTPULSE_STOP' }, '*');
    }
  }

  window.addEventListener('message', (ev) => {
    if (!ev.data) return;

    if (ev.data.source === 'CARTPULSE_MAIN_START') {
      totalSaved = 0;
      oldestDate = '';
      showHud('🛒 KageCart: Fetching all-time Shopee orders...', true);
      return;
    }

    if (ev.data.source === 'CARTPULSE_MAIN_BATCH') {
      const orders = ev.data.orders || [];
      for (const o of orders) {
        if (o.date && (!oldestDate || o.date < oldestDate)) oldestDate = o.date;
      }
      chrome.runtime.sendMessage(
        {
          type: 'PUSH_ORDERS_BATCH',
          region: ev.data.region,
          domain: location.hostname,
          orders
        },
        (resp) => {
          if (resp && resp.ok) {
            totalSaved += resp.ordersSynced || orders.length;
            showHud(
              `🛒 KageCart: ${totalSaved} orders synced${oldestDate ? ` • oldest: ${oldestDate}` : ''} (page ${ev.data.page || 1})`,
              true
            );
          } else if (resp && resp.error) {
            showHud(`⚠️ KageCart error: ${resp.error}`, false);
          }
        }
      );
      return;
    }

    if (ev.data.source === 'CARTPULSE_MAIN_PROGRESS') {
      showHud(ev.data.text, true);
      return;
    }

    if (ev.data.source === 'CARTPULSE_MAIN_DONE') {
      const reason = ev.data.reason ? ` (${ev.data.reason})` : '';
      showHud(
        `✅ KageCart: Done! ${totalSaved} orders synced${oldestDate ? ` • oldest: ${oldestDate}` : ''}${totalSaved === 0 ? reason : ''}`,
        false
      );
    }
  });
})();
