import router from "../index";

/**
 * API v1 Router
 * `/api/v1/*` is an alias of `/api/*`: the same router object, identical behaviour (documented in openapi.yaml).
 * Health probes (`/healthz`, `/health`, `/readyz`) are answered once, in app.ts, for both prefixes.
 */
export default router;
