// DB-free subset (unit, frontend). `npm run test:unit`: no Postgres is started.
import { defineConfig } from "vitest/config";
import base from "./vitest.config";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    globalSetup: [],
    // Replace (not merge) the include list so no DB-backed test file can match.
    include: ["tests/unit/**/*.test.{ts,tsx}", "tests/frontend/**/*.test.tsx"],
  },
});
