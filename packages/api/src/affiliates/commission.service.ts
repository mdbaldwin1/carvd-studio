// Reviewed settlement currencies. Stripe supplies integer amounts. Restrict support to
// configured ISO 4217 units. Stripe charge-unit exceptions are converted below.
const exponents = new Map<string, number>(
  Object.entries({
    0: "bif clp djf gnf isk jpy kmf krw pyg rwf ugx vnd vuv xaf xof xpf",
    2: "aed afn all amd ang aoa ars aud awg azn bam bbd bdt bgn bmd bnd bob brl bsd bwp byn bzd cad cdf chf cny cop crc cve czk dkk dop dzd egp etb eur fjd fkp gbp gel gip gmd gtq gyd hkd hnl huf idr ils inr jmd kes kgs khr kyd kzt lak lbp lkr lrd lsl mad mdl mga mkd mmk mnt mop mur mvr mwk mxn myr mzn nad ngn nio nok npr nzd pab pen pgk php pkr pln qar ron rsd rub sar sbd scr sek sgd shp sle sos srd szl thb tjs top try ttd twd tzs uah usd uyu uzs wst xcd yer zar zmw",
    3: "bhd jod kwd omr tnd",
  }).flatMap(([exponent, codes]) =>
    codes.split(" ").map((code) => [code, Number(exponent)] as const),
  ),
);
export const settlementCurrencies = Object.freeze(
  Array.from(exponents.keys(), (code) => code.toUpperCase()),
);
export const currencyExponent = (currency: string) =>
  exponents.get(currency.toLowerCase());

function inLedgerUnits(
  currency: string,
  numerator: bigint,
  denominator: bigint,
) {
  const code = currency.toLowerCase();
  const ledgerScale = code === "mga" ? 100n : 1n;
  const chargeScale = code === "isk" || code === "ugx" ? 100n : 1n;
  return (numerator * ledgerScale) / (denominator * chargeScale);
}
export function chargeToMinorUnits(currency: string, charge: bigint) {
  return inLedgerUnits(currency, charge, 1n).toString();
}
export function attributionAmounts<
  T extends { currency: string; netCharge: string; totalCharge: string },
>({ netCharge, totalCharge, ...attribution }: T) {
  return {
    ...attribution,
    netMinor: chargeToMinorUnits(attribution.currency, BigInt(netCharge)),
    totalMinor: chargeToMinorUnits(attribution.currency, BigInt(totalCharge)),
  };
}

/** One integer division floors the cumulative entitlement only once, including tax allocation. */
export function commissionDue(
  net: bigint,
  total: bigint,
  refunded: bigint,
  rateBps: number,
  currency = "usd",
) {
  if (total <= 0n || refunded >= total) return 0n;
  return inLedgerUnits(
    currency,
    net * (total - refunded) * BigInt(rateBps),
    total * 10000n,
  );
}
