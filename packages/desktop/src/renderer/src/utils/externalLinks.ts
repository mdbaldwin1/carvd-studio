const WEBSITE_BASE_URL = 'https://carvd-studio.com';

const pricingURL = WEBSITE_BASE_URL + '/pricing';
const purchaseURL = import.meta.env.VITE_DESKTOP_PURCHASE_URL?.trim() || pricingURL;

export const EXTERNAL_LINKS = {
  website: WEBSITE_BASE_URL,
  docs: `${WEBSITE_BASE_URL}/docs`,
  pricing: pricingURL,
  support: `${WEBSITE_BASE_URL}/support`,
  privacy: `${WEBSITE_BASE_URL}/privacy`,
  terms: `${WEBSITE_BASE_URL}/terms`,
  checkout: purchaseURL
} as const;
