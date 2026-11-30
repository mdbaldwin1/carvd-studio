import { describe, expect, it } from "vitest";
import { commissionDue, currencyExponent } from "./commission.service";

describe("settled product commission", () => {
  it.each([
    ["usd", 2],
    ["jpy", 0],
    ["kwd", 3],
  ] as const)("accounts for %s in native integer units", (code, exponent) => {
    expect(currencyExponent(code)).toBe(exponent);
    expect(commissionDue(1999n, 2100n, 0n, 3000)).toBe(599n);
  });
  it("converts Stripe charge units to ISO ledger units before flooring the commission", () => {
    expect([
      currencyExponent("isk"),
      currencyExponent("ugx"),
      currencyExponent("mga"),
    ]).toEqual([0, 0, 2]);
    expect(commissionDue(10000n, 10000n, 0n, 3000, "isk")).toBe(30n);
    expect(commissionDue(10000n, 10000n, 5000n, 3000, "ugx")).toBe(15n);
    expect(commissionDue(199n, 199n, 0n, 3000, "mga")).toBe(5970n);
  });
  it("floors only once after proportional product/tax refunds and caps reversals at earned", () => {
    expect(commissionDue(1999n, 2100n, 700n, 3000)).toBe(399n);
    expect(commissionDue(1999n, 2100n, 2200n, 3000)).toBe(0n);
    expect(
      commissionDue(123456789123456789n, 123456789123456789n, 0n, 3000),
    ).toBe(37037036737037036n);
    expect(currencyExponent("zzz")).toBeUndefined();
  });
});
