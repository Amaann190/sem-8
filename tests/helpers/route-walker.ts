// Lists every route of an Express app with the guards that run before it, in the order Express runs them.
// Guards are recognised by the mark tagGuard() puts on them (artifacts/api-server/src/middleware/guardMeta.ts).
//
// Express has no public way to read the handlers of a route, so this reads router internals (router 2.3.0:
// router.stack, layer.route, layer.rawPath, layer.method). Whenever something is not understood it throws: a route or
// a guard left out silently would make the route access table look right when it is not.
import { guardOf, type GuardMeta } from "../../artifacts/api-server/src/middleware/guardMeta";

export type WalkedRoute = {
  /** "GET /clients/:id": the method and the path without /api. The method is "ALL" for router.all(). */
  key: string;
  method: string;
  path: string;
  /** Marks of everything that runs before the handler, helpers included. A repeated `auth` is listed once. */
  guards: GuardMeta[];
  /** The other full addresses of the same route, such as "/api/v1/clients/:id". They have the same guards. */
  aliases: string[];
};
export type ShadowedRoute = WalkedRoute & {
  /** Key of the earlier route that answers this address instead. */
  shadowedBy: string;
};
export type RouteWalk = { routes: WalkedRoute[]; shadowed: ShadowedRoute[] };

type Handler = ((...args: never[]) => unknown) & { stack?: unknown; handle?: unknown };
type RouteLayer = { handle: Handler; method: string | undefined };
type Layer = { handle: Handler; paths: string[]; route: { stack: RouteLayer[] } | undefined };
type RouterLike = {
  stack: unknown[];
  listRoutes?: () => { path: unknown; methods?: string[]; router?: RouterLike }[];
};

/** A marked router.use() function at one mount of its router. */
type UsedGuard = { meta: GuardMeta; paths: string[][]; base: string[]; where: string; unusedExcept: Set<string> };
/** One route at one address. A router mounted twice gives two of these with the same `route`. */
type Registration = {
  route: object;
  method: string;
  address: string;
  guards: GuardMeta[];
  pattern: RegExp;
  samples: string[];
};

/** Second name of a prefix and its main name. Both must be the same router; a route is never listed under the second name. */
const ALIAS_PREFIXES = [["/api/v1", "/api"], ["/api/content", "/api/content-posts"]] as const;
/** Two sample values, so that a path like "/:from-:to" does not pass for "/:id" because a UUID has dashes. */
const SAMPLE_VALUES = ["3f2b8c1e-5d47-4a90-9b6e-0c1d2e3f4a5b", "samplevalue"];

const fail = (message: string): never => {
  throw new Error(`Route walker: ${message}`);
};
const nameOf = (fn: Handler) => (fn.name ? `"${fn.name}"` : "an unnamed function");
const under = (address: string, prefix: string) => address === prefix || address.startsWith(`${prefix}/`);

function join(prefix: string, path: string): string {
  return `${prefix}/${path}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
}

/** The parts of a path in lower case (Express ignores case) with every parameter written as ":". */
function shapeOf(path: string): string[] {
  const parameter = /:[A-Za-z_$][\w$]*/g;
  if (/[:*{}()[\]+?!\\"]/.test(path.replace(parameter, ""))) {
    fail(`the path "${path}" uses a pattern this walker cannot compare with others. Use plain parts and :name, or teach shapeOf() the pattern.`);
  }
  return path.replace(parameter, ":").toLowerCase().split("/").filter(Boolean);
}

/** Whether one address can lie under both mount paths. A part with a parameter counts as fitting anything. */
function overlap(a: string[], b: string[]): boolean {
  return a.slice(0, b.length).every((part, i) => part === b[i] || part.includes(":") || b[i].includes(":"));
}

// ───────── reading the internals ─────────

function stackOf(router: unknown, where: string): unknown[] {
  const stack = (router as { stack?: unknown } | undefined)?.stack;
  if (!Array.isArray(stack)) fail(`${where} has no "stack" list. The internals of the Express router may have changed.`);
  // Express can be told to care about case and closing slashes. The comparisons below assume it does not.
  const { caseSensitive, strict } = router as { caseSensitive?: boolean; strict?: boolean };
  if (caseSensitive || strict) fail(`${where} is case sensitive or strict, which this walker does not support.`);
  return stack as unknown[];
}

function readLayer(value: unknown, where: string): Layer {
  const layer = value as { handle?: Handler; rawPath?: unknown; route?: { stack?: unknown } } | undefined;
  const changed = "The internals of the Express router may have changed.";
  if (typeof layer?.handle !== "function") return fail(`a layer of ${where} has no "handle" function. ${changed}`);
  if (layer.rawPath === undefined) return fail(`a layer of ${where} (${nameOf(layer.handle)}) has no "rawPath". ${changed}`);
  if (!("route" in layer)) return fail(`a layer of ${where} (${nameOf(layer.handle)}) has no "route" field. ${changed}`);
  const paths = (Array.isArray(layer.rawPath) ? layer.rawPath : [layer.rawPath]) as unknown[];
  const readable = paths.filter((p): p is string => typeof p === "string");
  if (paths.length === 0 || readable.length !== paths.length) {
    return fail(`a layer of ${where} (${nameOf(layer.handle)}) has a path that is not text: ${paths.map(String).join(", ") || "none"}.`);
  }
  // Express lets "/" match every address only when it is the whole path, not when it stands in an array.
  if (layer.route === undefined && Array.isArray(layer.rawPath) && readable.includes("/")) {
    return fail(`${where} has a use() with "/" in an array of paths (${readable.join(", ")}). Express then matches "/" only for the bare address; use a separate use() call without a path.`);
  }
  if (layer.route === undefined) return { handle: layer.handle, paths: readable, route: undefined };

  const label = `the route ${readable.join(", ")} in ${where}`;
  const stack = layer.route?.stack;
  if (!Array.isArray(stack)) return fail(`${label} has no "stack" list. ${changed}`);
  if (stack.length === 0) return fail(`${label} has no handlers.`);
  for (const item of stack) {
    if (typeof item?.handle !== "function" || !("method" in item)) return fail(`a handler of ${label} has no "handle" or "method". ${changed}`);
  }
  return { handle: layer.handle, paths: readable, route: layer.route as Layer["route"] };
}

/** Every "METHOD address" according to the documented router.listRoutes(). */
function listed(router: RouterLike, prefix: string): string[] {
  if (typeof router.listRoutes !== "function") return fail(`the router at ${prefix || "/"} has no listRoutes().`);
  return router.listRoutes().flatMap((entry) => {
    const address = join(prefix, String(entry.path));
    return entry.router ? listed(entry.router, address) : withoutImpliedHead(entry.methods ?? []).map((m) => `${m} ${address}`);
  });
}

/** Express answers HEAD wherever it answers GET, and listRoutes() does not tell that apart from router.head(). */
const withoutImpliedHead = (methods: string[]) => methods.filter((m) => m !== "HEAD" || !methods.includes("GET"));

// ───────── the walk ─────────

/**
 * Every route of `app` once, in the order Express tries them, plus the registrations that never run because an
 * earlier route answers their address. Throws one error listing every problem found.
 */
export function collectRoutes(app: unknown): RouteWalk {
  const root = (app as { router?: RouterLike } | undefined)?.router;
  if (!root) fail('the app has no "router".');

  const problems = new Set<string>();
  const unmarked = new Set<unknown>(); // reported once, although a router is walked at each of its mounts
  const used: UsedGuard[] = [];
  const registrations: Registration[] = [];
  const seen: string[] = [];
  const mounts = new Map<string, unknown[]>();

  /** The marks of the router.use() functions registered so far that run for this address. */
  function guardsBefore(method: string, shape: string[]): GuardMeta[] {
    const covers = (path: string[]) => path.length <= shape.length && path.every((part, i) => part === ":" || part === shape[i]);
    return used.filter((guard) => guard.paths.some(covers)).flatMap((guard) => {
      const relative = shape.slice(guard.base.length).join("/");
      const excepted = (guard.meta.kind === "check" ? guard.meta.except ?? [] : []).filter((entry) => {
        const [exceptMethod, exceptPath = ""] = entry.split(" ");
        return (method === exceptMethod || method === "ALL") && shapeOf(exceptPath).join("/") === relative;
      });
      excepted.forEach((entry) => guard.unusedExcept.delete(entry));
      return excepted.length ? [] : [guard.meta];
    });
  }

  /** The mark of a function that must have one. */
  function markOf(fn: Handler, where: string): GuardMeta | undefined {
    const meta = guardOf(fn);
    if (!meta && !unmarked.has(fn)) {
      unmarked.add(fn);
      problems.add(`${where}: ${nameOf(fn)} runs before the handler and has no mark. Wrap it in tagGuard() (kind "helper" if it is not an access rule).`);
    }
    if (meta && meta.kind !== "helper" && fn.length > 3) {
      problems.add(`${where}: ${nameOf(fn)} is marked as a guard but takes 4 arguments, so Express runs it only for errors.`);
    }
    return meta;
  }

  function addRoute(route: { stack: RouteLayer[] }, address: string): void {
    const shape = shapeOf(address);
    const methods = [...new Set(route.stack.map((layer) => layer.method?.toUpperCase() ?? "ALL"))];
    seen.push(...withoutImpliedHead(methods).map((m) => `${m === "ALL" ? "*" : m} ${address}`));

    for (const method of methods) {
      const chain = route.stack.filter((layer) => layer.method === undefined || layer.method.toUpperCase() === method);
      const handlers = chain.map((layer) => layer.handle);
      const where = `${method} ${address}`;
      // route.all(guard).get(handler): nothing answers the other methods, so there is no "ALL" route.
      if (method === "ALL" && methods.length > 1 && handlers.every((fn) => guardOf(fn))) continue;
      const last = handlers[handlers.length - 1];
      if (guardOf(last)) problems.add(`${where}: the last handler (${nameOf(last)}) is a marked guard, so nothing here answers the request.`);

      const own = handlers.slice(0, -1).map((fn) => markOf(fn, where)).filter((meta) => meta !== undefined);
      const all = [...guardsBefore(method, shape), ...own];
      registrations.push({
        route,
        method,
        address,
        guards: all.filter((meta, i) => meta.kind !== "auth" || all.findIndex((m) => m.kind === "auth") === i),
        pattern: new RegExp(`^/${shape.map((part) => part.replace(/[.^$|]/g, "\\$&").replace(/:/g, "[^/]+")).join("/")}$`),
        samples: SAMPLE_VALUES.map((value) => `/${shape.join("/").replace(/:/g, value)}`),
      });
    }
  }

  function walk(router: unknown, prefix: string, isApp: boolean): void {
    const where = isApp ? "the app" : `the router at ${prefix}`;
    for (const value of stackOf(router, where)) {
      const layer = readLayer(value, where);
      const { handle, route } = layer;
      if (route) {
        for (const path of layer.paths) addRoute(route, join(prefix, path));
      } else if (handle.name === "mounted_app") {
        fail(`${where} mounts another Express app at ${layer.paths.join(", ")}. Its routes cannot be read; mount a Router instead.`);
      } else if (Array.isArray(handle.stack) || typeof handle.handle === "function") {
        // Each path is walked as a mount of its own, but Express enters the router only once, by the first path that fits.
        const shapes = layer.paths.map(shapeOf);
        if (shapes.some((a, i) => shapes.slice(i + 1).some((b) => overlap(a, b)))) {
          fail(`${where} mounts one router at overlapping paths ${layer.paths.join(", ")}. Express uses only the first that matches; mount it with separate use() calls.`);
        }
        for (const path of layer.paths) {
          const address = join(prefix, path);
          const inner = stackOf(handle, `the router at ${address}`).map((item) => readLayer(item, `the router at ${address}`));
          if (shapeOf(path).length === 0 && inner.some((item) => !item.route && !Array.isArray(item.handle.stack))) {
            problems.add(`the router mounted without a prefix in ${where} has its own router.use(), which also runs for every router after it. Give it a prefix or put the guard on its routes.`);
          }
          mounts.set(address, [...(mounts.get(address) ?? []), handle]);
          walk(handle, address, false);
        }
      } else {
        // On the app itself unmarked functions are helmet, cors, the rate limiters and static files.
        const meta = isApp && !guardOf(handle) ? undefined : markOf(handle, `router.use() in ${where}`);
        if (!meta) continue;
        const paths = layer.paths.map((path) => shapeOf(join(prefix, path)));
        // "/:from-:to" would cover only some of the values of a later "/:id".
        if (paths.flat().some((part) => part !== ":" && part.includes(":"))) {
          fail(`${where} uses a guard at ${layer.paths.join(", ")}. A guard path may only have plain parts and whole :name parts.`);
        }
        used.push({ meta, paths, base: shapeOf(prefix), where, unusedExcept: new Set(meta.kind === "check" ? meta.except : []) });
      }
    }
  }

  walk(root, "", true);

  if (typeof root!.listRoutes === "function") {
    const expected = listed(root!, "");
    const missing = expected.filter((line) => !seen.includes(line));
    const extra = seen.filter((line) => !expected.includes(line));
    if (expected.length !== seen.length || missing.length || extra.length) {
      fail(`found ${seen.length} routes but listRoutes() gives ${expected.length}. Not found: ${missing.join(", ") || "none"}. Not listed: ${extra.join(", ") || "none"}.`);
    }
  }

  for (const [alias, main] of ALIAS_PREFIXES) {
    const second = mounts.get(alias) ?? [];
    const first = mounts.get(main) ?? [];
    if (second.length && (second.length !== first.length || second.some((router, k) => router !== first[k]))) {
      problems.add(`${alias} is not the same router object as ${main}.`);
    }
  }

  for (const guard of used) {
    for (const entry of guard.unusedExcept) {
      problems.add(`router.use() in ${guard.where}: the exception "${entry}" matches no later route, so the check would be claimed for a route that skips it.`);
    }
  }

  const result = pickNames(registrations, problems);
  if (problems.size) fail(`${problems.size} problem(s):\n- ${[...problems].join("\n- ")}`);
  return result;
}

/** Turns "one entry per address" into "one entry per route" and splits off the ones that never run. */
function pickNames(registrations: Registration[], problems: Set<string>): RouteWalk {
  const answeredBy = new Map<Registration, Registration>();
  registrations.forEach((reg, i) => {
    const earlier = registrations
      .slice(0, i)
      .find((other) => !(other.route === reg.route && other.method === reg.method)
        && (other.method === reg.method || other.method === "ALL")
        && reg.samples.every((sample) => other.pattern.test(sample)));
    if (earlier) answeredBy.set(reg, earlier);
  });

  const groups: Registration[][] = [];
  const byRoute = new Map<object, Map<string, Registration[]>>();
  for (const reg of registrations) {
    const methods = byRoute.get(reg.route) ?? new Map<string, Registration[]>();
    byRoute.set(reg.route, methods);
    const group = methods.get(reg.method);
    if (group) group.push(reg);
    else {
      const created = [reg];
      methods.set(reg.method, created);
      groups.push(created);
    }
  }

  const canName = (reg: Registration) => under(reg.address, "/api") && !ALIAS_PREFIXES.some(([prefix]) => under(reg.address, prefix));
  const describe = (reg: Registration, group: Registration[]): WalkedRoute => {
    const path = reg.address.replace(/^\/api(?=\/|$)/, "") || "/";
    return {
      key: `${reg.method} ${path}`,
      method: reg.method,
      path,
      guards: reg.guards,
      aliases: group.filter((other) => other !== reg).map((other) => other.address),
    };
  };

  const position = new Map(registrations.map((reg, i) => [reg, i]));
  const named: { reg: Registration; route: WalkedRoute }[] = [];
  const dead: { reg: Registration; route: WalkedRoute }[] = [];
  for (const group of groups) {
    const live = group.filter((reg) => !answeredBy.has(reg));
    const first = group.find(canName) ?? group[0];
    if (answeredBy.has(first)) dead.push({ reg: first, route: describe(first, group) });
    if (live.length === 0) continue;

    const primary = live.find(canName);
    if (!primary) {
      problems.add(`${live[0].method} ${live.map((reg) => reg.address).join(", ")}: not reachable under a main /api address (${ALIAS_PREFIXES.map(([alias]) => alias).join(" and ")} are only second names).`);
      continue;
    }
    const other = live.find((reg) => JSON.stringify(reg.guards) !== JSON.stringify(primary.guards));
    if (other) {
      problems.add(`${primary.method} ${primary.address} and ${other.address} are the same route but have different guards: ${JSON.stringify(primary.guards)} and ${JSON.stringify(other.guards)}.`);
    }
    named.push({ reg: primary, route: describe(primary, live) });
  }

  const inOrder = (a: { reg: Registration }, b: { reg: Registration }) => position.get(a.reg)! - position.get(b.reg)!;
  const nameOfRoute = (reg: Registration) => {
    const owner = named.find(({ reg: r }) => r.route === reg.route && r.method === reg.method);
    return owner?.route.key ?? `${reg.method} ${reg.address}`;
  };
  return {
    routes: named.sort(inOrder).map(({ route }) => route),
    shadowed: dead.sort(inOrder).map(({ reg, route }) => ({ ...route, shadowedBy: nameOfRoute(answeredBy.get(reg)!) })),
  };
}

// ───────── printing ─────────

/**
 * The line of the route access table for `route`, to paste and then review. `why: ""` marks a line that needs a
 * reason: public and signed-in routes, and writes that need nothing more than ".view" permissions.
 */
export function tableLine(route: WalkedRoute): string {
  const needs = new Set<string>();
  let onlyView = true;
  for (const meta of route.guards) {
    if (meta.kind === "check") {
      needs.add(`{ check: ${JSON.stringify(meta.name)} }`);
      onlyView = false;
    } else if (meta.kind === "permission") {
      const keys = meta.anyOf.map((key) => JSON.stringify(key));
      needs.add(keys.length === 1 ? keys[0] : `{ any: [${keys.join(", ")}] }`);
      if (!meta.anyOf.every((key) => key.endsWith(".view"))) onlyView = false;
    }
  }
  const signedIn = route.guards.some((meta) => meta.kind === "auth");
  if (needs.size && !signedIn) return fail(`${route.key} has access rules but no sign-in guard, which the table cannot say.`);

  const key = JSON.stringify(route.key);
  if (!needs.size) return `${key}: { access: "${signedIn ? "signed-in" : "public"}", why: "" },`;
  const why = onlyView && route.method !== "GET" && route.method !== "HEAD" ? ', why: ""' : "";
  return `${key}: { needs: [${[...needs].join(", ")}]${why} },`;
}
