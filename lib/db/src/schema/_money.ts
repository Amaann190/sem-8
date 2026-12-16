import { numeric } from "drizzle-orm/pg-core";

/**
 * Column helpers for money and rates (Phase 4, decisions.md "Money").
 * `mode: "number"` makes Drizzle hand back JS numbers (it parses the numeric string), so route code
 * keeps working with numbers. Writes are stringified by Drizzle; routes round with lib/money.ts first.
 *
 *  - money(): amounts, numeric(14,2)
 *  - rate():  tax and similar percentages, numeric(6,3)
 *  - qty():   quantities (fractional allowed), numeric(14,3)
 */
export const money = (name: string) => numeric(name, { precision: 14, scale: 2, mode: "number" });
export const rate = (name: string) => numeric(name, { precision: 6, scale: 3, mode: "number" });
export const qty = (name: string) => numeric(name, { precision: 14, scale: 3, mode: "number" });
