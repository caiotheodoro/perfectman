/**
 * Negative mutation matrix for the measurement-workload closure checker.
 * Machinery-only: these fixtures prove checker failure posture, never measurement behavior.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHECKER = path.join(REPO, "scripts/ci/check-measurement-workload-closure.mjs");
const INVENTORY = JSON.parse(fs.readFileSync(path.join(REPO, "experiments/measurement-workload-closure/closure.json"), "utf8"));

function copyIntoFixture(base, relativePath) {
  const source = path.join(REPO, relativePath);
  const target = path.join(base, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pm-measurement-closure-"));
  const files = new Set([
    "experiments/measurement-workload-closure/closure.json",
    ...INVENTORY.inputs.map((entry) => entry.path),
    ...INVENTORY.packageArtifacts.map((entry) => entry.path),
    ...INVENTORY.runtimeClosure.source.files.map((entry) => entry.path),
    ...INVENTORY.runtimeClosure.dist.files.map((entry) => entry.path),
  ]);
  for (const entry of fs.readdirSync(path.join(REPO, "packages"), { withFileTypes: true })) {
    if (entry.isDirectory()) files.add(`packages/${entry.name}/package.json`);
  }
  for (const file of files) copyIntoFixture(base, file);
  return base;
}

function runChecker(root, extraArgs = []) {
  return spawnSync(process.execPath, [CHECKER, "--root", root, ...extraArgs], { encoding: "utf8" });
}

function copyPackageRuntimeTree(root, packageName) {
  for (const subdir of ["src", "dist"]) {
    const source = path.join(REPO, "packages", packageName, subdir);
    if (fs.existsSync(source)) fs.cpSync(source, path.join(root, "packages", packageName, subdir), { recursive: true });
  }
}

function mutateSourceAndDist(root, snippet) {
  for (const file of ["packages/measurement-workload/src/index.ts", "packages/measurement-workload/dist/index.js"]) {
    fs.appendFileSync(path.join(root, file), `\n${snippet}\n`);
  }
}

function expectRegeneratedFailure(t, name, mutate, pattern) {
  const root = makeFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  mutate(root);
  const write = runChecker(root, ["--write"]);
  assert.notEqual(write.status, 0, `${name}: regenerate-and-commit attack unexpectedly produced a passing inventory\n${write.stdout}\n${write.stderr}`);
  assert.match(`${write.stdout}\n${write.stderr}`, pattern, `${name}: expected regenerate failure pattern`);
}

function mutateInventory(root, mutate) {
  const file = path.join(root, "experiments/measurement-workload-closure/closure.json");
  const document = JSON.parse(fs.readFileSync(file, "utf8"));
  mutate(document);
  fs.writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
}

function mutateText(root, file, mutate) {
  const target = path.join(root, file);
  fs.writeFileSync(target, mutate(fs.readFileSync(target, "utf8")));
}

function expectFailure(t, name, mutate, pattern) {
  const root = makeFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  mutate(root);
  const result = runChecker(root);
  assert.notEqual(result.status, 0, `${name}: checker unexpectedly passed\n${result.stdout}\n${result.stderr}`);
  assert.match(`${result.stdout}\n${result.stderr}`, pattern, `${name}: expected failure pattern`);
}

test("positive copied fixture passes before mutation (machinery-only control)", (t) => {
  const root = makeFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = runChecker(root);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /forbiddenEntries=0/u);
});

test("negative mutation matrix (machinery-only)", async (t) => {
  await t.test("missing committed inventory field fails closed", (st) => {
    expectFailure(st, "missing field", (root) => mutateInventory(root, (document) => {
      delete document.runtimeClosure;
    }), /missing field runtimeClosure|not valid JSON|byte-match/u);
  });

  await t.test("foreign committed inventory field fails closed", (st) => {
    expectFailure(st, "foreign field", (root) => mutateInventory(root, (document) => {
      document.foreign = true;
    }), /foreign field foreign/u);
  });

  await t.test("inventory byte mismatch fails closed", (st) => {
    expectFailure(st, "byte mismatch", (root) => mutateInventory(root, (document) => {
      document.generationMode = "mutated";
    }), /byte-match deterministic regeneration/u);
  });

  await t.test("dynamic import expression fails closed", (st) => {
    expectFailure(st, "dynamic import", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nexport async function mutationDynamic() { return import("ollama"); }\n`), /dynamic import expression/u);
  });

  await t.test("forbidden external bare package fails closed", (st) => {
    expectFailure(st, "forbidden external", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nimport "better-sqlite3";\n`), /forbidden-external|forbidden closure entry/u);
  });

  await t.test("broad eval surface fails closed", (st) => {
    expectFailure(st, "broad eval", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => text.replaceAll("@perfectman/eval/measurement", "@perfectman/eval")), /broad-workspace-surface|forbidden closure entry/u);
  });

  await t.test("lockfile integrity mutation fails closed", (st) => {
    expectFailure(st, "lock integrity", (root) => mutateText(root, "pnpm-lock.yaml", (text) => text.replace("sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==", "sha512-mutated")), /byte-match deterministic regeneration|integrity/u);
  });

  for (const [name, snippet, pattern] of [
    ["regenerated direct dynamic import", "export async function mutationDynamicRegenerated() { return import(\"ollama\"); }", /dynamic import expression/u],
    ["regenerated globalThis process env", "const mutationEnvA = globalThis.process.env.X;", /process-env/u],
    ["regenerated element process env", "const mutationEnvB = process[\"env\"].X;", /process-env/u],
    ["regenerated aliased process env", "const mutationProcessAlias = process; const mutationEnvC = mutationProcessAlias.env.X;", /process-env/u],
    ["regenerated indirect eval", "(0, eval)(\"1+1\");", /indirect-eval/u],
    ["regenerated direct eval", "eval(\"1+1\");", /forbidden-call:eval/u],
    ["regenerated globalThis fetch", "globalThis.fetch(\"https://example.invalid\");", /forbidden-call:fetch/u],
    ["regenerated element WebSocket", "new globalThis[\"WebSocket\"](\"wss://example.invalid\");", /new-websocket/u],
    ["regenerated new Function", "new globalThis.Function(\"return 1\")();", /new-function/u],
    ["regenerated require alias", "const mutationRequireAlias = require; mutationRequireAlias(\"x\");", /forbidden-call:require/u],
    ["regenerated createRequire alias", "const mutationCreateRequireAlias = createRequire; mutationCreateRequireAlias(\"node:module\");", /forbidden-call:createRequire/u],
    ["regenerated shell builtin import", "import \"node:child_process\";", /forbidden-builtin:node:child_process/u],
  ]) {
    await t.test(`${name} fails closed after inventory regeneration`, (st) => {
      expectRegeneratedFailure(st, name, (root) => mutateSourceAndDist(root, snippet), pattern);
    });
  }

  await t.test("substituted package export follows real resolution and fails closed", (st) => {
    expectRegeneratedFailure(st, "substituted export", (root) => {
      for (const packageName of ["server", "shared", "engine"]) copyPackageRuntimeTree(root, packageName);
      mutateText(root, "packages/server/package.json", (text) =>
        text.replace("\"import\": \"./dist/measurement.js\"", "\"import\": \"./dist/index.js\""));
    }, /broad-workspace-surface|forbidden closure entry|forbidden workload ambient|dynamic import expression/u);
  });

  await t.test("ordered default export condition is authoritative and fails closed", (st) => {
    expectRegeneratedFailure(st, "ordered default export", (root) => {
      for (const packageName of ["server", "shared", "engine"]) copyPackageRuntimeTree(root, packageName);
      mutateText(root, "packages/server/package.json", (text) => {
        const document = JSON.parse(text);
        const measurementExport = document.exports["./measurement"];
        document.exports["./measurement"] = { default: "./dist/index.js", ...measurementExport };
        return `${JSON.stringify(document, null, 2)}\n`;
      });
    }, /broad-workspace-surface|forbidden closure entry|forbidden workload ambient|dynamic import expression/u);
  });

  await t.test("unsupported package export shape fails closed rather than guessing", (st) => {
    expectRegeneratedFailure(st, "unsupported export", (root) => mutateText(root, "packages/server/package.json", (text) =>
      text.replace("\"./measurement\": {\n      \"import\": \"./dist/measurement.js\",\n      \"types\": \"./dist/measurement.d.ts\"\n    }", "\"./measurement\": [\"./dist/measurement.js\"]")), /unsupported-package-exports|unresolved closure edge/u);
  });

  await t.test("workload root export substitution is authoritative and fails closed", (st) => {
    expectRegeneratedFailure(st, "workload root export", (root) => mutateText(root, "packages/measurement-workload/package.json", (text) =>
      text.replace("\"import\": \"./dist/index.js\"", "\"import\": \"./dist/not-the-committed-entry.js\"")), /missing-file|unresolved closure edge/u);
  });

  await t.test("optional dependency forbidden entry is production closure and fails closed", (st) => {
    expectRegeneratedFailure(st, "optional dependency", (root) => {
      mutateText(root, "packages/measurement-workload/package.json", (text) => {
        const document = JSON.parse(text);
        document.optionalDependencies = { "better-sqlite3": "^11.10.0" };
        return `${JSON.stringify(document, null, 2)}\n`;
      });
      mutateText(root, "pnpm-lock.yaml", (text) => text.replace(
        "  packages/measurement-workload:\n    devDependencies:",
        "  packages/measurement-workload:\n    optionalDependencies:\n      better-sqlite3:\n        specifier: ^11.10.0\n        version: 11.10.0\n    devDependencies:",
      ));
    }, /workload production closure contains forbidden package better-sqlite3/u);
  });
});
