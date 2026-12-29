// Linter rules (npm run lint). Only rules that find real mistakes are on, and all of them are errors.
// eslint-suppressions.json lists the violations that existed when the linter was added, as a count per file and rule.
// A new violation fails the run. After fixing old ones, run "npm run lint:prune" to lower the counts.
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores([
    "**/dist/",
    "**/coverage/",
    "lib/*/src/generated/",
    "**/uploads/",
    "**/logs/",
    "**/.local/",
    "playwright-report/",
    "test-results/",
    // Plain JavaScript scripts and tool configs are in no tsconfig, so the rules that need types cannot read them.
    "**/*.mjs",
  ]),
  {
    files: ["artifacts/*/src/**/*.{ts,tsx}", "lib/*/src/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tseslint.parser,
      // Types come from the nearest tsconfig.json of each file: tests/e2e has its own, the other tests use tests/tsconfig.json.
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
      "no-control-regex": "error",
    },
  },
  {
    // The two rules by name: the plugin's preset would also turn on the rules of the React compiler.
    files: ["artifacts/agency-os/src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    files: ["artifacts/api-server/src/**/*.ts", "lib/*/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSAsExpression[expression.name='req'][typeAnnotation.type='TSAnyKeyword']",
          message: "Do not cast req to any: add the field to artifacts/api-server/src/types.d.ts and use req.x.",
        },
        {
          selector:
            "CallExpression[callee.property.name='catch'] > ArrowFunctionExpression.arguments > BlockStatement[body.length=0]",
          message: "This hides the error: log it, or disable this line with a reason.",
        },
      ],
    },
  },
);
