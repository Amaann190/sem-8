// Keeps unlinked labels and hard-to-read colours out of the web app (x-a11y-design#5 and #6).
// It reads the source with the TypeScript parser, so comments and line breaks do not matter. It checks class names, not
// pixels: the colour numbers behind the tokens are checked in theme-contrast.test.ts.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../artifacts/agency-os/src");

const RULES = {
  "unlinked-label": "a label that names no control: use <Field label=...>, or give it the htmlFor of its control",
  "dark-text": "text-<colour>-600 or darker with no dark:text- colour of 400 or lighter in the same class string",
  "dark-hover": "hover:bg-<colour>-50 or -100 with no dark:hover:bg- in the same class string",
  "white-on-destructive": "text-white with bg-destructive in one class string: use bg-destructive-solid",
  "primary-on-primary": "text-primary with bg-primary/20 or more in one class string: use /15 or less",
} as const;
type Rule = keyof typeof RULES;

/**
 * What may stay, as a count per file and rule. A count may fall and must never rise: fix the new line instead. Lower the
 * number here when you fix an old one. A new entry needs the reason why this one place is right as it is.
 */
const ALLOWED: { file: string; rule: Rule; count: number; reason: string }[] = [
  {
    file: "components/invoices/gst-ledger-panel.tsx",
    rule: "dark-text",
    count: 3,
    reason: "The table of the GST ledger stands on white (bg-white/95) in both themes, so its slate text must stay dark.",
  },
  {
    file: "components/ui/field.tsx",
    rule: "unlinked-label",
    count: 1,
    reason: "This is the label that Field itself draws: it gets the id of the control through the FieldContext around it.",
  },
];

interface Finding {
  rule: Rule;
  line: number;
  text: string;
}

// ── Class names ─────────────────────────────────────────────────────────────────────────────────────────────────────
const HUE =
  "(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)";
const DARK_SHADE = new RegExp(`^text-${HUE}-(?:[6-9]00|950)(?:/|$)`);
const TOO_DARK_IN_DARK = new RegExp(`^text-${HUE}-(?:[5-9]00|950)(?:/|$)`);
const PALE_BACKGROUND = new RegExp(`^bg-${HUE}-(?:50|100)(?:/|$)`);
const NOT_A_COLOUR = /^text-(?:xs|sm|base|lg|\d?xl|left|right|center|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip|\[[\d.]+(?:px|rem|em)\])(?:\/|$)/;

/** "dark:hover:bg-red-950/40" is the class "bg-red-950/40" with the variants "dark" and "hover". */
function parseClass(token: string) {
  const parts = token.split(/:(?![^[]*\])/);
  const name = parts.pop() ?? "";
  return { name: name.replace(/^!|!$/g, ""), variants: parts };
}
const isHover = (variant: string) => /^(?:group-|peer-)?hover(?:\/|$)/.test(variant);

function classRulesBroken(classes: string): Rule[] {
  const all = classes.split(/\s+/).filter(Boolean).map(parseClass);
  const dark = all.filter((c) => c.variants.includes("dark"));
  const light = all.filter((c) => !c.variants.includes("dark"));
  const broken: Rule[] = [];

  // A dark: colour also wins over a hover: colour (Tailwind writes it later), but dark:hover: says nothing about rest.
  const darkColours = dark.filter(
    (c) => c.name.startsWith("text-") && !NOT_A_COLOUR.test(c.name) && !TOO_DARK_IN_DARK.test(c.name),
  );
  const isCovered = (c: { variants: string[] }) =>
    darkColours.some((d) => d.variants.every((v) => v === "dark" || c.variants.includes(v)));
  if (light.some((c) => DARK_SHADE.test(c.name) && !isCovered(c))) broken.push("dark-text");
  if (
    light.some((c) => c.variants.some(isHover) && PALE_BACKGROUND.test(c.name)) &&
    !dark.some((c) => c.variants.some(isHover) && c.name.startsWith("bg-"))
  ) {
    broken.push("dark-hover");
  }
  if (all.some((c) => c.name === "text-white") && all.some((c) => /^bg-destructive(?:\/|$)/.test(c.name))) {
    broken.push("white-on-destructive");
  }
  if (
    all.some((c) => c.name === "text-primary") &&
    all.some((c) => Number(/^bg-primary\/(\d+)$/.exec(c.name)?.[1] ?? 0) >= 20)
  ) {
    broken.push("primary-on-primary");
  }
  return broken;
}

// ── Labels ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type JsxTag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const CONTROLS = new Set(["input", "select", "textarea", "Input", "Textarea", "SelectTrigger", "Checkbox", "Switch"]);

/** The names a file gives to `exported` of components/ui/<module>, also when it is renamed on import. */
function importedAs(source: ts.SourceFile, module: string, exported: string): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    if (from !== `./${module}` && !from.endsWith(`/ui/${module}`)) continue;
    const named = statement.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const element of named.elements) {
      if ((element.propertyName ?? element.name).text === exported) names.add(element.name.text);
    }
  }
  return names;
}

const tagName = (tag: JsxTag) => (ts.isIdentifier(tag.tagName) ? tag.tagName.text : "");
const hasHtmlFor = (tag: JsxTag) =>
  tag.attributes.properties.some((a) => ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && a.name.text === "htmlFor");

function wrapsControl(node: ts.Node): boolean {
  if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && CONTROLS.has(tagName(node))) return true;
  return ts.forEachChild(node, (child) => wrapsControl(child) || undefined) ?? false;
}

// ── The scan ────────────────────────────────────────────────────────────────────────────────────────────────────────
function scan(fileName: string, code: string): Finding[] {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, kind);
  const labels = importedAs(source, "label", "Label");
  const fields = importedAs(source, "field", "Field");
  const findings: Finding[] = [];
  const add = (rule: Rule, node: ts.Node, text: string) =>
    findings.push({
      rule,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      text: text.replace(/\s+/g, " ").trim().slice(0, 160),
    });

  const visit = (node: ts.Node, inField: boolean) => {
    if (ts.isStringLiteralLike(node)) {
      for (const rule of classRulesBroken(node.text)) add(rule, node, node.text);
    } else if (ts.isTemplateExpression(node)) {
      // The fixed parts of a template are one class string; a string inside ${...} is looked at on its own.
      const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ");
      for (const rule of classRulesBroken(text)) add(rule, node, text);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = tagName(node);
      const isLabel = labels.has(name);
      const isWrapper = ts.isJsxOpeningElement(node) && wrapsControl(node.parent);
      if ((isLabel || name === "label") && !hasHtmlFor(node) && !(isLabel && inField) && !isWrapper) {
        add("unlinked-label", node, (ts.isJsxOpeningElement(node) ? node.parent : node).getText(source));
      }
    }
    const inside = inField || (ts.isJsxElement(node) && fields.has(tagName(node.openingElement)));
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(source, false);
  return findings;
}

/** Every .ts and .tsx file under src, as sorted paths with forward slashes: the same list on Windows and Linux. */
function sourceFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"))
    .sort();
}

const files = sourceFiles();
const found = files.flatMap((file) =>
  scan(file, readFileSync(path.join(SRC, file), "utf8")).map((finding) => ({ file, ...finding })),
);

const rulesOf = (code: string, fileName = "x.tsx") => scan(fileName, code).map((f) => `${f.rule}:${f.line}`);
const classes = (value: string) => rulesOf(`export const x = "${value}";`).map((r) => r.split(":")[0]);

describe("the label rule", () => {
  const imports = 'import { Label } from "@/components/ui/label"; import { Field } from "@/components/ui/field";\n';
  it.each([
    ["alone", "<div><Label>Title</Label><Input /></div>"],
    ["beside a Field", "<div><Field><Input /></Field><Label>Title</Label></div>"],
    ["empty, next to a control", '<div><Label className="x" /><Input /></div>'],
    ["raw, next to its control", "<div><label>Title</label><input /></div>"],
    ["raw in a Field, which gives it no id", "<Field><label>Title</label><Input /></Field>"],
  ])("reports a label %s", (_, jsx) => {
    expect(rulesOf(`${imports}const x = ${jsx};`)).toEqual(["unlinked-label:2"]);
  });
  it.each([
    ["with htmlFor", '<div><Label htmlFor="a">Title</Label><Input id="a" /></div>'],
    ["in a Field", "<Field><Label>Title</Label><Input /></Field>"],
    ["deeper in a Field", "<Field><div><span><Label>Title</Label></span><Button /></div><Input /></Field>"],
    ["around its control", "<label><Checkbox /> Paid</label>"],
    ["raw, with htmlFor", '<div><label htmlFor="a">Title</label><select id="a" /></div>'],
  ])("accepts a label %s", (_, jsx) => {
    expect(rulesOf(`${imports}const x = ${jsx};`)).toEqual([]);
  });
  it("follows the import, not the name", () => {
    const renamed = 'import { Label as Text } from "@/components/ui/label"; import { Field as FormField } from "../ui/field";';
    expect(rulesOf(`${renamed} const x = <p><Text>A</Text></p>;`)).toEqual(["unlinked-label:1"]);
    expect(rulesOf(`${renamed} const x = <FormField><Text>A</Text></FormField>;`)).toEqual([]);
    expect(rulesOf('import { Label } from "recharts"; const x = <p><Label>A</Label></p>;')).toEqual([]);
    expect(rulesOf(`import { Label } from "@/components/ui/label"; const x = <Field><Label>A</Label></Field>;`)).toEqual([
      "unlinked-label:1",
    ]);
  });
});

describe("the class rules", () => {
  it.each([
    ["text-red-600", "dark-text"],
    ["hover:text-slate-950/80 dark:bg-slate-900", "dark-text"],
    ["text-red-700 dark:text-xs", "dark-text"],
    ["text-red-700 dark:text-red-500", "dark-text"],
    ["text-red-700 dark:hover:text-red-400", "dark-text"],
    ["hover:bg-red-50", "dark-hover"],
    ["group-hover:bg-blue-100/50 dark:bg-blue-950", "dark-hover"],
    ["bg-destructive text-white", "white-on-destructive"],
    ["text-white hover:bg-destructive/90", "white-on-destructive"],
    ["text-primary bg-primary/20", "primary-on-primary"],
    ["bg-primary/10 text-primary hover:bg-primary/25", "primary-on-primary"],
  ])("report %s", (value, rule) => {
    expect(classes(value)).toEqual([rule]);
  });
  it.each([
    "text-red-500",
    "text-red-700 dark:text-red-400",
    "text-red-700 hover:text-red-800 dark:text-red-300",
    "text-red-700 dark:text-destructive",
    "bg-red-600 border-red-700",
    "hover:bg-red-50 dark:hover:bg-red-950/40",
    "bg-red-50",
    "bg-destructive-solid text-white hover:bg-destructive-solid/90",
    "bg-destructive/10 text-destructive",
    "bg-primary text-primary-foreground hover:bg-primary/90",
    "bg-primary/15 text-primary border-primary/40",
    "bg-primary/20 text-foreground",
  ])("accept %s", (value) => {
    expect(classes(value)).toEqual([]);
  });
  it("read plain strings, templates and the strings inside them, and skip comments", () => {
    expect(rulesOf('const x = <p className="text-red-600" />;')).toEqual(["dark-text:1"]);
    expect(rulesOf("const x = `text-red-600 ${a} dark:text-red-400`;", "x.ts")).toEqual([]);
    expect(rulesOf('const x = `p-1 ${a ? "text-red-600" : "text-white"} dark:text-red-400`;', "x.ts")).toEqual(["dark-text:1"]);
    expect(rulesOf('// "text-red-600"\n/* "hover:bg-red-50" */ const x = 1;', "x.ts")).toEqual([]);
  });
  it("give the same lines for Windows and Linux line endings", () => {
    const code = 'const a = 1;\nconst x = `p-1\n  text-red-600`;\nconst y = "hover:bg-red-50";\n';
    expect(rulesOf(code, "x.ts")).toEqual(["dark-text:2", "dark-hover:4"]);
    expect(scan("x.ts", code.replaceAll("\n", "\r\n"))).toEqual(scan("x.ts", code));
  });
});

describe("the web app", () => {
  it("is really read", () => {
    expect(files).toContain("components/ui/field.tsx");
    expect(files).toContain("pages/clients/detail.tsx");
    expect(files.length).toBeGreaterThan(150);
  });
  it("has one entry per file and rule in the list of what may stay, each for a file that exists", () => {
    const keys = ALLOWED.map((a) => `${a.file} ${a.rule}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(ALLOWED.map((a) => a.file).filter((file) => !files.includes(file))).toEqual([]);
  });
  it.each(Object.keys(RULES) as Rule[])("has no new %s", (rule) => {
    const ofRule = found.filter((f) => f.rule === rule);
    const tooMany = ofRule.filter((f) => {
      const allowed = ALLOWED.find((a) => a.rule === rule && a.file === f.file)?.count ?? 0;
      return ofRule.filter((other) => other.file === f.file).length > allowed;
    });
    expect(tooMany.map((f) => `${f.file}:${f.line} ${f.text}`), RULES[rule]).toEqual([]);
  });
});
