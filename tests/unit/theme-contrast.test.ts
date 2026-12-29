// The text colours of both themes pass WCAG AA (4.5:1) on the card and on their own tints (x-a11y-design#5).
// The numbers come from index.css itself, so a changed token is checked again.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(__dirname, "../../artifacts/agency-os/src/index.css"), "utf8");
const buttonSource = readFileSync(path.resolve(__dirname, "../../artifacts/agency-os/src/components/ui/button.tsx"), "utf8");

type Rgb = [number, number, number];
type Theme = Record<string, Rgb>;

function hslToRgb(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

/** Every `--name: H S% L%;` in the block of one selector. */
function tokensOf(selector: string): Theme {
  const block = css.match(new RegExp(`^${selector.replace(".", "\\.")} \\{([\\s\\S]*?)^\\}`, "m"));
  if (!block) throw new Error(`no ${selector} block in index.css`);
  const tokens: Theme = {};
  for (const [, name, h, s, l] of block[1].matchAll(/^\s*--([\w-]+):\s*([\d.]+) ([\d.]+)% ([\d.]+)%;/gm)) {
    tokens[name] = hslToRgb(Number(h), Number(s) / 100, Number(l) / 100);
  }
  return tokens;
}

const luminance = (color: Rgb) => {
  const [r, g, b] = color.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};
/** `color` at `percent` opacity drawn over `under`. */
const over = (color: Rgb, under: Rgb, percent: number) =>
  color.map((c, i) => (c * percent + under[i] * (100 - percent)) / 100) as Rgb;

const WHITE: Rgb = [1, 1, 1];
const themes = { light: tokensOf(":root"), dark: tokensOf(".dark") };
const AA = 4.5;

function token(theme: Theme, name: string): Rgb {
  if (!theme[name]) throw new Error(`--${name} is missing or is not "H S% L%"`);
  return theme[name];
}

/** The tint a Button variant draws on hover, read from its own classes. */
function hoverTint(variant: string, tone: string, name: "light" | "dark"): number {
  const classes = buttonSource.match(new RegExp(`^\\s*"?${variant}"?:\\s*"([^"]*)"`, "m"))?.[1].split(/\s+/) ?? [];
  const prefix = `${name === "dark" ? "dark:" : ""}hover:bg-${tone}/`;
  const found = classes.find((c) => c.startsWith(prefix));
  if (!found) throw new Error(`no ${prefix} class in the ${variant} button`);
  return Number(found.slice(prefix.length));
}

describe("the calculation", () => {
  it("gives the known WCAG results", () => {
    expect(contrast(WHITE, [0, 0, 0])).toBeCloseTo(21, 5);
    expect(contrast(WHITE, WHITE)).toBe(1);
    expect(contrast(hslToRgb(0, 0, 0.4666667), WHITE)).toBeCloseTo(4.48, 2); // #777777 on white
    expect(hslToRgb(120, 1, 0.5).map((c) => Math.round(c * 255))).toEqual([0, 255, 0]);
  });
  it("shows why white text needs the solid red: it fails on the dark --destructive", () => {
    expect(contrast(WHITE, token(themes.dark, "destructive"))).toBeLessThan(3);
  });
});

describe.each(["light", "dark"] as const)("%s theme", (name) => {
  const theme = themes[name];
  const card = token(theme, "card");
  // The strongest tint the text colour may sit on: Button destructive and success use it on hover.
  const tints = name === "light" ? [0, 10, 15, 20] : [0, 10, 15, 20, 25];

  const onTints = ["destructive", "success", "warning", "info"].flatMap((tone) => tints.map((tint) => [tone, tint] as const));
  it.each(onTints)("%s text on its own /%i tint", (tone, tint) => {
    const color = token(theme, tone);
    expect(contrast(color, over(color, card, tint))).toBeGreaterThanOrEqual(AA);
  });

  // Pointing at a button in a table row tints the row too: muted/50 in ui/table, muted/20 in hand-written rows.
  const inRows = [["danger-ghost", "destructive"], ["success", "success"]].flatMap(([variant, tone]) =>
    [20, 50].map((row) => [variant, tone, row] as const));
  it.each(inRows)("hovered %s button (%s) in a table row tinted muted/%i", (variant, tone, row) => {
    const color = token(theme, tone);
    const rowColor = over(token(theme, "muted"), card, row);
    expect(contrast(color, over(color, rowColor, hoverTint(variant, tone, name)))).toBeGreaterThanOrEqual(AA);
  });

  it.each([0, 10, 15])("primary text on primary/%i", (tint) => {
    const color = token(theme, "primary");
    expect(contrast(color, over(color, card, tint))).toBeGreaterThanOrEqual(AA);
  });

  it.each(["card", "background", "muted", "accent", "secondary"])("muted text on %s", (surface) => {
    expect(contrast(token(theme, "muted-foreground"), token(theme, surface))).toBeGreaterThanOrEqual(AA);
  });

  it.each([100, 90])("white text on destructive-solid/%i, on the card and on the page", (percent) => {
    const solid = token(theme, "destructive-solid");
    for (const under of ["card", "background"]) {
      expect(contrast(WHITE, over(solid, token(theme, under), percent))).toBeGreaterThanOrEqual(AA);
    }
  });
});

it("registers every new colour with Tailwind", () => {
  for (const name of ["destructive-solid", "success", "warning", "info"]) {
    expect(css).toContain(`--color-${name}: hsl(var(--${name}));`);
  }
});
