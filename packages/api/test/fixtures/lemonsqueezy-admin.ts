// Complete synthetic attribute shapes from the documented JSON:API objects.
// No exported customer data or credentials are used in this fixture.
const at = "2026-01-01T00:00:00.000000Z";
export const licenseResource = (id = "501") => ({
  type: "license-keys",
  id,
  attributes: {
    store_id: 1,
    customer_id: 101,
    order_id: 401,
    order_item_id: 601,
    product_id: 201,
    user_name: "Synthetic Buyer",
    user_email: "synthetic@example.invalid",
    key: id === "501" ? "SYNTHETIC-Case-Key" : "synthetic-case-key",
    key_short: id === "501" ? "XXXX-TIC-Case-Key" : "XXXX-tic-case-key",
    activation_limit: 2,
    instances_count: 1,
    disabled: 0,
    status: "active",
    status_formatted: "Active",
    expires_at: null,
    created_at: at,
    updated_at: at,
  },
});
export const instanceResource = () => ({
  type: "license-key-instances",
  id: "701",
  attributes: {
    license_key_id: 501,
    identifier: "00000000-0000-4000-8000-000000000701",
    name: "Synthetic Computer",
    created_at: at,
    updated_at: at,
  },
});
export const orderItemResource = () => ({
  type: "order-items",
  id: "601",
  attributes: {
    order_id: 401,
    product_id: 201,
    variant_id: 301,
    product_name: "Carvd Studio",
    variant_name: "Perpetual",
    price: 9900,
    quantity: 1,
    created_at: at,
    updated_at: at,
  },
});
export const orderResource = () => ({
  type: "orders",
  id: "401",
  attributes: {
    store_id: 1,
    customer_id: 101,
    affiliate_id: null,
    referral_amount: null,
    identifier: "synthetic-order-identifier",
    order_number: 1,
    user_name: "Synthetic Buyer",
    user_email: "synthetic@example.invalid",
    currency: "USD",
    currency_rate: "1.0000",
    subtotal: 9900,
    setup_fee: 0,
    discount_total: 0,
    tax: 0,
    total: 9900,
    subtotal_usd: 9900,
    setup_fee_usd: 0,
    discount_total_usd: 0,
    tax_usd: 0,
    total_usd: 9900,
    tax_name: null,
    tax_rate: "0.00",
    tax_inclusive: false,
    status: "paid",
    status_formatted: "Paid",
    refunded: false,
    refunded_at: null,
    refunded_amount: 0,
    refunded_amount_usd: 0,
    subtotal_formatted: "$99.00",
    setup_fee_formatted: "$0.00",
    discount_total_formatted: "$0.00",
    tax_formatted: "$0.00",
    total_formatted: "$99.00",
    refunded_amount_formatted: "$0.00",
    first_order_item: {
      id: 601,
      ...orderItemResource().attributes,
      test_mode: true,
    },
    urls: { receipt: "https://example.invalid/synthetic-receipt" },
    created_at: at,
    updated_at: at,
    test_mode: true,
  },
});
export const customerResource = () => ({
  type: "customers",
  id: "101",
  attributes: {
    store_id: 1,
    name: "Synthetic Buyer",
    email: "synthetic@example.invalid",
    status: "subscribed",
    city: null,
    region: null,
    country: "US",
    total_revenue_currency: 9900,
    mrr: 0,
    status_formatted: "Subscribed",
    country_formatted: "United States",
    total_revenue_currency_formatted: "$99.00",
    mrr_formatted: "$0.00",
    urls: { customer_portal: null },
    created_at: at,
    updated_at: at,
    test_mode: true,
  },
});
export const mappings = [
  {
    productId: "201",
    variantId: "301",
    productCode: "carvd-studio" as const,
    planCode: "desktop-v1-perpetual" as const,
  },
];
export function sourcePages(): Record<string, unknown> {
  const page = (data: unknown[], next: string | null) => ({
    jsonapi: { version: "1.0" },
    meta: {
      page: {
        currentPage: next ? 1 : 2,
        from: next ? 1 : 2,
        lastPage: 2,
        perPage: 1,
        to: next ? 1 : 2,
        total: 2,
      },
    },
    links: { next },
    data,
  });
  return {
    "/v1/license-keys": page(
      [licenseResource()],
      "https://api.lemonsqueezy.com/v1/license-keys?page[number]=2",
    ),
    "/v1/license-keys?page[number]=2": page([licenseResource("502")], null),
    "/v1/license-key-instances": page(
      [instanceResource()],
      "https://api.lemonsqueezy.com/v1/license-key-instances?page[number]=2",
    ),
    "/v1/license-key-instances?page[number]=2": page(
      [
        {
          ...instanceResource(),
          id: "702",
          attributes: {
            ...instanceResource().attributes,
            license_key_id: 502,
            identifier: "00000000-0000-4000-8000-000000000702",
          },
        },
      ],
      null,
    ),
    "/v1/orders/401": { data: orderResource() },
    "/v1/order-items/601": { data: orderItemResource() },
    "/v1/customers/101": { data: customerResource() },
  };
}
