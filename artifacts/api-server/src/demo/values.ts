/** Pure helpers for made-up values: a seeded random generator, India dates, PAN and GSTIN. */

export interface Random {
  /** 0 (inclusive) to 1 (exclusive). */
  next(): number;
  /** Whole number, both ends included. */
  int(min: number, max: number): number;
  chance(probability: number): boolean;
}

/** mulberry32 with a fixed seed: the same calls give the same values on every run. */
export function createRandom(seed: number): Random {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    chance: (probability) => next() < probability,
  };
}

const GST_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The 15th GSTIN character: weights 1,2,1,2..., each product folded in base 36, then 36 minus the sum modulo 36. */
export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GST_ALPHABET.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GST_ALPHABET[(36 - (sum % 36)) % 36];
}

/** A well-formed GSTIN: state code + PAN + entity 1 + Z + checksum. */
export function makeGstin(stateCode: string, pan: string): string {
  const base = `${stateCode}${pan}1Z`;
  return base + gstinCheckDigit(base);
}

/** A well-formed PAN of a company (4th letter C) or a person (P). The ZZ prefix keeps it visibly made up. */
export function makePan(kind: "C" | "P", index: number): string {
  const letter = (n: number) => String.fromCharCode(65 + (n % 26));
  return `ZZ${letter(index)}${kind}${letter(index * 7 + 3)}${String(1000 + index * 37).slice(-4)}${letter(index * 5 + 11)}`;
}

/** Calendar date (YYYY-MM-DD) in India. */
export function istDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** First day of the month `offset` months away from the date's month. */
export function monthStart(date: string, offset = 0): string {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** An instant from an India date and wall-clock time, with optional minutes added. */
export function istInstant(date: string, time = "10:00", plusMinutes = 0): Date {
  return new Date(new Date(`${date}T${time}:00+05:30`).getTime() + plusMinutes * 60_000);
}

export function datesBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}
