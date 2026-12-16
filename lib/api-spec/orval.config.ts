import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "orval";

const specPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "openapi.yaml");

/**
 * openapi.yaml is the source of truth for the HTTP API. Everything under lib/api-zod/src/generated and
 * lib/api-client-react/src/generated is produced from it: change the spec, then run `npm run codegen`
 * (here, or `npm run codegen --workspace=@workspace/api-spec` from the repo root). Never edit generated files by hand.
 * The server serves every route under /api and, as an alias, under /api/v1.
 *
 *  - lib/api-client-react/src/generated: typed React Query hooks + types, calling ../custom-fetch.ts
 *  - lib/api-zod/src/generated:           zod schemas the API server uses to validate requests
 */
export default defineConfig({
  "api-client-react": {
    input: { target: specPath },
    output: {
      workspace: "../api-client-react/src",
      target: "generated/api.ts",
      client: "react-query",
      mode: "split",
      baseUrl: "/api",
      override: {
        mutator: { path: "./custom-fetch.ts", name: "customFetch" },
        // Hooks resolve to the plain body type (Promise<Client[]>), not a { data, status, headers } wrapper.
        fetch: { includeHttpResponseReturnType: false },
      },
    },
  },
  zod: {
    input: { target: specPath },
    output: {
      workspace: "../api-zod/src",
      target: "generated/api.ts",
      client: "zod",
      mode: "single",
      override: {
        zod: {
          // Query strings arrive as text: let numbers and booleans be coerced from it.
          coerce: { query: ["boolean", "number", "string"], param: ["number"] },
        },
      },
    },
  },
});
