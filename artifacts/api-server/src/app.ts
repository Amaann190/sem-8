import express, { type Express } from "express";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import path from "path";
import fs from "fs";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import cookieParser from "cookie-parser";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import router from "./routes";
import v1Router from "./routes/v1";
import { logger, accessLogger } from "./lib/logger";
import publicRouter from "./routes/publicCalendar";
import { createError, errorHandler, errorShape, maskPublicTokens, UNSAVABLE_CHARACTER } from "./middleware/errorHandler";
import { isDraining } from "./lib/shutdown";
import { serveUploadedFile } from "./routes/uploads";

const app: Express = express();

app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        "default-src": ["'self'"],
        "script-src": ["'self'"],
        // Inline styles are used by the UI library; Google Fonts is still linked from index.html.
        "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        "font-src": ["'self'", "data:", "https://fonts.gstatic.com"],
        "img-src": ["'self'", "data:", "blob:", "https:"],
        "media-src": ["'self'", "blob:", "https:"],
        "connect-src": ["'self'"],
        "frame-src": ["https://www.youtube.com", "https://player.vimeo.com", "https://drive.google.com"],
        "object-src": ["'none'"],
        "base-uri": ["'self'"],
        "frame-ancestors": ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: "no-referrer" },
  })
);

app.use(
  pinoHttp({
    logger: accessLogger,
    autoLogging: {
      ignore: (req) => {
        const url = req.url || "";
        return (
          url.startsWith("/api/uploads") ||
          url.startsWith("/api/v1/uploads") ||
          url.startsWith("/public") ||
          url.startsWith("/health") ||
          url.startsWith("/readyz") ||
          url.startsWith("/api/readyz") ||
          url.startsWith("/api/v1/readyz") ||
          url === "/healthz" ||
          url === "/favicon.ico"
        );
      },
    },
    customProps: (req: any) => {
      return {
        userId: req.userId || req.user?.id || undefined,
        ip: req.ip || req.headers["x-forwarded-for"] || undefined,
      };
    },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: maskPublicTokens(req.url?.split("?")[0] ?? ""),
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// Unrestricted Health Checks for Orchestrators & Monitoring
app.get(["/healthz", "/health", "/api/health", "/api/healthz", "/api/v1/health", "/api/v1/healthz"], (_req, res) => {
  res.json({ status: "ok" });
});

// Readiness: public, runs `select 1` against the database. 200 when it answers, 503 otherwise and while shutting down.
// /api/health stays a cheap liveness probe that never touches the database.
app.get(["/readyz", "/api/readyz", "/api/v1/readyz"], async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (isDraining()) {
    res.status(503).json({ status: "draining" });
    return;
  }
  try {
    await Promise.race([
      db.execute(sql`select 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error("database check timed out")), 3000).unref?.()),
    ]);
    res.json({ status: "ready" });
  } catch (err) {
    logger.error({ err }, "Readiness check failed");
    res.status(503).json({ status: "unavailable" });
  }
});

const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, "").toLowerCase())
    .filter(Boolean),
);

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Exact-origin matching. An origin is allowed only if it appears in ALLOWED_ORIGINS, or (outside
 * production) its hostname is exactly localhost / 127.0.0.1. Substring matching is never used,
 * so "localhost.evil.com" and "evil.vercel.app" are rejected. In production an empty
 * ALLOWED_ORIGINS means "same-origin only".
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (allowedOrigins.has(parsed.origin.toLowerCase())) return true;
  if (process.env.NODE_ENV !== "production" && LOCAL_HOSTNAMES.has(parsed.hostname)) return true;
  return false;
}

// Credentials (the refresh cookie) are only ever allowed for origins that pass the exact check.
// Disallowed origins simply get no CORS headers, so the browser blocks the cross-origin read.
app.use(
  cors((req, callback) => {
    const origin = req.headers.origin as string | undefined;
    const allowed = isAllowedOrigin(origin);
    callback(null, {
      origin: allowed,
      credentials: allowed,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Accept"],
    });
  }),
);
app.use(cookieParser());
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || "2mb" }));
app.use(express.urlencoded({ extended: true }));
// Every 4xx/5xx JSON body leaves the API as { error: { code, message, details? }, message, code } (middleware/errorHandler.ts).
app.use(errorShape);

/** True when a parsed body holds a NUL character in any text or key. A loop, so a deeply nested body cannot overflow the stack. */
function hasNul(body: unknown): boolean {
  const pending: unknown[] = [body];
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string") {
      if (value.includes("\0")) return true;
    } else if (Array.isArray(value)) {
      // Numbers and the like are skipped: this runs before every rate limit, and a 2 MB body can hold a million of them.
      for (const inner of value) if (typeof inner === "string" || (inner && typeof inner === "object")) pending.push(inner);
    } else if (value && typeof value === "object") {
      for (const key in value) {
        if (key.includes("\0")) return true;
        pending.push((value as Record<string, unknown>)[key]);
      }
    }
  }
  return false;
}

// Postgres cannot store a NUL character. Refused here for every route, also those that catch their own database errors.
app.use((req, _res, next) => {
  if (!/%00/.test(req.url) && !hasNul(req.body)) return next();
  next(createError(UNSAVABLE_CHARACTER.message, UNSAVABLE_CHARACTER.status, UNSAVABLE_CHARACTER.code));
});

const uploadsDir = process.env.UPLOADS_DIR || (process.env.VERCEL ? "/tmp/uploads" : path.resolve(process.cwd(), "uploads"));
try {
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
} catch (_) {}
// Uploads are served only through serveUploadedFile, which adds nosniff, a sandbox CSP and
// Content-Disposition: attachment for anything that is not a raster image, pdf, audio or video.
app.get(["/api/uploads/:filename", "/api/v1/uploads/:filename"], serveUploadedFile);

const rateLimitWindowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS || "900000", 10);

const authMessage = { error: "Too many authentication requests, please try again later." };

// Login: failed attempts are counted per IP + email (so shared NAT users do not lock each other out),
// with a looser per-IP backstop against credential stuffing across many emails.
const loginEmailLimiter = rateLimit({
  windowMs: rateLimitWindowMs,
  max: parseInt(process.env.AUTH_RATE_LIMIT_MAX || "10", 10),
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 200) : "";
    return `${ipKeyGenerator(req.ip || "")}|${email}`;
  },
  message: authMessage,
  validate: { trustProxy: false },
});

const loginIpLimiter = rateLimit({
  windowMs: rateLimitWindowMs,
  max: parseInt(process.env.AUTH_RATE_LIMIT_IP_MAX || "100", 10),
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: authMessage,
  validate: { trustProxy: false },
});

// register and change-password: a small per-IP budget.
const authLimiter = rateLimit({
  windowMs: rateLimitWindowMs,
  max: parseInt(process.env.AUTH_SENSITIVE_RATE_LIMIT_MAX || "20", 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: authMessage,
  validate: { trustProxy: false },
});

const apiLimiter = rateLimit({
  windowMs: rateLimitWindowMs,
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || "2000", 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many API requests, please try again later." },
  validate: { trustProxy: false },
});

const publicLimiter = rateLimit({
  windowMs: rateLimitWindowMs,
  max: parseInt(process.env.PUBLIC_RATE_LIMIT_MAX || "300", 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many public requests, please try again later." },
  validate: { trustProxy: false },
});

app.use(["/public", "/api/public"], publicLimiter, publicRouter);
app.use(["/api/auth/login", "/api/v1/auth/login"], loginEmailLimiter, loginIpLimiter);
app.use(
  ["/api/auth/register", "/api/v1/auth/register", "/api/auth/change-password", "/api/v1/auth/change-password", "/api/change-password", "/api/v1/change-password"],
  authLimiter,
);
app.use("/api/v1", apiLimiter, v1Router);
app.use("/api", apiLimiter, router);

const getPublicDir = () => {
  const possiblePaths = [
    path.resolve(process.cwd(), "dist/public"),
    path.resolve(process.cwd(), "dist"),
    path.resolve(__dirname, "public"),
    path.resolve(__dirname, "dist"),
    path.resolve(__dirname, "dist/public"),
    path.resolve(__dirname, "../../agency-os/dist"),
    path.resolve(__dirname, "../../agency-os/dist/public"),
    path.resolve(process.cwd(), "artifacts/agency-os/dist"),
    path.resolve(process.cwd(), "artifacts/agency-os/dist/public"),
  ];
  return possiblePaths.find((p) => fs.existsSync(p));
};

app.use((req, res, next) => {
  if (req.path.startsWith("/api")) return next();
  const dir = getPublicDir();
  if (dir) {
    return express.static(dir)(req, res, next);
  }
  next();
});

app.use("/public", (req, res, next) => {
  const dir = getPublicDir();
  if (dir) {
    return express.static(dir)(req, res, next);
  }
  next();
});

app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  if (req.path.startsWith("/api") || req.path.startsWith("/public/calendar")) {
    return next();
  }
  const dir = getPublicDir();
  if (dir) {
    const indexPath = path.resolve(dir, "index.html");
    if (fs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }
  }
  next();
});

// Unknown API addresses answer in the API's JSON error shape, never Express's HTML "Cannot GET" page.
app.use(["/api", "/public/calendar"], (req, res) => {
  res.status(404).json({ error: { code: "NOT_FOUND", message: `No API route for ${req.method} ${req.baseUrl}${req.path}` } });
});

app.use(errorHandler);

export default app;
