(() => {
  const state = {
    user: null,
    page: 'cart',
    items: [],
    summary: null,
    alerts: [],
    status: 'active',
    region: 'ALL',
    search: '',
    sort: 'updated',
    selectedArchivedIds: new Set(),
    activeHistoryItemId: null,
    spending: {
      orders: [],
      summary: null,
      status: 'in_progress',
      region: 'ALL',
      year: String(new Date().getFullYear()),
      search: ''
    }
  };

  const REGION_META = {
    MY: { symbol: 'RM', decimals: 2 },
    SG: { symbol: 'S$', decimals: 2 },
    ID: { symbol: 'Rp', decimals: 0 },
    PH: { symbol: '₱', decimals: 2 },
    TH: { symbol: '฿', decimals: 2 },
    VN: { symbol: '₫', decimals: 0 }
  };

  const $ = (id) => document.getElementById(id);

  function fmtPrice(amount, regionCode) {
    const meta = REGION_META[regionCode] || REGION_META.MY;
    const num = Number(amount);
    if (!Number.isFinite(num)) return `${meta.symbol}0`;
    return `${meta.symbol}${num.toLocaleString('en-US', {
      minimumFractionDigits: meta.decimals,
      maximumFractionDigits: meta.decimals
    })}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDate(isoStr) {
    if (!isoStr) return '—';
    const d = new Date(isoStr.includes('T') ? isoStr : isoStr.replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return isoStr;
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function formatShortDate(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr.includes('T') ? isoStr : isoStr.replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return isoStr;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  async function api(url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    };
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // =========================================================
  // Bookmarklet Generator (Cart + Order History, CSP & Mixed-Content safe)
  // =========================================================
  function buildBookmarkletCode(serverUrl, syncToken) {
    const cleanBase = String(serverUrl || window.location.origin).replace(/\/+$/, '');
    const script = `(function(){
      var h=location.hostname.toLowerCase();
      if(h.indexOf('shopee.')===-1){alert('Please open Shopee (e.g. shopee.com.my/cart or /user/purchase), then click this bookmark.');return;}
      var syncUrl=${JSON.stringify(cleanBase + '/sync')};
      var tok=${JSON.stringify(syncToken)};
      var w=window.open(syncUrl+'?mode=pm','_blank');
      var ready=false,pendingPayload=null;
      function sendIfReady(){
        if(w&&ready&&pendingPayload){
          w.postMessage({type:'CP_SYNC',token:tok,payload:pendingPayload},'*');
          pendingPayload=null;
        }
      }
      window.addEventListener('message',function onM(ev){
        if(ev.data&&ev.data.type==='CP_READY'){ready=true;sendIfReady();}
      });
      (async function(){
      var reg=h.indexOf('.sg')>-1?'SG':h.indexOf('.co.id')>-1?'ID':h.indexOf('.ph')>-1?'PH':h.indexOf('.co.th')>-1?'TH':h.indexOf('.vn')>-1?'VN':'MY';
      var priceRe=/(?:RM|S\\$|Rp|₱|฿|₫)\\s*[\\d.,]+/g;
      function parseP(s){
        var c=String(s||'').replace(/[^\\d.,]/g,'').trim();if(!c)return NaN;
        var dc=(c.match(/\\./g)||[]).length,cc=(c.match(/,/g)||[]).length;
        if(dc>1&&cc===0)return Number(c.replace(/\\./g,''));
        if(cc>1&&dc===0)return Number(c.replace(/,/g,''));
        if(dc===1&&cc===0&&/\\.\\d{3}$/.test(c)&&c.length>=5)return Number(c.replace(/\\./g,''));
        return Number(c.replace(/,/g,''));
      }
      var items=[];
      if(location.pathname.indexOf('/cart')>-1){
        var links=Array.from(document.querySelectorAll('a[href*="-i."],a[href*="/product/"]'));
        var seen=new Set();
        links.forEach(function(a){
          var url=(a.href||'').split('?')[0];
          if(!url||seen.has(url))return;
          var name=(a.getAttribute('title')||a.textContent||'').replace(/\\s+/g,' ').trim();
          if(!name||name.length<3)return;
          var row=a;
          for(var i=0;i<8&&row&&row.parentElement;i++){
            row=row.parentElement;
            var txt=row.innerText||'';
            if(priceRe.test(txt)&&(row.querySelector('input')||row.querySelectorAll('a[href*="-i."],a[href*="/product/"]').length<=3)){
              priceRe.lastIndex=0;break;
            }
            priceRe.lastIndex=0;
          }
          if(!row)return;
          var prices=[];
          var exactRe=/^(?:RM|S\\$|Rp|₱|฿|₫)\\s*[\\d.,]+$/;
          var walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT,null,false);
          var node;
          while((node=walker.nextNode())){
            var pEl=node.parentElement;if(!pEl)continue;
            var st=getComputedStyle(pEl);
            if(st.textDecorationLine&&st.textDecorationLine.indexOf('line-through')>-1)continue;
            if(pEl.closest('del,s,a'))continue;
            var tr=(node.nodeValue||'').trim();
            if(exactRe.test(tr)){var n=parseP(tr);if(n>0)prices.push(n);}
          }
          if(!prices.length)return;
          var price=prices[0];
          var qtyEl=row.querySelector('input[type="text"],input[type="number"],input[role="spinbutton"]');
          var qty=qtyEl?Math.max(1,parseInt(qtyEl.value,10)||1):1;
          var imgEl=row.querySelector('img[src]');
          var img=imgEl?imgEl.src:'';
          var varEl=Array.from(row.querySelectorAll('div,span,button')).find(function(el){
            var t=(el.textContent||'').trim();
            return t.length>3&&t.length<80&&/variation|variant|variasi|option/i.test(t)&&el.children.length<=2;
          });
          var variation=varEl?varEl.textContent.replace(/variations?:?/i,'').replace(/\\s+/g,' ').trim():'';
          seen.add(url);
          items.push({name:name.slice(0,220),price:price,quantity:qty,productUrl:url,imageUrl:img,variation:variation,region:reg});
        });
      }
      var orders=[],ordSeen=new Set();
      var hud=document.createElement('div');
      hud.style.cssText='position:fixed;bottom:20px;right:20px;z-index:999999;background:#0f172a;color:#fff;padding:12px 18px;border-radius:10px;font:600 13px/1.4 -apple-system,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.3);';
      hud.textContent='🛒 KageCart: Syncing cart & all-time orders...';
      document.body.appendChild(hud);
      async function fetchOrders(listType,statusLabel,maxPages){
        for(var p=0;p<maxPages;p++){
          try{
            var r=await fetch('/api/v4/order/get_order_list?limit=20&list_type='+listType+'&offset='+(p*20),{credentials:'include'});
            if(!r.ok)break;
            var j=await r.json();
            var list=(j&&j.data&&j.data.details_list)||[];
            if(!list.length)break;
            var addedThisPage=0;
            list.forEach(function(entry){
              var ic=entry.info_card||{};
              var oid=String(ic.order_id||entry.order_id||'');
              if(!oid||ordSeen.has(oid))return;
              var rawTotal=Number(ic.final_total||ic.subtotal||0);
              var total=rawTotal>=1000?Number((rawTotal/100000).toFixed(2)):rawTotal;
              if(!total||total<=0)return;
              var cards=ic.order_list_cards||[];
              var firstCard=cards[0]||{};
              var shop=(firstCard.shop_info&&firstCard.shop_info.shop_name)||'';
              var groups=(firstCard.product_info&&firstCard.product_info.item_groups)||[];
              var names=[],cnt=0;
              groups.forEach(function(g){
                (g.items||[]).forEach(function(it){
                  if(it.name)names.push(it.name);
                  cnt+=Number(it.amount||1);
                });
              });
              var title=names.length?(names[0].slice(0,140)+(names.length>1?' (+'+(names.length-1)+' more)':'')):'Shopee Order #'+oid;
              var ts=(entry.shipping&&entry.shipping.tracking_info&&entry.shipping.tracking_info.ctime)||ic.ctime||Math.floor(Date.now()/1000);
              var dt=new Date(ts>1e12?ts:ts*1000).toISOString().slice(0,10);
              ordSeen.add(oid);
              addedThisPage++;
              orders.push({id:oid,total:total,date:dt,shop:shop.slice(0,80),title:title,itemsCount:cnt||1,status:statusLabel,region:reg});
            });
            hud.textContent='🛒 KageCart: Fetched '+orders.length+' orders...';
            if(list.length<20||addedThisPage===0)break;
            if(j&&j.data&&j.data.next_offset===-1)break;
            await new Promise(function(res){setTimeout(res,120);});
          }catch(e){break;}
        }
      }
      await fetchOrders(3,'completed',200);
      await fetchOrders(8,'in_progress',10);
      await fetchOrders(7,'in_progress',5);
      hud.remove();
      if(!items.length&&!orders.length){
        alert('No cart items or order history detected. Make sure you are signed into Shopee on your Cart or My Purchases page.');
        return;
      }
      var payload={region:reg,domain:h,fullSync:items.length>0,source:'bookmarklet',items:items,orders:orders};
      if(w){
        pendingPayload=payload;
        sendIfReady();
      }else{
        var jsonStr=JSON.stringify(payload);
        if(navigator.clipboard){navigator.clipboard.writeText(jsonStr).catch(function(){});}
        alert('Popup was blocked by your browser. We recommend installing the KageCart Companion Extension (works with uBlock & zero popups!), OR paste the copied JSON into Manual JSON Import.');
      }
      })();
    })();`;
    return 'javascript:' + script.replace(/\n\s*/g, '');
  }

  function refreshBookmarkletUI() {
    if (!state.user) return;
    const serverInput = $('bookmarkletServerUrl');
    if (!serverInput.value) {
      serverInput.value = window.location.origin;
    }
    const href = buildBookmarkletCode(serverInput.value, state.user.syncToken);
    $('bookmarkletLink').setAttribute('href', href);
    $('syncTokenDisplay').textContent = state.user.syncToken;
  }

  // =========================================================
  // View Switching & Auth
  // =========================================================
  function showAuthView() {
    $('authView').classList.remove('hidden');
    $('appView').classList.add('hidden');
  }

  function showAppView() {
    $('authView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    const name = state.user.displayName || state.user.username;
    $('userNameLabel').textContent = name;
    $('userAvatar').textContent = name.charAt(0).toUpperCase();
    $('addRegion').value = state.user.defaultRegion || 'MY';
    $('navTabAdmin').classList.toggle('hidden', !state.user.isAdmin);
    refreshBookmarkletUI();
  }

  function switchPage(page) {
    if (page === 'admin' && !state.user?.isAdmin) page = 'cart';
    state.page =
      page === 'spending' ? 'spending' :
      page === 'guide' ? 'guide' :
      page === 'admin' ? 'admin' : 'cart';
    document.querySelectorAll('#mainNavTabs .nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-page') === state.page);
    });
    $('pageCart').classList.toggle('hidden', state.page !== 'cart');
    $('pageSpending').classList.toggle('hidden', state.page !== 'spending');
    $('pageGuide').classList.toggle('hidden', state.page !== 'guide');
    $('pageAdmin').classList.toggle('hidden', state.page !== 'admin');
    $('btnAddItem').classList.toggle('hidden', state.page !== 'cart');
    $('btnAddOrder').classList.toggle('hidden', state.page !== 'spending');
    if (state.page === 'spending') {
      loadSpending();
    } else if (state.page === 'admin') {
      loadAdminOverview();
    } else if (state.page === 'cart') {
      loadItems();
    }
  }

  async function applyAuthConfig() {
    try {
      const cfg = await api('/api/auth/config');
      const allow = cfg.allowRegistration !== false;
      $('tabRegister').classList.toggle('hidden', !allow);
      if (!allow) {
        $('tabLogin').click();
      }
    } catch (_) {}
  }

  async function initAuth() {
    applyAuthConfig();
    try {
      const data = await api('/api/auth/me');
      state.user = data.user;
      showAppView();
      if (window.location.hash === '#spending') {
        switchPage('spending');
        await loadAlerts();
      } else if (window.location.hash === '#admin' && state.user.isAdmin) {
        switchPage('admin');
        await loadAlerts();
      } else {
        await Promise.all([loadItems(), loadAlerts()]);
      }
    } catch {
      state.user = null;
      showAuthView();
    }
  }

  // =========================================================
  // Data Loading & Rendering
  // =========================================================
  async function loadItems() {
    const params = new URLSearchParams({
      status: state.status,
      region: state.region,
      search: state.search,
      sort: state.sort
    });
    const data = await api(`/api/items?${params.toString()}`);
    state.items = data.items;
    state.summary = data.summary;
    renderKPIs();
    renderItems();
  }

  async function loadAlerts() {
    const data = await api('/api/alerts');
    state.alerts = data.alerts;
    renderAlertIndicators(data.unreadCount);
  }

  function renderKPIs() {
    const s = state.summary;
    if (!s) return;

    if (s.totalsByCurrency.length === 0) {
      $('kpiCartTotal').textContent = fmtPrice(0, state.user?.defaultRegion || 'MY');
    } else {
      $('kpiCartTotal').textContent = s.totalsByCurrency
        .map((t) => fmtPrice(t.total, t.region))
        .join(' · ');
    }

    $('kpiLastSync').textContent = s.lastSync
      ? `Last sync: ${formatDate(s.lastSync.created_at)}`
      : 'Not synced yet';

    $('kpiItemCount').textContent = String(s.activeCount);
    $('kpiArchivedCount').textContent = `${s.archivedCount} archived`;
    $('kpiDrops').textContent = String(s.dropsCount);
    $('kpiTargets').textContent = `${s.targetHitsCount} target price${s.targetHitsCount === 1 ? '' : 's'} hit`;

    if (s.savingsByCurrency.length === 0 && (!s.voucherSavingsByCurrency || s.voucherSavingsByCurrency.length === 0)) {
      $('kpiSavings').textContent = fmtPrice(0, state.user?.defaultRegion || 'MY');
    } else if (s.voucherSavingsByCurrency && s.voucherSavingsByCurrency.length > 0) {
      $('kpiSavings').textContent = s.voucherSavingsByCurrency
        .map((t) => fmtPrice(t.total, t.region))
        .join(' · ');
    } else {
      $('kpiSavings').textContent = s.savingsByCurrency
        .map((t) => fmtPrice(t.total, t.region))
        .join(' · ');
    }

    const vSub = $('kpiVoucherSavings');
    if (vSub) {
      if (s.voucherSavingsByCurrency && s.voucherSavingsByCurrency.length > 0) {
        vSub.textContent = '🎟 Available vouchers applied';
      } else {
        vSub.textContent = 'Savings vs. peak tracked price';
      }
    }
  }

  function renderAlertIndicators(unreadCount) {
    const badge = $('alertBadge');
    const banner = $('alertsBanner');
    if (unreadCount > 0) {
      badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
      badge.classList.remove('hidden');
      const latestAlert = state.alerts.find((a) => !a.isRead) || null;
      if (latestAlert) {
        const isUp = latestAlert.type === 'price_increase' || latestAlert.delta > 0;
        const dir = isUp ? 'increased' : 'dropped';
        banner.classList.toggle('up', isUp);
        $('alertsBannerText').innerHTML =
          `<strong>${isUp ? '📈' : '📉'} ${unreadCount} new price alert${unreadCount === 1 ? '' : 's'}:</strong> ` +
          `${escapeHtml(latestAlert.itemName)} ${dir} from ${fmtPrice(latestAlert.oldPrice, latestAlert.region)} ` +
          `to <strong>${fmtPrice(latestAlert.newPrice, latestAlert.region)}</strong> (${latestAlert.percentChange > 0 ? '+' : ''}${latestAlert.percentChange}%).`;
        banner.classList.remove('hidden');
      }
    } else {
      badge.classList.add('hidden');
      banner.classList.add('hidden');
    }
  }

  function updateArchivedBulkBar() {
    const bar = $('archivedBulkBar');
    if (!bar) return;
    const isArchived = state.status === 'archived' && state.items.length > 0;
    bar.classList.toggle('hidden', !isArchived);
    if (!isArchived) return;

    const visibleIds = new Set(state.items.map((i) => i.id));
    for (const id of [...state.selectedArchivedIds]) {
      if (!visibleIds.has(id)) state.selectedArchivedIds.delete(id);
    }

    const selCount = state.selectedArchivedIds.size;
    const allSelected = state.items.length > 0 && selCount === state.items.length;
    $('chkSelectAllArchived').checked = allSelected;
    $('archivedSelectLabel').textContent = `Select All (${state.items.length} archived)`;
    const delBtn = $('btnDeleteSelectedArchived');
    delBtn.textContent = `🗑 Delete Selected (${selCount})`;
    delBtn.disabled = selCount === 0;
  }

  function renderItems() {
    const container = $('itemsContainer');
    const header = $('itemsHeader');
    updateArchivedBulkBar();

    if (state.items.length === 0) {
      header.classList.add('hidden');
      const isCleanAccount = state.summary && state.summary.activeCount === 0 && state.summary.archivedCount === 0;
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🛒</div>
          <h3>${isCleanAccount ? 'Your price monitor is ready' : 'No matching items'}</h3>
          <p>${
            isCleanAccount
              ? 'Drag the 1-click bookmarklet to your browser bar to sync your real Shopee cart, or load sample data to explore price charts and drop alerts right away.'
              : 'Try adjusting your search query, region filter, or status tab.'
          }</p>
          <div class="empty-actions">
            <button class="btn btn-primary" id="emptySyncBtn" type="button">⚡ Set Up 1-Click Sync</button>
            <button class="btn btn-secondary" id="emptyAddBtn" type="button">+ Add Item Manually</button>
            ${isCleanAccount ? '<button class="btn btn-secondary" id="emptyDemoBtn" type="button">✨ Load Sample Cart Data</button>' : ''}
          </div>
        </div>
      `;
      $('emptySyncBtn')?.addEventListener('click', () => openModal('modalBookmarklet'));
      $('emptyAddBtn')?.addEventListener('click', () => openModal('modalAddItem'));
      $('emptyDemoBtn')?.addEventListener('click', loadDemoData);
      return;
    }

    header.classList.remove('hidden');
    container.innerHTML = state.items.map((item) => {
      const rangeSpan = item.highestPrice - item.lowestPrice;
      const pctPos = rangeSpan > 0 ? Math.max(4, Math.min(100, ((item.currentPrice - item.lowestPrice) / rangeSpan) * 100)) : 50;

      let changeTag = '';
      if (item.delta < 0) {
        changeTag = `<span class="tag tag-drop">▼ ${Math.abs(item.percentChange)}%</span>`;
      } else if (item.delta > 0) {
        changeTag = `<span class="tag tag-up">▲ +${item.percentChange}%</span>`;
      }
      const targetTag = item.targetHit ? `<span class="tag tag-target">🎯 Target Hit</span>` : '';

      const rawInit = (item.name || '').trim().charAt(0).toUpperCase();
      const safeInit = /^[A-Z0-9]$/.test(rawInit) ? rawInit : '•';
      const safeImg = /^https?:\/\//i.test(item.imageUrl || '') ? item.imageUrl : '';
      const thumbHtml = safeImg
        ? `<img class="thumb" src="${escapeHtml(safeImg)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=thumb>${safeInit}</div>'">`
        : `<div class="thumb">${safeInit}</div>`;

      const isArchivedTab = state.status === 'archived';
      const isChecked = isArchivedTab && state.selectedArchivedIds.has(item.id);
      const chkHtml = isArchivedTab
        ? `<input class="item-chk" type="checkbox" data-archive-chk="${item.id}" ${isChecked ? 'checked' : ''}>`
        : '';

      return `
        <div class="item-row" data-item-id="${item.id}">
          <div class="thumb-wrap">${chkHtml}${thumbHtml}</div>
          <div>
            <div class="item-title" data-action="history">${escapeHtml(item.name)}</div>
            <div class="item-meta">
              <span class="tag tag-region">${escapeHtml(item.region)}</span>
              ${item.quantity > 1 ? `<span class="tag">Qty ${item.quantity}</span>` : ''}
              ${item.variation ? `<span>${escapeHtml(item.variation)}</span>` : ''}
              ${item.shopName ? `<span>• ${escapeHtml(item.shopName)}</span>` : ''}
              ${targetTag}
            </div>
          </div>
          <div>
            <div>
              <span class="price-main">${fmtPrice(item.currentPrice, item.region)}</span>
              ${item.voucherDiscount > 0
                ? `<span class="price-prev" title="Listed price before voucher">${fmtPrice(item.listedPrice, item.region)}</span>`
                : (item.previousPrice && item.previousPrice !== item.currentPrice ? `<span class="price-prev">${fmtPrice(item.previousPrice, item.region)}</span>` : '')
              }
            </div>
            <div style="margin-top: 4px; display: flex; flex-wrap: wrap; gap: 5px; align-items: center;">
              ${item.voucherDiscount > 0
                ? `<span class="tag tag-drop" title="${escapeHtml(item.voucherLabel || 'After voucher')}">🎟 -${fmtPrice(item.voucherDiscount, item.region)}</span>`
                : (item.voucherLabel ? `<span class="tag tag-drop" title="${escapeHtml(item.voucherLabel)}">🎟 After Voucher</span>` : '')
              }
              ${changeTag || (item.voucherDiscount > 0 || item.voucherLabel ? '' : '<span style="font-size:11px;color:var(--text-muted);">No change</span>')}
            </div>
          </div>
          <div>
            <div class="range-bar"><div class="range-fill" style="width:${pctPos}%"></div></div>
            <div class="range-labels">
              <span>Low ${fmtPrice(item.lowestPrice, item.region)}</span>
              <span>High ${fmtPrice(item.highestPrice, item.region)}</span>
            </div>
          </div>
          <div class="target-box">
            <input class="input target-input" type="number" step="0.01" min="0"
              value="${item.targetPrice !== null ? item.targetPrice : ''}"
              placeholder="Set target" data-target-input="${item.id}">
            <button class="btn btn-secondary btn-sm" data-action="save-target" title="Save target price" type="button">✓</button>
          </div>
          <div class="row-actions">
            <button class="btn btn-secondary btn-sm" data-action="history" title="Price History Chart" type="button">📈</button>
            <button class="btn btn-ghost btn-sm" data-action="toggle-archive" title="${item.inCart ? 'Archive item' : 'Move back to cart'}" type="button">${item.inCart ? '📥' : '↩'}</button>
            <button class="btn btn-ghost btn-sm" data-action="delete" title="Delete item" type="button">🗑</button>
          </div>
        </div>
      `;
    }).join('');
  }

  // =========================================================
  // Interactive SVG Price History Chart
  // =========================================================
  function renderSvgChart(item, history) {
    const wrap = $('historyChartWrap');
    if (!history || history.length === 0) {
      wrap.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-muted);">No history points yet.</div>';
      return;
    }

    const width = 580;
    const height = 220;
    const pad = { top: 20, right: 20, bottom: 34, left: 68 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const prices = history.map((h) => h.price);
    if (item.targetPrice !== null) prices.push(item.targetPrice);
    const rawMin = Math.min(...prices);
    const rawMax = Math.max(...prices);
    const span = rawMax - rawMin || rawMax * 0.1 || 10;
    const minY = Math.max(0, rawMin - span * 0.15);
    const maxY = rawMax + span * 0.15;

    const xFor = (i) => history.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (history.length - 1)) * plotW;
    const yFor = (p) => pad.top + plotH - ((p - minY) / (maxY - minY)) * plotH;

    const pts = history.map((h, i) => ({ x: xFor(i), y: yFor(h.price), ...h }));
    const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const areaPath = pts.length > 1
      ? `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${(pad.top + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(pad.top + plotH).toFixed(1)} Z`
      : '';

    const yTicks = [minY, (minY + maxY) / 2, maxY];
    const gridLines = yTicks.map((val) => {
      const y = yFor(val);
      return `
        <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" stroke="#334155" stroke-dasharray="3 3" />
        <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#94a3b8">${escapeHtml(fmtPrice(val, item.region))}</text>
      `;
    }).join('');

    let targetLine = '';
    if (item.targetPrice !== null) {
      const ty = yFor(item.targetPrice);
      targetLine = `
        <line x1="${pad.left}" y1="${ty.toFixed(1)}" x2="${width - pad.right}" y2="${ty.toFixed(1)}" stroke="#059669" stroke-width="1.5" stroke-dasharray="5 4" />
        <text x="${width - pad.right}" y="${(ty - 5).toFixed(1)}" text-anchor="end" font-size="11" font-weight="600" fill="#059669">Target: ${escapeHtml(fmtPrice(item.targetPrice, item.region))}</text>
      `;
    }

    const xLabels = pts.map((p, i) => {
      if (pts.length > 6 && i !== 0 && i !== pts.length - 1 && i !== Math.floor(pts.length / 2)) return '';
      return `<text x="${p.x.toFixed(1)}" y="${height - 10}" text-anchor="middle" font-size="11" fill="#64748b">${escapeHtml(formatShortDate(p.recordedAt))}</text>`;
    }).join('');

    const dots = pts.map((p) => `
      <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="#ee4d2d" stroke="#ffffff" stroke-width="2">
        <title>${escapeHtml(fmtPrice(p.price, item.region))} on ${escapeHtml(formatDate(p.recordedAt))}</title>
      </circle>
    `).join('');

    wrap.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" width="100%" style="display:block;overflow:visible;">
        <defs>
          <linearGradient id="cpGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#ee4d2d" stop-opacity="0.22" />
            <stop offset="100%" stop-color="#ee4d2d" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${gridLines}
        ${targetLine}
        ${areaPath ? `<path d="${areaPath}" fill="url(#cpGrad)" />` : ''}
        ${pts.length > 1 ? `<path d="${linePath}" fill="none" stroke="#ee4d2d" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />` : ''}
        ${dots}
        ${xLabels}
      </svg>
    `;
  }

  async function openHistoryModal(itemId) {
    state.activeHistoryItemId = itemId;
    try {
      const { item, history } = await api(`/api/items/${itemId}/history`);
      $('historyTitle').textContent = item.name;
      $('historyMeta').textContent = [item.variation, item.shopName, `Region: ${item.region}`, `${history.length} price snapshot${history.length === 1 ? '' : 's'}`]
        .filter(Boolean).join(' • ');

      $('historyStats').innerHTML = `
        <div class="stat-mini"><div class="stat-mini-label">Current</div><div class="stat-mini-val">${fmtPrice(item.currentPrice, item.region)}</div></div>
        <div class="stat-mini"><div class="stat-mini-label">Lowest</div><div class="stat-mini-val" style="color:var(--green);">${fmtPrice(item.lowestPrice, item.region)}</div></div>
        <div class="stat-mini"><div class="stat-mini-label">Highest</div><div class="stat-mini-val">${fmtPrice(item.highestPrice, item.region)}</div></div>
        <div class="stat-mini"><div class="stat-mini-label">Target</div><div class="stat-mini-val">${item.targetPrice !== null ? fmtPrice(item.targetPrice, item.region) : 'Not set'}</div></div>
      `;

      renderSvgChart(item, history);
      $('quickNewPrice').value = item.currentPrice;

      const shopeeBtn = $('historyOpenShopee');
      if (item.productUrl && /^https?:\/\//i.test(item.productUrl)) {
        shopeeBtn.href = item.productUrl;
        shopeeBtn.classList.remove('hidden');
      } else {
        shopeeBtn.classList.add('hidden');
      }

      openModal('modalHistory');
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderAlertsModal() {
    const container = $('alertsListContainer');
    if (!state.alerts.length) {
      container.innerHTML = '<div style="text-align:center;padding:32px;color:var(--text-muted);">No price alerts yet. When a synced item drops in price or hits your target, it will appear here.</div>';
      return;
    }
    container.innerHTML = state.alerts.map((a) => {
      const isUp = a.type === 'price_increase';
      const label = a.type === 'target_hit' ? '🎯 Target Price Hit' : isUp ? '📈 Price Increased' : '📉 Price Dropped';
      return `
        <div class="alert-item ${a.isRead ? '' : 'unread'} ${isUp ? 'up' : ''}">
          <div>
            <div style="font-size:12px;font-weight:700;color:${isUp ? 'var(--red)' : 'var(--green)'};margin-bottom:2px;">${label}</div>
            <div style="font-weight:600;font-size:14px;">${escapeHtml(a.itemName)}</div>
            <div style="font-size:13px;color:var(--text-secondary);margin-top:2px;">
              ${fmtPrice(a.oldPrice, a.region)} → <strong>${fmtPrice(a.newPrice, a.region)}</strong>
              (${a.percentChange > 0 ? '+' : ''}${a.percentChange}%)
            </div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:4px;">${formatDate(a.createdAt)}</div>
          </div>
          <button class="btn btn-secondary btn-sm" data-open-alert-item="${a.itemId}" type="button">Chart</button>
        </div>
      `;
    }).join('');
  }

  async function loadDemoData() {
    try {
      const res = await api('/api/demo', { method: 'POST' });
      showToast(`Loaded ${res.createdCount} sample cart items!`);
      await Promise.all([loadItems(), loadAlerts()]);
    } catch (err) {
      showToast(err.message);
    }
  }

  // =========================================================
  // Spending Page: Load, KPIs, Monthly Bar Chart, Top Shops, Orders
  // =========================================================
  async function loadSpending() {
    const sp = state.spending;
    const params = new URLSearchParams({
      region: sp.region,
      year: sp.year,
      status: sp.status,
      search: sp.search
    });
    const data = await api(`/api/spending?${params.toString()}`);
    sp.orders = data.orders;
    sp.summary = data.summary;
    renderSpendingKPIs();
    renderSpendingCharts();
    renderOrders();
  }

  function formatBucketTotals(buckets, fallbackRegion) {
    if (!buckets || buckets.length === 0) return fmtPrice(0, fallbackRegion || 'MY');
    return buckets.map((b) => fmtPrice(b.total, b.region)).join(' · ');
  }

  function renderSpendingKPIs() {
    const s = state.spending.summary;
    if (!s) return;
    const fallbackReg = s.primaryRegion || state.user?.defaultRegion || 'MY';

    $('kpiSpendAllTime').textContent = formatBucketTotals(s.totalsAllTime, fallbackReg);
    $('kpiSpendOrdersCount').textContent = `${s.totalOrders} paid order${s.totalOrders === 1 ? '' : 's'}`;

    $('kpiSpendYear').textContent = formatBucketTotals(s.totalsThisYear, fallbackReg);
    const yrCnt = s.totalsThisYear.reduce((acc, b) => acc + b.count, 0);
    $('kpiSpendYearCount').textContent = `${yrCnt} order${yrCnt === 1 ? '' : 's'} this year`;

    $('kpiSpendMonth').textContent = formatBucketTotals(s.totalsThisMonth, fallbackReg);
    const moCnt = s.totalsThisMonth.reduce((acc, b) => acc + b.count, 0);
    $('kpiSpendMonthCount').textContent = `${moCnt} order${moCnt === 1 ? '' : 's'} this month`;

    const primaryBucket = s.totalsAllTime.find((b) => b.region === fallbackReg) || s.totalsAllTime[0];
    const avg = primaryBucket && primaryBucket.count > 0 ? primaryBucket.total / primaryBucket.count : 0;
    $('kpiSpendAvg').textContent = fmtPrice(avg, primaryBucket ? primaryBucket.region : fallbackReg);

    // Sync year dropdown options (available years for logged-in account first; All Years at bottom)
    const yearSel = $('spendYearFilter');
    const currentYear = String(new Date().getFullYear());
    const years = s.availableYears.length > 0 ? s.availableYears : [currentYear];
    const prevVal = state.spending.year;
    yearSel.innerHTML =
      years.map((y) => `<option value="${escapeHtml(y)}">${escapeHtml(y)}</option>`).join('') +
      '<option value="ALL">All Years</option>';

    if (prevVal === 'ALL') {
      yearSel.value = 'ALL';
    } else if (years.includes(prevVal)) {
      yearSel.value = prevVal;
    } else {
      state.spending.year = years[0];
      yearSel.value = years[0];
    }
  }

  function renderSpendingCharts() {
    const s = state.spending.summary;
    const analytics = $('spendingAnalytics');
    if (!s || (s.monthlySeries.length === 0 && s.topShops.length === 0)) {
      analytics.classList.add('hidden');
      return;
    }
    analytics.classList.remove('hidden');
    $('spendChartRegionBadge').textContent = s.primaryRegion;

    // Monthly Bar Chart SVG
    const barWrap = $('spendingBarChart');
    const series = s.monthlySeries;
    if (series.length === 0) {
      barWrap.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-muted);font-size:13px;">No monthly data for this filter.</div>';
    } else {
      const width = 520;
      const height = 200;
      const pad = { top: 20, right: 12, bottom: 32, left: 60 };
      const plotW = width - pad.left - pad.right;
      const plotH = height - pad.top - pad.bottom;
      const maxVal = Math.max(...series.map((d) => d.total), 1) * 1.15;
      const slotW = plotW / series.length;
      const barW = Math.min(36, Math.max(12, slotW * 0.62));

      const yTicks = [0, maxVal / 2, maxVal];
      const grid = yTicks.map((v) => {
        const y = pad.top + plotH - (v / maxVal) * plotH;
        return `
          <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" stroke="#334155" stroke-dasharray="3 3" />
          <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#94a3b8">${escapeHtml(fmtPrice(Math.round(v), s.primaryRegion))}</text>
        `;
      }).join('');

      const bars = series.map((d, i) => {
        const barH = Math.max(3, (d.total / maxVal) * plotH);
        const x = pad.left + i * slotW + (slotW - barW) / 2;
        const y = pad.top + plotH - barH;
        const label = d.month.slice(2); // YY-MM
        return `
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="5" fill="#ee4d2d">
            <title>${escapeHtml(d.month)}: ${escapeHtml(fmtPrice(d.total, s.primaryRegion))}</title>
          </rect>
          <text x="${(x + barW / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle" font-size="10" fill="#64748b">${escapeHtml(label)}</text>
        `;
      }).join('');

      barWrap.innerHTML = `<svg viewBox="0 0 ${width} ${height}" width="100%" style="display:block;">${grid}${bars}</svg>`;
    }

    // Top Shops List
    const shopsWrap = $('topShopsList');
    if (s.topShops.length === 0) {
      shopsWrap.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-muted);font-size:13px;">No shop data yet.</div>';
    } else {
      const topMax = s.topShops[0].total || 1;
      shopsWrap.innerHTML = s.topShops.map((sh) => {
        const pct = Math.max(6, Math.round((sh.total / topMax) * 100));
        return `
          <div class="shop-bar-item">
            <div class="shop-bar-head">
              <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:62%;">${escapeHtml(sh.shopName)}</span>
              <span style="font-weight:700;">${fmtPrice(sh.total, sh.region)} <span style="font-weight:400;color:var(--text-muted);font-size:12px;">(${sh.orders})</span></span>
            </div>
            <div class="shop-bar-track"><div class="shop-bar-fill" style="width:${pct}%"></div></div>
          </div>
        `;
      }).join('');
    }
  }

  function renderOrders() {
    const container = $('ordersContainer');
    const header = $('ordersHeader');
    const orders = state.spending.orders;

    if (orders.length === 0) {
      header.classList.add('hidden');
      const isClean = state.spending.summary && state.spending.summary.totalOrders === 0;
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🧾</div>
          <h3>${isClean ? 'No Shopee spending synced yet' : 'No matching orders'}</h3>
          <p>${
            isClean
              ? 'Click the updated 1-click Shopee bookmarklet while on your Shopee Cart or My Purchases page to pull your completed order history automatically — or load sample data to preview the charts.'
              : 'Try changing the year, region, status tab, or search term.'
          }</p>
          <div class="empty-actions">
            <button class="btn btn-primary" id="emptySpendSyncBtn" type="button">⚡ Get Updated Bookmarklet</button>
            <button class="btn btn-secondary" id="emptySpendAddBtn" type="button">+ Add Purchase Manually</button>
            ${isClean ? '<button class="btn btn-secondary" id="emptySpendDemoBtn" type="button">✨ Load Sample Spending</button>' : ''}
          </div>
        </div>
      `;
      $('emptySpendSyncBtn')?.addEventListener('click', () => { refreshBookmarkletUI(); openModal('modalBookmarklet'); });
      $('emptySpendAddBtn')?.addEventListener('click', () => openAddOrderModal());
      $('emptySpendDemoBtn')?.addEventListener('click', loadSpendingDemoData);
      return;
    }

    header.classList.remove('hidden');
    container.innerHTML = orders.map((o) => {
      const statusBadge =
        o.status === 'completed' ? '<span class="tag tag-drop">Completed</span>' :
        o.status === 'in_progress' ? '<span class="tag tag-target">In Progress</span>' :
        o.status === 'refunded' ? '<span class="tag tag-up">Refunded</span>' :
        o.status === 'cancelled' ? '<span class="tag tag-up">Cancelled</span>' :
        `<span class="tag tag-up">${escapeHtml(o.status)}</span>`;

      return `
        <div class="order-row" data-order-id="${o.id}">
          <div style="font-size:13px;color:var(--text-secondary);font-weight:600;">${escapeHtml(o.orderDate)}</div>
          <div>
            <div style="font-weight:600;font-size:14px;">${escapeHtml(o.title)}</div>
            <div class="item-meta">
              <span class="tag tag-region">${escapeHtml(o.region)}</span>
              <span>${o.itemsCount} item${o.itemsCount === 1 ? '' : 's'}</span>
              ${o.source === 'manual' ? '<span class="tag">Manual</span>' : ''}
            </div>
          </div>
          <div style="font-size:13px;color:var(--text-secondary);">${escapeHtml(o.shopName || '—')}</div>
          <div>${statusBadge}</div>
          <div style="font-weight:800;font-size:15px;">${fmtPrice(o.totalAmount, o.region)}</div>
          <div style="text-align:right;">
            <button class="btn btn-ghost btn-sm" data-delete-order="${o.id}" title="Delete order" type="button">🗑</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function openAddOrderModal() {
    $('addOrderForm').reset();
    $('ordRegion').value = state.user?.defaultRegion || 'MY';
    $('ordDate').value = new Date().toISOString().slice(0, 10);
    $('addOrderError').classList.add('hidden');
    openModal('modalAddOrder');
  }

  async function loadSpendingDemoData() {
    try {
      const res = await api('/api/spending/demo', { method: 'POST' });
      showToast(`Loaded ${res.ordersSynced} sample Shopee orders!`);
      await loadSpending();
    } catch (err) {
      showToast(err.message);
    }
  }

  // =========================================================
  // Admin Page: Users, Registration Control, System Stats
  // =========================================================
  let adminData = null;

  function formatBytes(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  async function loadAdminOverview() {
    try {
      adminData = await api('/api/admin/overview');
      renderAdminOverview();
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderAdminOverview() {
    if (!adminData) return;
    const { stats, settings, users } = adminData;
    $('kpiAdminUsers').textContent = String(stats.totalUsers);
    $('kpiAdminActiveUsers').textContent = `${stats.activeUsers} active`;
    $('kpiAdminItems').textContent = String(stats.totalItems);
    $('kpiAdminOrders').textContent = String(stats.totalOrders);
    $('kpiAdminSyncs').textContent = `${stats.totalSyncs} total syncs`;
    $('kpiAdminDbSize').textContent = formatBytes(stats.dbSizeBytes);

    const regBtn = $('btnToggleRegistration');
    if (settings.allowRegistration) {
      regBtn.textContent = 'Registration: Open (Click to Close)';
      regBtn.className = 'btn btn-secondary btn-sm';
      $('adminRegStatusText').textContent = 'Public sign-up is currently OPEN. Anyone with the URL can create an account.';
    } else {
      regBtn.textContent = 'Registration: Closed (Click to Open)';
      regBtn.className = 'btn btn-danger btn-sm';
      $('adminRegStatusText').textContent = 'Public sign-up is CLOSED. Only admins can create new accounts.';
    }

    $('adminUsersContainer').innerHTML = users.map((u) => {
      const isSelf = state.user && u.id === state.user.id;
      return `
        <div class="admin-row" data-admin-user-id="${u.id}">
          <div>
            <div style="font-weight:700;font-size:14px;">
              ${escapeHtml(u.username)} ${isSelf ? '<span class="tag tag-region">You</span>' : ''}
            </div>
            <div class="item-meta">
              <span>${escapeHtml(u.displayName)}</span>
              ${u.email ? `<span>• ${escapeHtml(u.email)}</span>` : ''}
              <span>• ${escapeHtml(u.defaultRegion)}</span>
            </div>
          </div>
          <div>
            ${u.isAdmin ? '<span class="tag tag-target">Admin</span>' : '<span class="tag">User</span>'}
          </div>
          <div>
            ${u.isActive ? '<span class="tag tag-drop">Active</span>' : '<span class="tag tag-up">Disabled</span>'}
          </div>
          <div style="font-size:13px;color:var(--text-secondary);">
            ${u.activeItems} cart • ${u.ordersCount} orders
          </div>
          <div style="font-size:12px;color:var(--text-muted);">
            ${u.lastSyncAt ? formatDate(u.lastSyncAt) : 'Never'}
          </div>
          <div class="row-actions">
            <button class="btn btn-secondary btn-sm" data-adm-action="reset-pw" title="Reset Password" type="button">🔑</button>
            ${!isSelf ? `<button class="btn btn-secondary btn-sm" data-adm-action="toggle-admin" title="${u.isAdmin ? 'Remove Admin' : 'Make Admin'}" type="button">${u.isAdmin ? '⬇' : '🛡'}</button>` : ''}
            ${!isSelf ? `<button class="btn btn-secondary btn-sm" data-adm-action="toggle-active" title="${u.isActive ? 'Disable Account' : 'Enable Account'}" type="button">${u.isActive ? '⏸' : '▶'}</button>` : ''}
            ${!isSelf ? `<button class="btn btn-danger btn-sm" data-adm-action="delete" title="Delete User" type="button">🗑</button>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  // =========================================================
  // Modals Helper
  // =========================================================
  function openModal(id) {
    $(id).classList.remove('hidden');
  }
  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  // =========================================================
  // Event Listeners: Auth
  // =========================================================
  function setAuthError(msg) {
    const box = $('authError');
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
    } else {
      box.textContent = msg;
      box.classList.remove('hidden');
    }
  }

  $('tabLogin').addEventListener('click', () => {
    $('tabLogin').classList.add('active');
    $('tabRegister').classList.remove('active');
    $('loginForm').classList.remove('hidden');
    $('registerForm').classList.add('hidden');
    setAuthError('');
  });

  $('tabRegister').addEventListener('click', () => {
    $('tabRegister').classList.add('active');
    $('tabLogin').classList.remove('active');
    $('registerForm').classList.remove('hidden');
    $('loginForm').classList.add('hidden');
    setAuthError('');
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier: $('loginIdentifier').value.trim(),
          password: $('loginPassword').value
        })
      });
      state.user = data.user;
      showAppView();
      await Promise.all([loadItems(), loadAlerts()]);
    } catch (err) {
      setAuthError(err.message);
    }
  });

  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: $('regEmail').value.trim(),
          displayName: $('regDisplay').value.trim(),
          defaultRegion: $('regRegion').value,
          password: $('regPassword').value
        })
      });
      state.user = data.user;
      showAppView();
      await Promise.all([loadItems(), loadAlerts()]);
      showToast('Account created! Welcome to KageCart.');
    } catch (err) {
      setAuthError(err.message);
    }
  });

  $('btnLogout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    state.user = null;
    showAuthView();
  });

  // =========================================================
  // Event Listeners: Topbar, Filters, Modals
  // =========================================================
  $('btnOpenBookmarklet').addEventListener('click', () => {
    refreshBookmarkletUI();
    openModal('modalBookmarklet');
  });

  $('bookmarkletServerUrl').addEventListener('input', refreshBookmarkletUI);

  $('btnCopyServerUrl')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('bookmarkletServerUrl').value.trim());
      showToast('Server URL copied!');
    } catch { showToast('Copy failed'); }
  });

  $('btnCopyToken')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.user?.syncToken || '');
      showToast('Sync token copied!');
    } catch { showToast('Copy failed'); }
  });

  $('btnCopyBookmarklet').addEventListener('click', async () => {
    const code = $('bookmarkletLink').getAttribute('href');
    try {
      await navigator.clipboard.writeText(code);
      showToast('Bookmarklet URL copied! Paste it as a browser bookmark URL.');
    } catch {
      showToast('Could not copy automatically — drag the orange button instead.');
    }
  });

  $('btnRegenToken').addEventListener('click', async () => {
    if (!confirm('Regenerate your sync token? Existing bookmarklets will stop working until updated.')) return;
    try {
      const data = await api('/api/auth/regenerate-token', { method: 'POST' });
      state.user.syncToken = data.syncToken;
      refreshBookmarkletUI();
      showToast('Sync token regenerated. Update your bookmarklet!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnImportJson').addEventListener('click', async () => {
    try {
      const parsed = JSON.parse($('manualJsonInput').value);
      const res = await api('/api/sync', {
        method: 'POST',
        body: JSON.stringify({ ...parsed, source: 'manual-json' })
      });
      $('manualJsonInput').value = '';
      closeModal('modalBookmarklet');
      showToast(`Synced ${res.syncedCount} item(s) (${res.dropsFound} price drop${res.dropsFound === 1 ? '' : 's'})`);
      await Promise.all([loadItems(), loadAlerts()]);
    } catch (err) {
      showToast(err.message || 'Invalid JSON format');
    }
  });

  $('btnAddItem').addEventListener('click', () => {
    $('addItemForm').reset();
    $('addRegion').value = state.user?.defaultRegion || 'MY';
    $('addItemError').classList.add('hidden');
    openModal('modalAddItem');
  });

  $('addItemForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('addItemError');
    errBox.classList.add('hidden');
    try {
      await api('/api/items', {
        method: 'POST',
        body: JSON.stringify({
          name: $('addName').value,
          currentPrice: $('addPrice').value,
          targetPrice: $('addTarget').value || null,
          region: $('addRegion').value,
          quantity: $('addQty').value,
          variation: $('addVariation').value,
          shopName: $('addShop').value,
          productUrl: $('addUrl').value
        })
      });
      closeModal('modalAddItem');
      showToast('Item added to tracker!');
      await loadItems();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  $('quickPriceUpdateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.activeHistoryItemId) return;
    try {
      await api(`/api/items/${state.activeHistoryItemId}`, {
        method: 'PATCH',
        body: JSON.stringify({ currentPrice: $('quickNewPrice').value })
      });
      showToast('Price updated!');
      await Promise.all([loadItems(), loadAlerts(), openHistoryModal(state.activeHistoryItemId)]);
    } catch (err) {
      showToast(err.message);
    }
  });

  // Alerts modal & banner
  $('btnAlerts').addEventListener('click', async () => {
    await loadAlerts();
    renderAlertsModal();
    openModal('modalAlerts');
  });
  $('btnViewAlertsBanner').addEventListener('click', async () => {
    await loadAlerts();
    renderAlertsModal();
    openModal('modalAlerts');
  });

  async function markAllAlertsRead() {
    await api('/api/alerts/read', { method: 'POST', body: JSON.stringify({}) });
    await loadAlerts();
    renderAlertsModal();
    showToast('All alerts marked as read');
  }
  $('btnDismissAlerts').addEventListener('click', markAllAlertsRead);
  $('btnMarkAllAlertsModal').addEventListener('click', markAllAlertsRead);

  $('alertsListContainer').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-alert-item]');
    if (!btn) return;
    closeModal('modalAlerts');
    openHistoryModal(Number(btn.getAttribute('data-open-alert-item')));
  });

  // Filters & search
  $('statusPills').addEventListener('click', (e) => {
    const pill = e.target.closest('.pill');
    if (!pill) return;
    document.querySelectorAll('#statusPills .pill').forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    state.status = pill.getAttribute('data-status');
    state.selectedArchivedIds.clear();
    loadItems();
  });

  $('chkSelectAllArchived')?.addEventListener('change', (e) => {
    if (e.target.checked) {
      state.items.forEach((i) => state.selectedArchivedIds.add(i.id));
    } else {
      state.selectedArchivedIds.clear();
    }
    document.querySelectorAll('[data-archive-chk]').forEach((cb) => {
      cb.checked = e.target.checked;
    });
    updateArchivedBulkBar();
  });

  $('btnDeleteSelectedArchived')?.addEventListener('click', async () => {
    const ids = [...state.selectedArchivedIds];
    if (ids.length === 0) return;
    if (!confirm(`Permanently delete ${ids.length} archived item${ids.length === 1 ? '' : 's'} and their price history?`)) return;
    try {
      const res = await api('/api/items/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids })
      });
      state.selectedArchivedIds.clear();
      showToast(`Deleted ${res.deletedCount} archived item${res.deletedCount === 1 ? '' : 's'}`);
      await Promise.all([loadItems(), loadAlerts()]);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('itemsContainer').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-archive-chk]');
    if (!cb) return;
    const id = Number(cb.getAttribute('data-archive-chk'));
    if (cb.checked) state.selectedArchivedIds.add(id);
    else state.selectedArchivedIds.delete(id);
    updateArchivedBulkBar();
  });

  $('regionFilter').addEventListener('change', (e) => {
    state.region = e.target.value;
    loadItems();
  });

  $('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    loadItems();
  });

  let searchTimer = null;
  $('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = e.target.value;
      loadItems();
    }, 200);
  });

  // Item row delegated actions
  $('itemsContainer').addEventListener('click', async (e) => {
    const row = e.target.closest('.item-row[data-item-id]');
    if (!row) return;
    const id = Number(row.getAttribute('data-item-id'));
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;

    const action = actionEl.getAttribute('data-action');
    if (action === 'history') {
      openHistoryModal(id);
    } else if (action === 'save-target') {
      const input = row.querySelector(`[data-target-input="${id}"]`);
      try {
        await api(`/api/items/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ targetPrice: input.value === '' ? null : input.value })
        });
        showToast('Target price saved');
        await loadItems();
      } catch (err) {
        showToast(err.message);
      }
    } else if (action === 'toggle-archive') {
      const item = state.items.find((x) => x.id === id);
      if (!item) return;
      await api(`/api/items/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ inCart: !item.inCart })
      });
      showToast(item.inCart ? 'Moved to Archived' : 'Restored to Active Cart');
      await loadItems();
    } else if (action === 'delete') {
      if (!confirm('Delete this item and its price history?')) return;
      await api(`/api/items/${id}`, { method: 'DELETE' });
      showToast('Item deleted');
      await Promise.all([loadItems(), loadAlerts()]);
    }
  });

  $('itemsContainer').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-target-input]')) {
      const id = e.target.getAttribute('data-target-input');
      const btn = e.target.closest('.item-row')?.querySelector('[data-action="save-target"]');
      if (btn) btn.click();
    }
  });

  // =========================================================
  // Event Listeners: Navigation & Spending Page
  // =========================================================
  $('mainNavTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.nav-tab[data-page]');
    if (!tab) return;
    switchPage(tab.getAttribute('data-page'));
  });

  $('btnAddOrder').addEventListener('click', openAddOrderModal);

  $('addOrderForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('addOrderError');
    errBox.classList.add('hidden');
    try {
      await api('/api/spending/orders', {
        method: 'POST',
        body: JSON.stringify({
          title: $('ordTitle').value,
          totalAmount: $('ordAmount').value,
          orderDate: $('ordDate').value,
          region: $('ordRegion').value,
          status: $('ordStatus').value,
          shopName: $('ordShop').value,
          itemsCount: $('ordItemsCount').value
        })
      });
      closeModal('modalAddOrder');
      showToast('Purchase recorded!');
      await loadSpending();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  $('spendStatusPills').addEventListener('click', (e) => {
    const pill = e.target.closest('.pill[data-spend-status]');
    if (!pill) return;
    document.querySelectorAll('#spendStatusPills .pill').forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    state.spending.status = pill.getAttribute('data-spend-status');
    loadSpending();
  });

  $('spendYearFilter').addEventListener('change', (e) => {
    state.spending.year = e.target.value;
    loadSpending();
  });

  $('spendRegionFilter').addEventListener('change', (e) => {
    state.spending.region = e.target.value;
    loadSpending();
  });

  $('btnExportSpending').addEventListener('click', () => {
    const sp = state.spending;
    const params = new URLSearchParams({
      region: sp.region,
      year: sp.year,
      status: sp.status,
      search: sp.search
    });
    window.location.href = `/api/spending/export?${params.toString()}`;
  });

  let spendSearchTimer = null;
  $('spendSearchInput').addEventListener('input', (e) => {
    clearTimeout(spendSearchTimer);
    spendSearchTimer = setTimeout(() => {
      state.spending.search = e.target.value;
      loadSpending();
    }, 200);
  });

  $('ordersContainer').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-delete-order]');
    if (!btn) return;
    if (!confirm('Delete this order from your spending history?')) return;
    await api(`/api/spending/orders/${Number(btn.getAttribute('data-delete-order'))}`, { method: 'DELETE' });
    showToast('Order deleted');
    await loadSpending();
  });

  // =========================================================
  // Event Listeners: Admin Page
  // =========================================================
  $('btnToggleRegistration').addEventListener('click', async () => {
    if (!adminData) return;
    try {
      const next = !adminData.settings.allowRegistration;
      await api('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ allowRegistration: next })
      });
      showToast(next ? 'Public registration opened' : 'Public registration closed');
      await loadAdminOverview();
      applyAuthConfig();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnAdminCreateUser').addEventListener('click', () => {
    $('adminCreateUserForm').reset();
    $('adminCreateUserError').classList.add('hidden');
    openModal('modalAdminCreateUser');
  });

  $('adminCreateUserForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('adminCreateUserError');
    errBox.classList.add('hidden');
    try {
      await api('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          email: $('admEmail').value.trim(),
          displayName: $('admDisplay').value.trim(),
          password: $('admPassword').value,
          defaultRegion: $('admRegion').value,
          isAdmin: $('admIsAdmin').checked
        })
      });
      closeModal('modalAdminCreateUser');
      showToast('User account created!');
      await loadAdminOverview();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  $('adminUsersContainer').addEventListener('click', async (e) => {
    const row = e.target.closest('.admin-row[data-admin-user-id]');
    const btn = e.target.closest('[data-adm-action]');
    if (!row || !btn || !adminData) return;
    const userId = Number(row.getAttribute('data-admin-user-id'));
    const user = adminData.users.find((u) => u.id === userId);
    if (!user) return;
    const action = btn.getAttribute('data-adm-action');

    try {
      if (action === 'reset-pw') {
        const pw = prompt(`Enter a new password (min 6 characters) for "${user.username}":`);
        if (!pw) return;
        await api(`/api/admin/users/${userId}`, {
          method: 'PATCH',
          body: JSON.stringify({ newPassword: pw })
        });
        showToast(`Password reset for ${user.username}`);
      } else if (action === 'toggle-admin') {
        await api(`/api/admin/users/${userId}`, {
          method: 'PATCH',
          body: JSON.stringify({ isAdmin: !user.isAdmin })
        });
        showToast(user.isAdmin ? `Removed admin from ${user.username}` : `Promoted ${user.username} to Admin`);
        await loadAdminOverview();
      } else if (action === 'toggle-active') {
        await api(`/api/admin/users/${userId}`, {
          method: 'PATCH',
          body: JSON.stringify({ isActive: !user.isActive })
        });
        showToast(user.isActive ? `Disabled ${user.username}` : `Enabled ${user.username}`);
        await loadAdminOverview();
      } else if (action === 'delete') {
        if (!confirm(`Permanently delete user "${user.username}" and all their cart/spending data?`)) return;
        await api(`/api/admin/users/${userId}`, { method: 'DELETE' });
        showToast(`Deleted user ${user.username}`);
        await loadAdminOverview();
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  // =========================================================
  // Guide & FAQ Page Interactions
  // =========================================================
  $('guideBrowserTabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('.browser-tab[data-browser]');
    if (!tab) return;
    const target = tab.getAttribute('data-browser');
    document.querySelectorAll('#guideBrowserTabs .browser-tab').forEach((b) => {
      b.classList.toggle('active', b === tab);
    });
    ['edge', 'chrome', 'firefox', 'safari', 'mobile'].forEach((name) => {
      const el = $('guideBrowser' + name.charAt(0).toUpperCase() + name.slice(1));
      if (el) el.classList.toggle('hidden', name !== target);
    });
  });

  $('btnGuideCopyToken')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.user?.syncToken || '');
      showToast('Personal Sync Token copied!');
    } catch { showToast('Copy failed — open ⚡ Sync Shopee to view your token'); }
  });

  // =========================================================
  // Dashboard Auto-Refresh (Off / 15m / 30m / 60m)
  // =========================================================
  let autoRefreshTimer = null;

  function applyAutoRefresh(minutes) {
    if (autoRefreshTimer) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
    const mins = Number(minutes) || 0;
    try { localStorage.setItem('kagecart_auto_refresh_min', String(mins)); } catch (_) {}
    if (mins > 0) {
      autoRefreshTimer = setInterval(async () => {
        if (!state.user) return;
        try {
          if (state.page === 'spending') {
            await Promise.all([loadSpending(), loadAlerts()]);
          } else if (state.page === 'admin' && state.user.isAdmin) {
            await Promise.all([loadAdminOverview(), loadAlerts()]);
          } else {
            await Promise.all([loadItems(), loadAlerts()]);
          }
        } catch (_) {}
      }, mins * 60 * 1000);
    }
  }

  const savedRefreshMin = (() => {
    try { return Number(localStorage.getItem('kagecart_auto_refresh_min') || 0); } catch { return 0; }
  })();
  if ($('autoRefreshSelect')) {
    $('autoRefreshSelect').value = [0, 15, 30, 60].includes(savedRefreshMin) ? String(savedRefreshMin) : '0';
    applyAutoRefresh($('autoRefreshSelect').value);
    $('autoRefreshSelect').addEventListener('change', (e) => {
      const m = Number(e.target.value);
      applyAutoRefresh(m);
      showToast(m > 0 ? `Auto-refresh set to every ${m} minutes` : 'Auto-refresh turned off');
    });
  }

  initAuth();
})();
