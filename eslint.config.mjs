import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// eslint-config-next 16 ships flat configs (no FlatCompat needed).
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // New in eslint-config-next 16 (react-hooks v7, React Compiler rules). The app doesn't use
    // the React Compiler, and these flag existing, working patterns (setState in effects, a
    // latest-callback ref, Date.now() in server components). Turned off to keep the Next 16
    // security upgrade a like-for-like change; enable them in a separate PR with the refactors.
    rules: {
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/purity": "off",
    },
  },
  globalIgnores([
    "node_modules/**",
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Standalone MIT packages with their own toolchains (typechecked and tested in CI).
    "packages/**",
    "templates/**",
  ]),
]);
