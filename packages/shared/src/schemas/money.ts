/** Currencies written with a symbol; any other is written with its ISO 4217 code. */
export const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  CAD: "$",
  USD: "$",
  AUD: "$",
  NZD: "$",
  GBP: "£",
  EUR: "€",
};

/** "$30", "£12.50", "30 CHF": whole amounts without decimals. */
export function formatMoney(amount: number, currency: string): string {
  const n = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  const symbol = CURRENCY_SYMBOLS[currency];
  return symbol ? `${symbol}${n}` : `${n} ${currency}`;
}
