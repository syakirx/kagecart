const REGIONS = {
  MY: {
    code: 'MY',
    name: 'Malaysia',
    domain: 'shopee.com.my',
    currency: 'MYR',
    symbol: 'RM',
    decimals: 2,
    locale: 'en-MY'
  },
  SG: {
    code: 'SG',
    name: 'Singapore',
    domain: 'shopee.sg',
    currency: 'SGD',
    symbol: 'S$',
    decimals: 2,
    locale: 'en-SG'
  },
  ID: {
    code: 'ID',
    name: 'Indonesia',
    domain: 'shopee.co.id',
    currency: 'IDR',
    symbol: 'Rp',
    decimals: 0,
    locale: 'id-ID'
  },
  PH: {
    code: 'PH',
    name: 'Philippines',
    domain: 'shopee.ph',
    currency: 'PHP',
    symbol: '₱',
    decimals: 2,
    locale: 'en-PH'
  },
  TH: {
    code: 'TH',
    name: 'Thailand',
    domain: 'shopee.co.th',
    currency: 'THB',
    symbol: '฿',
    decimals: 2,
    locale: 'th-TH'
  },
  VN: {
    code: 'VN',
    name: 'Vietnam',
    domain: 'shopee.vn',
    currency: 'VND',
    symbol: '₫',
    decimals: 0,
    locale: 'vi-VN'
  }
};

function detectRegion(input) {
  if (!input) return REGIONS.MY;
  const upper = String(input).trim().toUpperCase();
  if (REGIONS[upper]) return REGIONS[upper];

  const lower = String(input).trim().toLowerCase();
  for (const reg of Object.values(REGIONS)) {
    if (lower.includes(reg.domain) || lower === reg.currency.toLowerCase()) {
      return reg;
    }
  }
  return REGIONS.MY;
}

function formatPrice(amount, regionCode) {
  const reg = detectRegion(regionCode);
  const num = Number(amount);
  if (!Number.isFinite(num)) return `${reg.symbol}0`;
  const formatted = num.toLocaleString('en-US', {
    minimumFractionDigits: reg.decimals,
    maximumFractionDigits: reg.decimals
  });
  return `${reg.symbol}${formatted}`;
}

module.exports = {
  REGIONS,
  detectRegion,
  formatPrice
};
