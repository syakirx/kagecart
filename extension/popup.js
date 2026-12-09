const $ = (id) => document.getElementById(id);

function renderStatus(data) {
  const box = $('statusBox');
  if (data.syncInProgress) {
    box.className = 'status';
    box.textContent = data.syncProgressText || 'Syncing with Shopee...';
    return;
  }
  if (data.lastError) {
    box.className = 'status err';
    box.textContent = `Error: ${data.lastError}`;
    return;
  }
  if (data.lastSync && data.lastSync.ok) {
    const s = data.lastSync;
    const t = new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    box.className = 'status ok';
    box.innerHTML =
      `<strong>Synced at ${t} (${s.region})</strong><br>` +
      `Cart: ${s.syncedCount} items` +
      (s.voucherSavings > 0 ? ` • 🎟 ${s.voucherSavings} voucher savings` : '') +
      (s.dropsFound > 0 ? ` • 🔥 ${s.dropsFound} drop(s)` : '') +
      `<br>Orders synced: ${s.ordersSynced} (${s.ordersNew} new)`;
  }
}

async function loadState() {
  const data = await chrome.storage.local.get({
    serverUrl: 'http://192.168.69.43:3456',
    syncToken: '',
    region: 'MY',
    intervalMinutes: 60,
    lastSync: null,
    lastError: '',
    syncInProgress: false,
    syncProgressText: ''
  });
  $('serverUrl').value = data.serverUrl;
  $('syncToken').value = data.syncToken;
  $('region').value = data.region;
  $('interval').value = String(data.intervalMinutes);
  $('openDashLink').href = data.serverUrl || 'http://192.168.69.43:3456';
  renderStatus(data);
}

async function saveConfig() {
  const serverUrl = $('serverUrl').value.trim().replace(/\/+$/, '');
  const syncToken = $('syncToken').value.trim();
  const region = $('region').value;
  const intervalMinutes = Number($('interval').value);
  $('openDashLink').href = serverUrl || 'http://192.168.69.43:3456';

  await chrome.runtime.sendMessage({
    type: 'SAVE_CONFIG',
    serverUrl,
    syncToken,
    region,
    intervalMinutes
  });
}

$('btnSave').addEventListener('click', async () => {
  await saveConfig();
  const box = $('statusBox');
  box.className = 'status ok';
  box.textContent = 'Settings saved! Auto-check schedule updated.';
});

async function triggerSync(fullOrders) {
  await saveConfig();
  $('btnSyncNow').disabled = true;
  $('btnSyncAllOrders').disabled = true;
  const box = $('statusBox');
  box.className = 'status';
  box.textContent = fullOrders
    ? 'Fetching cart, vouchers & all-time orders (this may take 15–30s)...'
    : 'Fetching cart, vouchers & recent orders...';

  const poller = setInterval(async () => {
    const st = await chrome.storage.local.get(['syncInProgress', 'syncProgressText']);
    if (st.syncInProgress && st.syncProgressText) {
      box.textContent = st.syncProgressText;
    }
  }, 500);

  const res = await chrome.runtime.sendMessage({ type: 'SYNC_NOW', fullOrders });
  clearInterval(poller);
  $('btnSyncNow').disabled = false;
  $('btnSyncAllOrders').disabled = false;

  if (!res || !res.ok) {
    box.className = 'status err';
    box.textContent = `Error: ${(res && res.error) || 'Sync failed'}`;
  } else {
    const st = await chrome.storage.local.get(['lastSync', 'lastError', 'syncInProgress']);
    renderStatus(st);
  }
}

$('btnSyncNow').addEventListener('click', () => triggerSync(false));
$('btnSyncAllOrders').addEventListener('click', () => triggerSync(true));

loadState();
