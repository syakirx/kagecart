(function () {
  if (window.__cartpulseInterceptorLoaded) return;
  window.__cartpulseInterceptorLoaded = true;

  function isOrderApi(url) {
    if (!url || typeof url !== 'string') return false;
    return (
      url.includes('/api/v4/order/get_all_order_and_checkout_list') ||
      url.includes('/api/v4/order/get_order_list')
    );
  }

  function emitPayload(url, data) {
    try {
      const list =
        (data && data.data && data.data.order_data && data.data.order_data.details_list) ||
        (data && data.data && data.data.details_list) ||
        null;
      if (!Array.isArray(list) || list.length === 0) return;

      const nextOffset =
        data?.data?.order_data?.next_offset ??
        data?.data?.next_offset ??
        null;

      window.postMessage(
        {
          source: 'CARTPULSE_INTERCEPTOR',
          url,
          detailsList: list,
          nextOffset
        },
        '*'
      );
    } catch (_) {}
  }

  // Intercept window.fetch
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
    const p = origFetch.apply(this, args);
    if (isOrderApi(url)) {
      p.then((res) => {
        try {
          res.clone().json().then((data) => emitPayload(url, data)).catch(() => {});
        } catch (_) {}
      }).catch(() => {});
    }
    return p;
  };

  // Intercept XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__cpUrl = url;
    return origOpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    if (isOrderApi(this.__cpUrl)) {
      this.addEventListener('load', function () {
        try {
          const data = JSON.parse(this.responseText);
          emitPayload(this.__cpUrl, data);
        } catch (_) {}
      });
    }
    return origSend.apply(this, args);
  };
})();
