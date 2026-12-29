// The route walker on small made-up Express apps. The real app is checked in route-access.test.ts.
import { describe, expect, it } from "vitest";
import express, { Router, type RequestHandler } from "express";
import request from "supertest";
import { tagGuard, type GuardMeta } from "../../artifacts/api-server/src/middleware/guardMeta";
import { collectRoutes, tableLine } from "../helpers/route-walker";

const pass = (meta: GuardMeta) => tagGuard<RequestHandler>((_req, _res, next) => next(), meta);
const answer: RequestHandler = (_req, res) => {
  res.json({ ok: true });
};
const auth = () => pass({ kind: "auth" });
const may = (...anyOf: ("clients.view" | "clients.edit" | "tasks.view")[]) => pass({ kind: "permission", anyOf });
const root = () => pass({ kind: "check", name: "root" });
const helper = () => pass({ kind: "helper", name: "body" });

/** An app with one API router at /api, filled in by `build`. */
function appWith(build: (api: Router) => void) {
  const app = express();
  const api = Router();
  build(api);
  app.use("/api", api);
  return app;
}

const lines = (app: unknown) => collectRoutes(app).routes.map(tableLine);
const guardsOf = (app: unknown, key: string) => {
  const route = collectRoutes(app).routes.find((r) => r.key === key);
  if (!route) throw new Error(`${key} was not found`);
  return route.guards;
};
const names = (guards: GuardMeta[]) =>
  guards.map((g) => (g.kind === "permission" ? g.anyOf.join("|") : g.kind === "auth" ? "auth" : g.name));

describe("collectRoutes: guards", () => {
  it("gives the method, the path without /api and the guards in the order they run", () => {
    const app = appWith((api) => {
      api.use(auth());
      const clients = Router();
      clients.use(may("clients.view"));
      clients.patch("/:id", helper(), root(), answer);
      api.use("/clients", clients);
    });
    expect(collectRoutes(app)).toEqual({
      routes: [{
        key: "PATCH /clients/:id",
        method: "PATCH",
        path: "/clients/:id",
        guards: [
          { kind: "auth" },
          { kind: "permission", anyOf: ["clients.view"] },
          { kind: "helper", name: "body" },
          { kind: "check", name: "root" },
        ],
        aliases: [],
      }],
      shadowed: [],
    });
  });

  it("shows a missing guard and a weaker guard", () => {
    const app = appWith((api) => {
      api.use(auth());
      api.patch("/a", may("clients.edit"), answer);
      api.patch("/b", may("clients.view"), answer);
      api.patch("/c", answer);
    });
    expect(lines(app)).toEqual([
      '"PATCH /a": { needs: ["clients.edit"] },',
      '"PATCH /b": { needs: ["clients.view"], why: "" },',
      '"PATCH /c": { access: "signed-in", why: "" },',
    ]);
  });

  it("does not count a guard registered after the route", () => {
    const app = appWith((api) => {
      api.get("/early", answer);
      api.use(auth());
      const inner = Router();
      inner.get("/one", answer);
      inner.use(root());
      inner.get("/two", answer);
      api.use("/x", inner);
    });
    expect(names(guardsOf(app, "GET /early"))).toEqual([]);
    expect(names(guardsOf(app, "GET /x/one"))).toEqual(["auth"]);
    expect(names(guardsOf(app, "GET /x/two"))).toEqual(["auth", "root"]);
  });

  it("lists a repeated auth guard once and keeps the rest", () => {
    const app = appWith((api) => {
      api.use(auth());
      api.get("/me", auth(), root(), answer);
    });
    expect(names(guardsOf(app, "GET /me"))).toEqual(["auth", "root"]);
  });

  it("skips a check for the routes in `except` only", () => {
    const app = appWith((api) => {
      const meetings = Router();
      meetings.use(pass({ kind: "check", name: "meetingsSection", except: ["GET /:id"] }));
      meetings.get("/", answer);
      meetings.get("/:meetingId", answer);
      meetings.patch("/:id", answer);
      meetings.get("/:id/notes", answer);
      api.use("/meetings", meetings);
    });
    expect(collectRoutes(app).routes.map((r) => [r.key, r.guards.length])).toEqual([
      ["GET /meetings", 1],
      ["GET /meetings/:meetingId", 0],
      ["PATCH /meetings/:id", 1],
      ["GET /meetings/:id/notes", 1],
    ]);
  });

  it("throws when an exception matches no route", () => {
    const app = appWith((api) => {
      const meetings = Router();
      meetings.use(pass({ kind: "check", name: "meetingsSection", except: ["GET /one/:id"] }));
      meetings.get("/:id", answer);
      api.use("/meetings", meetings);
    });
    expect(() => collectRoutes(app)).toThrow(/the exception "GET \/one\/:id" matches no later route/);
  });

  it("counts a guard with a path only for the routes that lie fully under it", () => {
    const app = appWith((api) => {
      api.use("/team/:id", root());
      api.use("/admin", may("clients.edit"));
      api.get("/Admin/x", answer);
      api.get("/administrator", answer);
      api.get("/:section/x", answer);
      api.get("/team", answer);
      api.get("/team/:userId/pay", answer);
    });
    expect(collectRoutes(app).routes.map((r) => [r.key, names(r.guards)])).toEqual([
      ["GET /Admin/x", ["clients.edit"]],
      ["GET /administrator", []],
      ["GET /:section/x", []],
      ["GET /team", []],
      ["GET /team/:userId/pay", ["root"]],
    ]);
  });

  it("counts the router.use() of an earlier router at the same prefix, because the request passes through it", async () => {
    const stop = tagGuard<RequestHandler>((_req, res) => {
      res.sendStatus(403);
    }, { kind: "check", name: "root" });
    const app = appWith((api) => {
      const first = Router();
      first.use(stop);
      const second = Router();
      second.get("/contacts", answer);
      api.use("/leads", first);
      api.use("/leads", second);
    });
    expect((await request(app).get("/api/leads/contacts")).status).toBe(403);
    expect(names(guardsOf(app, "GET /leads/contacts"))).toEqual(["root"]);
  });

  it("ignores unmarked app-level middleware but counts a marked one", () => {
    const app = express();
    app.use(express.json());
    const api = Router();
    api.get("/x", answer);
    app.use("/api", answer, auth(), api);
    expect(names(guardsOf(app, "GET /x"))).toEqual(["auth"]);
  });
});

describe("collectRoutes: names", () => {
  it("names a nested router with array paths by the first path and lists the others as aliases", () => {
    const app = appWith((api) => {
      const outer = Router();
      const inner = Router();
      inner.post(["/start", "/begin"], may("tasks.view"), answer);
      outer.use(["/breaks", "/pauses"], inner);
      api.use("/time", outer);
    });
    const { routes } = collectRoutes(app);
    expect(routes.map((r) => r.key)).toEqual(["POST /time/breaks/start"]);
    expect(routes[0].aliases).toEqual(["/api/time/breaks/begin", "/api/time/pauses/start", "/api/time/pauses/begin"]);
  });

  it("keeps the methods of one route() apart", () => {
    const app = appWith((api) => {
      api.route("/x").get(may("clients.view"), answer).post(may("clients.edit"), helper(), answer);
      api.route("/y").all(auth()).get(answer).delete(root(), answer);
    });
    expect(collectRoutes(app).routes.map((r) => [r.key, names(r.guards)])).toEqual([
      ["GET /x", ["clients.view"]],
      ["POST /x", ["clients.edit", "body"]],
      ["GET /y", ["auth"]],
      ["DELETE /y", ["auth", "root"]],
    ]);
  });

  it('lists router.all() as "ALL"', () => {
    const app = appWith((api) => api.all("/x", root(), answer));
    expect(collectRoutes(app).routes.map((r) => r.key)).toEqual(["ALL /x"]);
  });

  it("lists a router mounted under two prefixes once, under the first", () => {
    const app = appWith((api) => {
      const posts = Router();
      posts.get("/:id", may("clients.view"), answer);
      api.use("/posts", posts);
      api.use("/articles", posts);
    });
    const { routes, shadowed } = collectRoutes(app);
    expect(routes.map((r) => [r.key, r.aliases])).toEqual([["GET /posts/:id", ["/api/articles/:id"]]]);
    expect(shadowed).toEqual([]);
  });

  it("prefers /api to /api/v1 and /content-posts to /content, whatever comes first", () => {
    const app = express();
    app.get(["/health", "/api/v1/health", "/api/health"], answer);
    const shared = Router();
    shared.get("/calendar", answer);
    app.use(["/public", "/api/public"], shared);
    const api = Router();
    const content = Router();
    content.get("/", answer);
    api.use("/content", content);
    api.use("/content-posts", content);
    app.use("/api/v1", api);
    app.use("/api", api);
    expect(collectRoutes(app).routes.map((r) => [r.key, r.aliases])).toEqual([
      ["GET /health", ["/health", "/api/v1/health"]],
      ["GET /public/calendar", ["/public/calendar"]],
      ["GET /content-posts", ["/api/v1/content", "/api/v1/content-posts", "/api/content"]],
    ]);
  });

  it("throws when /api/v1 or /content is a different router", () => {
    const v1 = Router();
    v1.get("/x", answer);
    const other = appWith((api) => api.get("/x", answer));
    other.use("/api/v1", v1);
    expect(() => collectRoutes(other)).toThrow("/api/v1 is not the same router object as /api.");

    const content = appWith((api) => {
      api.use("/content-posts", Router().get("/x", answer));
      api.use("/content", Router());
    });
    expect(() => collectRoutes(content)).toThrow("/api/content is not the same router object as /api/content-posts.");
  });

  it("throws when a route has no /api address", () => {
    const app = express();
    app.get("/metrics", answer);
    expect(() => collectRoutes(app)).toThrow(/GET \/metrics: not reachable under a main \/api address/);
  });

  it("throws when two addresses of one route have different guards", () => {
    const mounts = appWith((api) => {
      const posts = Router();
      posts.get("/", answer);
      api.use("/posts", posts);
      api.use("/articles", root());
      api.use("/articles", posts);
    });
    expect(() => collectRoutes(mounts)).toThrow(/GET \/api\/posts and \/api\/articles are the same route but have different guards/);
    const paths = appWith((api) => {
      api.use("/a", root());
      api.get(["/a", "/b"], answer);
    });
    expect(() => collectRoutes(paths)).toThrow(/GET \/api\/a and \/api\/b are the same route but have different guards/);
  });
});

describe("collectRoutes: shadowed routes", () => {
  it("reports the second registration of a method and path", () => {
    const app = appWith((api) => {
      api.get("/files/:name", root(), answer);
      api.post("/files/:name", answer);
      const files = Router();
      files.get("/:filename", answer);
      api.use("/files", files);
    });
    const { routes, shadowed } = collectRoutes(app);
    expect(routes.map((r) => r.key)).toEqual(["GET /files/:name", "POST /files/:name"]);
    expect(shadowed).toEqual([
      { key: "GET /files/:filename", method: "GET", path: "/files/:filename", guards: [], aliases: [], shadowedBy: "GET /files/:name" },
    ]);
  });

  it("reports a route behind an earlier parameter route, but not one in front of it", async () => {
    const app = appWith((api) => {
      api.get("/x/first", answer);
      api.get("/x/:id", (req, res) => {
        res.json({ id: req.params.id });
      });
      api.get("/x/stats", root(), answer);
      api.get("/x/:id/stats", answer);
    });
    expect((await request(app).get("/api/x/stats")).body).toEqual({ id: "stats" });
    const { routes, shadowed } = collectRoutes(app);
    expect(routes.map((r) => r.key)).toEqual(["GET /x/first", "GET /x/:id", "GET /x/:id/stats"]);
    expect(shadowed.map((r) => [r.key, r.shadowedBy])).toEqual([["GET /x/stats", "GET /x/:id"]]);
  });

  it("reports a route behind router.all()", () => {
    const app = appWith((api) => {
      api.all("/x", answer);
      api.get("/x", answer);
    });
    expect(collectRoutes(app).shadowed.map((r) => [r.key, r.shadowedBy])).toEqual([["GET /x", "ALL /x"]]);
  });

  it("does not take a path that only fits a UUID for a match of every value", () => {
    const app = appWith((api) => {
      api.get("/:from-:to", answer);
      api.get("/:id", root(), answer);
    });
    expect(collectRoutes(app)).toMatchObject({ routes: [{ key: "GET /:from-:to" }, { key: "GET /:id" }], shadowed: [] });
  });

  it("still lists a route that is reachable at its second path only", () => {
    const app = appWith((api) => {
      api.get("/a", answer);
      api.get(["/a", "/b"], answer);
    });
    const { routes, shadowed } = collectRoutes(app);
    expect(routes.map((r) => r.key)).toEqual(["GET /a", "GET /b"]);
    expect(shadowed.map((r) => r.key)).toEqual(["GET /a"]);
  });
});

describe("collectRoutes throws instead of returning less", () => {
  it("for an unmarked handler before the last one, naming every such function at once", () => {
    const app = appWith((api) => {
      api.get("/x", auth(), function newGuard(_req, _res, next) {
        next();
      }, answer);
      api.get("/y", (_req, _res, next) => next(), answer);
    });
    expect(() => collectRoutes(app)).toThrow(/GET \/api\/x: "newGuard" runs before the handler and has no mark[^]*GET \/api\/y: an unnamed function/);
  });

  it("for an unmarked router.use()", () => {
    const app = appWith((api) => {
      api.use(function gate(_req, _res, next) {
        next();
      });
      api.get("/x", answer);
    });
    expect(() => collectRoutes(app)).toThrow(/router\.use\(\) in the router at \/api: "gate" runs before the handler and has no mark/);
  });

  it("for a router without a prefix that has its own router.use(), even a marked one", () => {
    const build = (prefix: string) => appWith((api) => {
      const leaky = Router();
      leaky.use(root());
      leaky.get("/x", answer);
      api.use(prefix, leaky);
      api.get("/later", answer);
    });
    expect(() => collectRoutes(build("/"))).toThrow(/the router mounted without a prefix in the router at \/api has its own router\.use\(\)/);
    expect(names(guardsOf(build("/leaky"), "GET /later"))).toEqual([]);
  });

  it("accepts a router without a prefix that has only routes", () => {
    const app = appWith((api) => {
      api.use(Router().get("/x", answer));
    });
    expect(collectRoutes(app).routes.map((r) => r.key)).toEqual(["GET /x"]);
  });

  it("for a route that ends in a guard", () => {
    const app = appWith((api) => api.get("/x", root()));
    expect(() => collectRoutes(app)).toThrow(/GET \/api\/x: the last handler \(an unnamed function\) is a marked guard/);
  });

  it("for a guard with four arguments, which Express runs only for errors", () => {
    const app = appWith((api) => {
      api.use(tagGuard((_err: unknown, _req: unknown, _res: unknown, next: () => void) => next(), { kind: "auth" }) as never);
      api.get("/x", answer);
    });
    expect(() => collectRoutes(app)).toThrow(/takes 4 arguments/);
  });

  it("for paths it cannot compare", () => {
    expect(() => collectRoutes(appWith((api) => api.get(/^\/x/, answer)))).toThrow(/a path that is not text/);
    expect(() => collectRoutes(appWith((api) => api.get("/files/*rest", answer)))).toThrow(/"\/api\/files\/\*rest" uses a pattern/);
    expect(() => collectRoutes(appWith((api) => api.use("/:from-:to", root())))).toThrow(/A guard path may only have/);
  });

  it("for a router mounted on an array of overlapping paths, because Express uses only the first that matches", async () => {
    const guard = tagGuard<RequestHandler>((_req, res) => {
      res.sendStatus(403);
    }, { kind: "check", name: "root" });
    const build = (mount: (api: Router, inner: Router) => void) => appWith((api) => {
      const inner = Router();
      inner.use("/:id", guard);
      inner.get("/zzz", answer);
      mount(api, inner);
      api.get("/a/:id", answer);
    });
    const array = build((api, inner) => api.use(["/a/:x", "/a"], inner));
    expect((await request(array).get("/api/a/1")).status).toBe(200); // the guard does not run
    expect(() => collectRoutes(array)).toThrow("the router at /api mounts one router at overlapping paths /a/:x, /a.");

    // Two use() calls are two mounts for Express as well.
    const separate = build((api, inner) => api.use("/a/:x", inner).use("/a", inner));
    expect((await request(separate).get("/api/a/1")).status).toBe(403);
    expect(names(guardsOf(separate, "GET /a/:id"))).toEqual(["root"]);

    const mountAt = (...paths: string[]) => () => collectRoutes(appWith((api) => api.use(paths, Router().get("/x", answer))));
    for (const paths of [["/a", "/a/b"], ["", "/b"], ["/a", "/A"], ["/b", "/:x/c"], ["/a", "/b", "/a/c"]]) {
      expect(mountAt(...paths), paths.join(", ")).toThrow(/overlapping paths/);
    }
    for (const paths of [["/a", "/ab"], ["/a/:x", "/b/:x"], ["/:x/a", "/:x/b"]]) {
      expect(mountAt(...paths), paths.join(", ")).not.toThrow();
    }
  });

  it('for a use() with "/" in an array of paths, because Express then matches it only for the bare address', async () => {
    const stop = tagGuard<RequestHandler>((_req, res) => {
      res.sendStatus(403);
    }, { kind: "check", name: "root" });
    const statusAndWalk = async (mount: (api: Router) => void) => {
      const app = appWith((api) => {
        mount(api);
        api.get("/x", answer);
      });
      return { status: (await request(app).get("/api/x")).status, walk: () => collectRoutes(app) };
    };
    for (const paths of [["/"], ["/a", "/"], ["/", "/a"]]) {
      const { status, walk } = await statusAndWalk((api) => api.use(paths, stop));
      expect(status, paths.join(", ")).toBe(200); // the guard does not run
      expect(walk, paths.join(", ")).toThrow(/"\/" in an array of paths/);
    }
    const inner = Router().get("/y", answer);
    const mounted = appWith((api) => api.use(["/"], inner));
    expect((await request(mounted).get("/api/y")).status).toBe(404);
    expect(() => collectRoutes(mounted)).toThrow(/"\/" in an array of paths/);

    // "/" on its own and an empty path match every address, and a route may list "/" among its paths.
    for (const path of ["/", "", [""]]) {
      const { status, walk } = await statusAndWalk((api) => api.use(path, stop));
      expect(status).toBe(403);
      expect(names(walk().routes[0].guards)).toEqual(["root"]);
    }
    const route = appWith((api) => api.get(["/", "/list"], answer));
    expect(collectRoutes(route).routes.map((r) => r.aliases)).toEqual([["/api/list"]]);
  });

  it("for a second Express app, a route without handlers and a case sensitive router", () => {
    const outer = express();
    outer.use("/api", appWith((api) => api.get("/x", answer)));
    expect(() => collectRoutes(outer)).toThrow(/the app mounts another Express app at \/api/);
    expect(() => collectRoutes(appWith((api) => void api.route("/x")))).toThrow(/the route \/x in the router at \/api has no handlers/);

    const app = express();
    app.use("/api", Router({ caseSensitive: true }));
    expect(() => collectRoutes(app)).toThrow(/the router at \/api is case sensitive or strict/);
  });

  it("when listRoutes() disagrees with the walk", () => {
    const app = appWith((api) => {
      api.get("/x", answer);
      const documented = api as unknown as { listRoutes: () => object[] }; // not in @types/express yet
      const honest = documented.listRoutes.bind(api);
      documented.listRoutes = () => [...honest(), { path: "/hidden", methods: ["POST"], router: undefined }];
    });
    expect(() => collectRoutes(app)).toThrow(/found 1 routes but listRoutes\(\) gives 2\. Not found: POST \/api\/hidden\. Not listed: none\./);
  });

  it("when the internals it reads are missing", () => {
    const handle = () => undefined;
    const layer = { handle, rawPath: "/api/x", route: { stack: [{ handle, method: "get" }] } };
    const fake = (...stack: unknown[]) => ({ router: { stack } });
    expect(collectRoutes(fake(layer)).routes.map((r) => r.key)).toEqual(["GET /x"]);

    expect(() => collectRoutes({})).toThrow('Route walker: the app has no "router".');
    expect(() => collectRoutes({ router: {} })).toThrow('Route walker: the app has no "stack" list.');
    expect(() => collectRoutes(fake({ ...layer, rawPath: undefined }))).toThrow(/a layer of the app \("handle"\) has no "rawPath"/);
    expect(() => collectRoutes(fake({ handle, rawPath: "/" }))).toThrow(/has no "route" field/);
    expect(() => collectRoutes(fake({ rawPath: "/", route: undefined }))).toThrow(/has no "handle" function/);
    expect(() => collectRoutes(fake({ ...layer, route: {} }))).toThrow(/the route \/api\/x in the app has no "stack" list/);
    expect(() => collectRoutes(fake({ ...layer, route: { stack: [{ handle }] } }))).toThrow(/has no "handle" or "method"/);
    const routerWithoutStack = Object.assign(() => undefined, { handle });
    expect(() => collectRoutes(fake({ handle: routerWithoutStack, rawPath: "/api", route: undefined }))).toThrow(/the router at \/api has no "stack" list/);
  });
});

describe("tableLine", () => {
  const line = (method: string, ...guards: GuardMeta[]) => tableLine({ key: `${method} /x`, method, path: "/x", guards, aliases: [] });
  const signedIn: GuardMeta = { kind: "auth" };
  const view: GuardMeta = { kind: "permission", anyOf: ["clients.view"] };
  const check: GuardMeta = { kind: "check", name: "payrollManager" };

  it("prints every kind of need and leaves out helpers and repeats", () => {
    expect(line("GET", signedIn, view, view, { kind: "helper", name: "body" })).toBe('"GET /x": { needs: ["clients.view"] },');
    expect(line("GET", signedIn, { kind: "permission", anyOf: ["clients.view", "tasks.view"] }))
      .toBe('"GET /x": { needs: [{ any: ["clients.view", "tasks.view"] }] },');
    expect(line("POST", signedIn, view, check)).toBe('"POST /x": { needs: ["clients.view", { check: "payrollManager" }] },');
  });

  it("asks for a reason where the table needs one", () => {
    expect(line("GET")).toBe('"GET /x": { access: "public", why: "" },');
    expect(line("GET", signedIn)).toBe('"GET /x": { access: "signed-in", why: "" },');
    expect(line("POST", signedIn, view)).toBe('"POST /x": { needs: ["clients.view"], why: "" },');
  });

  it("refuses a route with rules but no sign-in", () => {
    expect(() => line("GET", view)).toThrow("GET /x has access rules but no sign-in guard");
  });
});
