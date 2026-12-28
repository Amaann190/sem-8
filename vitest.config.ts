import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    testTimeout: 90000,
    hookTimeout: 90000, // some hooks create and drop whole databases, which is slow on a busy machine
    fileParallelism: false,
    globalSetup: ["./tests/setup/global-setup.ts"],
    setupFiles: ["./tests/setup/setup-env.ts"],
    include: [
      "tests/**/*.test.ts",
      "tests/**/*.test.tsx",
      "artifacts/**/*.test.ts",
      "artifacts/**/*.test.tsx",
      "lib/**/*.test.ts"
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: [
        "artifacts/api-server/src/**/*.ts",
        "artifacts/agency-os/src/**/*.ts",
        "artifacts/agency-os/src/**/*.tsx",
        "lib/db/src/**/*.ts"
      ],
      exclude: [
        "**/*.d.ts",
        "**/node_modules/**",
        "**/dist/**",
        "**/*.test.ts",
        "**/*.test.tsx"
      ]
    }
  },
  esbuild: {
    jsx: "automatic"
  },
  resolve: {
    dedupe: ["react", "react-dom", "drizzle-orm"],
    alias: {
      "@workspace/db/schema": path.resolve(__dirname, "./lib/db/src/schema"),
      "@workspace/db": path.resolve(__dirname, "./lib/db/src"),
      "@workspace/money": path.resolve(__dirname, "./lib/money/src"),
      "@workspace/permissions": path.resolve(__dirname, "./lib/permissions/src"),
      "@workspace/api-zod": path.resolve(__dirname, "./lib/api-zod/src"),
      "@workspace/api-client-react": path.resolve(__dirname, "./lib/api-client-react/src"),
      "@": path.resolve(__dirname, "./artifacts/agency-os/src")
    }
  }
});

