import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores(["dist", "dist-react-dev", "playwright-report", "test-results", "blob-report", "src/lib/api/types.gen.ts"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommendedTypeChecked,
      reactHooks.configs.flat["recommended-latest"],
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.browser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      // Promises handed to event handlers are fire-and-forget by design (mutations report their own errors).
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      // The React Compiler is not used (no babel plugin); its "skipped memoisation" notice for TanStack Table is noise.
      "react-hooks/incompatible-library": "off",
    },
  },
  {
    // shadcn/ui primitives export variants and helpers next to components.
    files: ["src/components/ui/**/*.tsx"],
    rules: { "react-refresh/only-export-components": "off" },
  },
  {
    files: ["e2e/**/*.ts", "playwright.config.ts", "vite.config.ts"],
    languageOptions: { globals: globals.node },
    rules: { "react-hooks/rules-of-hooks": "off" },
  },
  {
    // Specs never race the app's bootstrap or sleep: full page loads go through the fixtures' helpers, which wait for
    // the shell (e2e/fixtures.ts), and waits are for a response, an event or an announcement.
    files: ["e2e/**/*.spec.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.object.name='page'][callee.property.name=/^(goto|reload)$/]",
          message:
            "Use gotoReady / reloadReady (signed-in screens: they wait for the app shell) or gotoPublic / reloadPublic (login, setup, signed-out redirects) from the fixtures.",
        },
        {
          selector: "CallExpression[callee.property.name='waitForTimeout']",
          message: "No fixed sleeps: wait for a response (expect.poll on api.callsTo), an event or an aria announcement.",
        },
      ],
    },
  },
  {
    files: ["**/*.{js,mjs}"],
    extends: [js.configs.recommended],
    languageOptions: { ecmaVersion: 2023, globals: { ...globals.node, ...globals.browser } },
  },
]);
