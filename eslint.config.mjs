import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import tseslint from "typescript-eslint";
import importX from "eslint-plugin-import-x";

const packageNames = readdirSync(new URL("./packages", import.meta.url), {
  withFileTypes: true,
})
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

// A tsconfig.test.json extends its production config and includes both source
// and tests. Using it for lint avoids loading the same implementation files in
// two separate typechecker programs while preserving type information.
const typeAwareProject = packageNames.map((name) => {
  const testConfig = `packages/${name}/tsconfig.test.json`;
  return existsSync(join(import.meta.dirname, testConfig))
    ? testConfig
    : `packages/${name}/tsconfig.json`;
});

const testFiles = [
  "packages/*/src/**/*.test.ts",
  "packages/*/src/**/*.test.tsx",
  "packages/*/src/**/__tests__/**/*.ts",
  "packages/*/src/**/__tests__/**/*.tsx",
  "packages/*/src/**/__e2e__/**/*.ts",
  "packages/*/src/**/__e2e__/**/*.tsx",
];

const sharedTypeRules = {
  "@typescript-eslint/no-floating-promises": "error",
  "@typescript-eslint/no-explicit-any": "error",
  "@typescript-eslint/no-unused-vars": [
    "error",
    {
      argsIgnorePattern: "^_",
      varsIgnorePattern: "^_",
      destructuredArrayIgnorePattern: "^_",
      ignoreRestSiblings: true,
    },
  ],
  "import-x/no-cycle": ["error", { ignoreExternal: true }],
};

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/coverage/**",
      // Frozen experiment code is never auto-fixed or reformatted.
      "experiments/decision-gate/*.mjs",
      "experiments/decision-gate/hold/**",
      "experiments/decision-gate/sampled/**",
      // consult-matched is an active prefreeze lane owned outside this change.
      "experiments/decision-gate/consult-matched/**",
    ],
  },
  {
    files: ["packages/*/src/**/*.ts", "packages/*/src/**/*.tsx"],
    ignores: ["**/*.test.ts", "**/*.test.tsx", "**/__tests__/**", "**/__e2e__/**"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: typeAwareProject,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "import-x": importX },
    settings: { "import-x/resolver": { typescript: true } },
    rules: sharedTypeRules,
  },
  {
    files: testFiles,
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: typeAwareProject,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "import-x": importX },
    settings: { "import-x/resolver": { typescript: true } },
    rules: {
      ...sharedTypeRules,
      // Tests deliberately inspect partially typed wire payloads, use
      // synchronous doubles for async interfaces, stringify mock request objects
      // in assertion diagnostics, and pass unbound spies/stubs to matchers. These
      // families are scoped off here only; production keeps the full type-aware
      // preset, and the tests still typecheck under each package's
      // tsconfig.test.json.
      "@typescript-eslint/no-base-to-string": "off",
      "@typescript-eslint/unbound-method": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    files: ["scripts/**/*.mjs", "experiments/**/*.mjs"],
    rules: { "no-unused-vars": "error" },
  },
);
