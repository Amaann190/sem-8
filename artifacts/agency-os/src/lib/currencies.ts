/**
 * The one list of billing currencies offered in Settings and the document builders (invoices, quotations,
 * purchase orders). Every code here has a symbol and "amount in words" support in lib/money.ts.
 */
export interface CurrencyOption {
  code: string;
  symbol: string;
  name: string;
}

export const CURRENCIES: readonly CurrencyOption[] = [
  { code: "INR", symbol: "₹", name: "Indian Rupee" },
  { code: "USD", symbol: "$", name: "US Dollar" },
  { code: "EUR", symbol: "€", name: "Euro" },
  { code: "GBP", symbol: "£", name: "British Pound" },
  { code: "AED", symbol: "Dh", name: "UAE Dirham" },
];

export const CURRENCY_CODES: readonly string[] = CURRENCIES.map((c) => c.code);

/** "INR (₹ - Indian Rupee)" */
export function currencyOptionLabel(c: CurrencyOption): string {
  return `${c.code} (${c.symbol} - ${c.name})`;
}
