#!/usr/bin/env node
/**
 * Measurement-workload closure inventory generator and fail-closed checker.
 *
 * Host-side CI machinery only. The checker may read files; the workload under
 * inspection may not. It tracks two different things deliberately:
 *   1. statically reachable runtime module closure (enforced here); and
 *   2. production package-manager dependency closure (inventoried separately).
 * The second is currently a documented extraction blocker for the legacy
 * server/eval host packages and is never reported as achieved by this script.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import YAML from "yaml";

function cliOption(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : undefined;
}

const ROOT = path.resolve(cliOption("--root") ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."));
const INVENTORY_PATH = path.join(ROOT, "experiments/measurement-workload-closure/closure.json");
const ENTRY_SOURCE = "packages/measurement-workload/src/index.ts";
const ENTRY_DIST = "packages/measurement-workload/dist/index.js";

const FORBIDDEN_EXTERNALS = [
  "better-sqlite3",
  "discord.js",
  "@discordjs",
  "ollama",
  "puppeteer",
  "puppeteer-core",
  "@puppeteer",
  "playwright",
  "playwright-core",
  "vite",
  "vitest",
  "@vitest",
  "jsdom",
  "react",
  "react-dom",
  "esbuild",
  "typescript",
  "eslint",
  "typescript-eslint",
  "fast-check",
  "ajv",
  "hyperframes",
  "gsap",
  "@fontsource",
  "@fontsource-variable",
  "undici",
  "ai",
  "@ai-sdk",
];

const FORBIDDEN_WORKSPACE_PATHS = [
  /^packages\/hotel(?:\/|$)/u,
  /^packages\/web(?:\/|$)/u,
  /^packages\/kb(?:\/|$)/u,
  /^packages\/eval\/(?:src|dist)\/(?:video|hotel|embodiment|humanlike)(?:\/|$)/u,
  /^packages\/server\/(?:src|dist)\/(?:discord|http|html|persistence\/sqlite)(?:\/|$)/u,
  /^packages\/server\/(?:src|dist)\/hotel\.(?:ts|js)$/u,
];

const EMBEDDED_HOTEL_FEATURE_PATH = /(?:^|\/)(?:hotel-[^/]+|room-speech-arbiter|split-pulse-support|scene-stall)\.(?:ts|js)$/u;
const FORBIDDEN_WORKLOAD_BUILTINS = new Set([
  "node:fs",
  "node:fs/promises",
  "node:child_process",
  "node:net",
  "node:http",
  "node:https",
  "node:worker_threads",
  "node:vm",
  "node:module",
  "node:process",
]);

const WORKSPACE_SOURCE = {
  "@perfectman/server": "packages/server/src/index.ts",
  "@perfectman/server/hotel": "packages/server/src/hotel.ts",
  "@perfectman/server/measurement": "packages/server/src/measurement.ts",
  "@perfectman/eval": "packages/eval/src/index.ts",
  "@perfectman/eval/measurement": "packages/eval/src/measurement.ts",
  "@perfectman/shared": "packages/shared/src/index.ts",
  "@perfectman/engine": "packages/engine/src/index.ts",
  "@perfectman/hotel": "packages/hotel/src/index.ts",
};

const WORKSPACE_DIST = {
  "@perfectman/server": "packages/server/dist/index.js",
  "@perfectman/server/hotel": "packages/server/dist/hotel.js",
  "@perfectman/server/measurement": "packages/server/dist/measurement.js",
  "@perfectman/eval": "packages/eval/dist/index.js",
  "@perfectman/eval/measurement": "packages/eval/dist/measurement.js",
  "@perfectman/shared": "packages/shared/dist/index.js",
  "@perfectman/engine": "packages/engine/dist/index.js",
  "@perfectman/hotel": "packages/hotel/dist/index.js",
};


function compareText(a, b) {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function abs(file) {
  return path.join(ROOT, file);
}

function sha256Bytes(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function fileRecord(file) {
  const bytes = fs.readFileSync(file);
  return { path: rel(file), bytes: bytes.length, sha256: sha256Bytes(bytes) };
}

function canonicalize(value) {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number in inventory");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalize(entry)).join(",")}]`;
  if (typeof value === "object" && value !== undefined) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(",")}}`;
  }
  throw new Error(`unsupported inventory value ${typeof value}`);
}

function canonicalText(value) {
  return `${canonicalize(value)}\n`;
}

function packageRoot(spec) {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function forbiddenExternal(packageName) {
  return FORBIDDEN_EXTERNALS.some((forbidden) => packageName === forbidden || packageName.startsWith(`${forbidden}/`));
}

function resolveRelative(importer, spec, mode) {
  const base = path.resolve(path.dirname(importer), spec);
  const candidates = mode === "source"
    ? [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), base.replace(/\.js$/u, ".ts"), base.replace(/\.jsx$/u, ".tsx")]
    : [base, `${base}.js`, path.join(base, "index.js")];
  const found = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  return found ?? null;
}

function resolveSpecifier(importer, spec, mode) {
  if (spec.startsWith(".")) {
    const resolved = resolveRelative(importer, spec, mode);
    return resolved ? { kind: "file", file: resolved } : { kind: "unresolved", reason: "unresolved-relative" };
  }
  const workspaceMap = mode === "source" ? WORKSPACE_SOURCE : WORKSPACE_DIST;
  if (workspaceMap[spec]) return { kind: "file", file: abs(workspaceMap[spec]) };
  if (spec.startsWith("node:")) return { kind: "builtin", spec };
  const name = packageRoot(spec);
  if (name.startsWith("@perfectman/")) return { kind: "unresolved", reason: "unresolved-workspace-subpath", packageName: name };
  return { kind: "external", spec, packageName: name };
}

function scanText(file, text) {
  const kind = file.endsWith(".ts") || file.endsWith(".tsx") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const runtimeEdges = [];
  const typeEdges = [];
  const dynamicImports = [];
  const ambientFindings = [];

  function position(node) {
    const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return { line: lc.line + 1, column: lc.character + 1 };
  }
  function addImportLike(spec, node, runtime, type) {
    const at = position(node);
    if (runtime) runtimeEdges.push({ spec, ...at });
    if (type) typeEdges.push({ spec, ...at });
  }

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const clause = st.importClause;
      let runtime = !clause;
      let type = false;
      if (clause) {
        if (clause.isTypeOnly) type = true;
        else {
          if (clause.name) runtime = true;
          if (clause.namedBindings) {
            if (ts.isNamespaceImport(clause.namedBindings)) runtime = true;
            else {
              runtime ||= clause.namedBindings.elements.some((element) => !element.isTypeOnly);
              type ||= clause.namedBindings.elements.some((element) => element.isTypeOnly);
            }
          } else runtime = true;
        }
      }
      addImportLike(st.moduleSpecifier.text, st.moduleSpecifier, runtime, type);
    }
    if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      let runtime = !st.isTypeOnly;
      let type = st.isTypeOnly;
      if (runtime && st.exportClause && ts.isNamedExports(st.exportClause)) {
        runtime = st.exportClause.elements.some((element) => !element.isTypeOnly);
        type ||= st.exportClause.elements.some((element) => element.isTypeOnly);
      }
      addImportLike(st.moduleSpecifier.text, st.moduleSpecifier, runtime, type);
    }
  }

  function walk(node) {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      dynamicImports.push({ ...position(node), text: node.getText(sf).slice(0, 160) });
    }
    {
      if (
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "process" &&
        node.name.text === "env"
      ) {
        ambientFindings.push({ kind: "process-env", ...position(node) });
      }
      if (ts.isCallExpression(node)) {
        const textOfCallee = node.expression.getText(sf);
        if (["fetch", "WebSocket", "eval", "require", "createRequire"].includes(textOfCallee)) {
          ambientFindings.push({ kind: `forbidden-call:${textOfCallee}`, ...position(node) });
        }
      }
      if (ts.isNewExpression(node) && node.expression.getText(sf) === "Function") {
        ambientFindings.push({ kind: "new-function", ...position(node) });
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);
  return { runtimeEdges, typeEdges, dynamicImports, ambientFindings };
}

function scanGraph(entries, mode) {
  const files = new Map();
  const externals = new Map();
  const builtins = new Map();
  const unresolved = [];
  const dynamicImports = [];
  const ambientFindings = [];
  const queue = entries.map(abs);

  while (queue.length > 0) {
    const file = queue.shift();
    if (files.has(file)) continue;
    const stat = fs.existsSync(file) ? fs.lstatSync(file) : undefined;
    if (!stat) {
      unresolved.push({ file: rel(file), reason: "missing-file" });
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      unresolved.push({ file: rel(file), reason: "not-a-single-link-regular-file" });
      continue;
    }
    const scanned = scanText(file, fs.readFileSync(file, "utf8"));
    const fileRel = rel(file);
    files.set(file, { deps: [], sha256: sha256Bytes(fs.readFileSync(file)) });
    for (const finding of scanned.dynamicImports) dynamicImports.push({ file: fileRel, ...finding });
    for (const finding of scanned.ambientFindings) ambientFindings.push({ file: fileRel, ...finding });

    for (const edge of scanned.runtimeEdges) {
      const resolved = resolveSpecifier(file, edge.spec, mode);
      if (resolved.kind === "file") {
        const resolvedRel = rel(resolved.file);
        files.get(file).deps.push({ ...edge, resolved: resolvedRel });
        if (!files.has(resolved.file)) queue.push(resolved.file);
      } else if (resolved.kind === "external") {
        if (!externals.has(resolved.packageName)) externals.set(resolved.packageName, []);
        externals.get(resolved.packageName).push({ file: fileRel, line: edge.line, spec: edge.spec });
        files.get(file).deps.push({ ...edge, resolved: `external:${resolved.packageName}` });
      } else if (resolved.kind === "builtin") {
        if (!builtins.has(resolved.spec)) builtins.set(resolved.spec, []);
        builtins.get(resolved.spec).push({ file: fileRel, line: edge.line, spec: edge.spec });
        files.get(file).deps.push({ ...edge, resolved: resolved.spec });
        if (FORBIDDEN_WORKLOAD_BUILTINS.has(resolved.spec)) {
          ambientFindings.push({ file: fileRel, line: edge.line, column: edge.column, kind: `forbidden-builtin:${resolved.spec}` });
        }
      } else {
        unresolved.push({ file: fileRel, line: edge.line, spec: edge.spec, reason: resolved.reason });
        files.get(file).deps.push({ ...edge, resolved: "unresolved" });
      }
    }

    // Type edges are inventory-only and deliberately do not instantiate runtime closure.
    files.get(file).typeDeps = scanned.typeEdges.map((edge) => ({ ...edge }));
  }

  const fileList = [...files.keys()].map((file) => fileRecord(file)).sort((a, b) => compareText(a.path, b.path));
  const edgeList = [...files.entries()].flatMap(([file, info]) => info.deps.map((dep) => ({
    importer: rel(file),
    line: dep.line,
    specifier: dep.spec,
    resolved: dep.resolved,
  }))).sort((a, b) => compareText(a.importer, b.importer) || a.line - b.line || compareText(a.specifier, b.specifier));
  const typeEdgeList = [...files.entries()].flatMap(([file, info]) => info.typeDeps.map((dep) => ({
    importer: rel(file),
    line: dep.line,
    specifier: dep.spec,
  }))).sort((a, b) => compareText(a.importer, b.importer) || a.line - b.line || compareText(a.specifier, b.specifier));

  const forbiddenFindings = [];
  const embeddedHotelFeatureFiles = [];
  for (const record of fileList) {
    if (FORBIDDEN_WORKSPACE_PATHS.some((pattern) => pattern.test(record.path))) {
      forbiddenFindings.push({ kind: "forbidden-workspace-path", path: record.path });
    }
    if (EMBEDDED_HOTEL_FEATURE_PATH.test(record.path)) {
      embeddedHotelFeatureFiles.push(record.path);
    }
  }
  for (const [name, uses] of externals.entries()) {
    if (forbiddenExternal(name)) forbiddenFindings.push({ kind: "forbidden-external", package: name, uses: uses.sort((a, b) => compareText(a.file, b.file) || a.line - b.line) });
  }
  for (const dep of edgeList) {
    if (dep.specifier === "@perfectman/server" || dep.specifier === "@perfectman/eval" || dep.specifier === "@perfectman/server/hotel") {
      forbiddenFindings.push({ kind: "broad-workspace-surface", importer: dep.importer, line: dep.line, specifier: dep.specifier });
    }
  }

  return {
    files: fileList,
    edges: edgeList,
    typeEdges: typeEdgeList,
    externals: Object.fromEntries([...externals.entries()].sort().map(([name, uses]) => [name, uses.sort((a, b) => compareText(a.file, b.file) || a.line - b.line)])),
    builtins: Object.fromEntries([...builtins.entries()].sort().map(([name, uses]) => [name, uses.sort((a, b) => compareText(a.file, b.file) || a.line - b.line)])),
    dynamicImports: dynamicImports.sort((a, b) => compareText(a.file, b.file) || a.line - b.line),
    ambientFindings: ambientFindings.sort((a, b) => compareText(a.file, b.file) || a.line - b.line),
    unresolved: unresolved.sort((a, b) => compareText(String(a.file), String(b.file)) || (a.line ?? 0) - (b.line ?? 0)),
    forbiddenFindings,
    embeddedHotelFeatureFiles: embeddedHotelFeatureFiles.sort(),
  };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function stripPeerSuffix(version) {
  return String(version).replace(/\(.*\)$/u, "");
}

function lockKey(name, version) {
  return `${name}@${version}`;
}

function externalProductionClosure(startPackagePath, lock, manifests) {
  const externals = new Map();
  const workspaceSeen = new Set();
  const externalSeen = new Set();

  function addExternal(name, version, dependencyPath) {
    const key = lockKey(name, version);
    if (!externals.has(key)) {
      const base = lock.packages?.[lockKey(name, stripPeerSuffix(version))];
      externals.set(key, {
        package: name,
        version,
        lockfileKey: key,
        resolutionIntegrity: base?.resolution?.integrity ?? null,
        dependencyPaths: [],
        forbidden: forbiddenExternal(name),
      });
    }
    externals.get(key).dependencyPaths.push(dependencyPath);
    if (externalSeen.has(key)) return;
    externalSeen.add(key);
    const snapshot = lock.snapshots?.[key];
    for (const [childName, childVersion] of Object.entries(snapshot?.dependencies ?? {})) {
      addExternal(childName, String(childVersion), `${dependencyPath}>${childName}`);
    }
  }

  function visitWorkspace(packagePath, dependencyPath) {
    if (workspaceSeen.has(packagePath)) return;
    workspaceSeen.add(packagePath);
    const manifest = manifests[packagePath];
    if (!manifest) throw new Error(`missing workspace manifest ${packagePath}`);
    const importer = lock.importers?.[packagePath];
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      if (spec === "workspace:*" || spec.startsWith("workspace:")) {
        const target = name.replace("@perfectman/", "packages/");
        visitWorkspace(target, `${dependencyPath}>${name}`);
      } else {
        const version = importer?.dependencies?.[name]?.version;
        if (!version) throw new Error(`lockfile importer ${packagePath} lacks production dependency ${name}`);
        addExternal(name, String(version), `${dependencyPath}>${name}`);
      }
    }
  }

  visitWorkspace(startPackagePath, startPackagePath);
  return [...externals.values()].sort((a, b) => compareText(a.lockfileKey, b.lockfileKey));
}

function selfTest() {
  const fixture = path.join(ROOT, "packages/measurement-workload/src/__virtual__.ts");
  const scanned = scanText(fixture, `
import type { X } from "type-only";
import { type Y, value } from "mixed";
export type { Z } from "type-export";
const ok = "import('comment-like text is not an AST call')";
async function bad() { return import("ollama"); }
const env = process.env.X;
`);
  const runtimeSpecs = scanned.runtimeEdges.map((edge) => edge.spec);
  const typeSpecs = scanned.typeEdges.map((edge) => edge.spec);
  const failures = [];
  if (!runtimeSpecs.includes("mixed")) failures.push("mixed value import was not a runtime edge");
  if (runtimeSpecs.includes("type-only") || runtimeSpecs.includes("type-export")) failures.push("type-only import/export became a runtime edge");
  if (!typeSpecs.includes("type-only") || !typeSpecs.includes("type-export") || !typeSpecs.includes("mixed")) failures.push("type closure edges missing");
  if (scanned.dynamicImports.length !== 1) failures.push("exactly one AST dynamic import was not detected");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "process-env")) failures.push("process.env ambient finding missing");
  return failures;
}

function buildInventory() {
  const selfTestFailures = selfTest();
  const source = scanGraph([ENTRY_SOURCE], "source");
  const dist = scanGraph([ENTRY_DIST], "dist");
  const lockText = fs.readFileSync(abs("pnpm-lock.yaml"), "utf8");
  const lock = YAML.parse(lockText);
  const manifests = Object.fromEntries(
    fs.readdirSync(abs("packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(abs(`packages/${entry.name}/package.json`)))
      .map((entry) => [`packages/${entry.name}`, readJson(abs(`packages/${entry.name}/package.json`))]),
  );
  const inputFiles = [
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".nvmrc",
    "tsconfig.base.json",
    "packages/measurement-workload/package.json",
    "packages/measurement-workload/tsconfig.json",
    "packages/measurement-workload/tsconfig.test.json",
    "scripts/ci/check-measurement-workload-closure.mjs",
    "experiments/measurement-workload-closure/closure-mutation.test.mjs",
    "packages/server/package.json",
    "packages/server/tsconfig.json",
    "packages/eval/package.json",
    "packages/eval/tsconfig.json",
  ].map((file) => fileRecord(abs(file))).sort((a, b) => compareText(a.path, b.path));

  const workloadPackage = readJson(abs("packages/measurement-workload/package.json"));
  const runtimeExternalNames = new Set([...Object.keys(source.externals), ...Object.keys(dist.externals)]);
  const runtimeExternalPins = [...runtimeExternalNames].sort().map((name) => {
    const sharedImporter = lock.importers?.["packages/shared"]?.dependencies?.[name];
    const version = sharedImporter?.version ?? null;
    const key = version ? lockKey(name, version) : null;
    const base = version ? lock.packages?.[lockKey(name, stripPeerSuffix(version))] : null;
    return {
      package: name,
      version,
      lockfileKey: key,
      resolutionIntegrity: base?.resolution?.integrity ?? null,
    };
  });

  const surfaceProductionClosures = {
    "packages/server": externalProductionClosure("packages/server", lock, manifests),
    "packages/eval": externalProductionClosure("packages/eval", lock, manifests),
  };
  const workloadProductionClosure = externalProductionClosure("packages/measurement-workload", lock, manifests);

  return {
    kind: "perfectman-measurement-workload-closure-inventory",
    schemaVersion: 1,
    artifactStatus: "machinery-only-non-evidence",
    generatedBy: "scripts/ci/check-measurement-workload-closure.mjs",
    generationMode: "deterministic-working-tree-inventory-no-wall-clock",
    semantics: {
      reachableRuntimeClosure: "enforced-fail-closed",
      productionManifestClosure: "inventoried-separately-not-claimed-strictly-clean",
      typeClosure: "inventoried-separately-type-only-edges-do-not-instantiate-runtime-modules",
      scientificEvidence: false,
    },
    nodeRequirement: readJson(abs("package.json")).engines?.node ?? null,
    packageManager: readJson(abs("package.json")).packageManager ?? null,
    inputs: inputFiles,
    workloadManifest: {
      name: workloadPackage.name,
      dependencies: workloadPackage.dependencies ?? {},
      peerDependencies: workloadPackage.peerDependencies ?? {},
      devDependencies: workloadPackage.devDependencies ?? {},
      dependencyModel: "measurement surfaces are explicit peer capabilities in production and dev links in this workspace",
    },
    packageArtifacts: [
      ...["packages/measurement-workload/src/index.ts", "packages/measurement-workload/src/index.test.ts", "packages/server/src/measurement.ts", "packages/eval/src/measurement.ts"].map((file) => fileRecord(abs(file))),
    ].sort((a, b) => compareText(a.path, b.path)),
    runtimeClosure: {
      source,
      dist,
    },
    runtimeExternalPins,
    productionClosure: {
      workload: workloadProductionClosure,
      measurementSurfaceHosts: surfaceProductionClosures,
      strictPackageClosureAchieved: false,
      blocker: "@perfectman/server and @perfectman/eval remain legacy compatibility packages whose production manifests include SQLite/Discord/Ollama/provider/web-adjacent dependencies; strict package extraction is outside this lane's completed runtime closure",
    },
    residuals: {
      embeddedHotelFeatureFiles: [...new Set([...source.embeddedHotelFeatureFiles, ...dist.embeddedHotelFeatureFiles])].sort(),
      note: "server cognition/simulation still lexically contains hotel-conditioned feature modules; they are inventoryed as residual runtime-coupling risk even though @perfectman/hotel, server hotel facade, HTTP, SQLite, Discord, browser, video, puppeteer and dev tooling are absent from the enforced runtime closure",
    },
    selfTest: {
      failures: selfTestFailures,
      passed: selfTestFailures.length === 0,
    },
  };
}

function validateCommittedInventoryShape(document) {
  const failures = [];
  const requireKeys = (label, value, keys) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      failures.push(`committed inventory ${label} is not an object`);
      return;
    }
    for (const key of keys) if (!(key in value)) failures.push(`committed inventory ${label} missing field ${key}`);
    for (const key of Object.keys(value)) if (!keys.includes(key)) failures.push(`committed inventory ${label} has foreign field ${key}`);
  };
  requireKeys("root", document, ["kind", "schemaVersion", "artifactStatus", "generatedBy", "generationMode", "semantics", "nodeRequirement", "packageManager", "inputs", "workloadManifest", "packageArtifacts", "runtimeClosure", "runtimeExternalPins", "productionClosure", "residuals", "selfTest"]);
  if (document?.kind !== "perfectman-measurement-workload-closure-inventory") failures.push("committed inventory kind mismatch");
  if (document?.schemaVersion !== 1) failures.push("committed inventory schemaVersion mismatch");
  if (document?.artifactStatus !== "machinery-only-non-evidence") failures.push("committed inventory artifactStatus mismatch");
  requireKeys("runtimeClosure", document?.runtimeClosure, ["source", "dist"]);
  for (const mode of ["source", "dist"]) {
    requireKeys(`runtimeClosure.${mode}`, document?.runtimeClosure?.[mode], ["files", "edges", "typeEdges", "externals", "builtins", "dynamicImports", "ambientFindings", "unresolved", "forbiddenFindings", "embeddedHotelFeatureFiles"]);
  }
  requireKeys("productionClosure", document?.productionClosure, ["workload", "measurementSurfaceHosts", "strictPackageClosureAchieved", "blocker"]);
  requireKeys("selfTest", document?.selfTest, ["failures", "passed"]);
  return failures;
}

function inventoryFailures(inventory) {
  const failures = [];
  for (const [mode, closure] of Object.entries(inventory.runtimeClosure)) {
    for (const finding of closure.forbiddenFindings) failures.push(`${mode}: forbidden closure entry ${JSON.stringify(finding)}`);
    for (const finding of closure.dynamicImports) failures.push(`${mode}: dynamic import expression ${finding.file}:${finding.line}`);
    for (const finding of closure.ambientFindings) failures.push(`${mode}: forbidden workload ambient capability ${finding.kind} at ${finding.file}:${finding.line}`);
    for (const finding of closure.unresolved) failures.push(`${mode}: unresolved closure edge ${JSON.stringify(finding)}`);
  }
  for (const pin of inventory.runtimeExternalPins) {
    if (!pin.version || !pin.lockfileKey || !pin.resolutionIntegrity) failures.push(`runtime external ${pin.package} lacks exact lockfile version/integrity mapping`);
  }
  for (const failure of inventory.selfTest.failures) failures.push(`checker self-test: ${failure}`);
  for (const entry of inventory.productionClosure.workload) {
    if (entry.forbidden) failures.push(`workload production closure contains forbidden package ${entry.lockfileKey}`);
  }
  return failures;
}

function main() {
  const write = process.argv.includes("--write");
  const inventory = buildInventory();
  const text = canonicalText(inventory);
  const failures = inventoryFailures(inventory);

  if (write) {
    if (failures.length > 0) {
      for (const failure of failures) console.error(`measurement-workload-closure: refusing to write failing inventory: ${failure}`);
      process.exit(1);
    }
    fs.writeFileSync(INVENTORY_PATH, text);
    console.log(`measurement-workload-closure: wrote ${path.relative(ROOT, INVENTORY_PATH)}`);
    return;
  }

  if (!fs.existsSync(INVENTORY_PATH)) {
    console.error("measurement-workload-closure: FAIL missing committed inventory experiments/measurement-workload-closure/closure.json");
    process.exit(1);
  }
  const committed = fs.readFileSync(INVENTORY_PATH, "utf8");
  try {
    failures.push(...validateCommittedInventoryShape(JSON.parse(committed)));
  } catch (error) {
    failures.push(`committed closure.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (committed !== text) failures.push("committed closure.json does not byte-match deterministic regeneration");

  if (failures.length > 0) {
    for (const failure of failures) console.error(`measurement-workload-closure: FAIL ${failure}`);
    process.exit(1);
  }

  const sourceCount = inventory.runtimeClosure.source.files.length;
  const distCount = inventory.runtimeClosure.dist.files.length;
  const externals = inventory.runtimeExternalPins.map((pin) => `${pin.package}@${pin.version}`).join(", ") || "none";
  console.log(`measurement-workload-closure: ok reachable runtime closure source=${sourceCount} files dist=${distCount} files externals=${externals}; dynamicImports=0; forbiddenEntries=0`);
  console.log("measurement-workload-closure: strict production package closure not achieved; legacy server/eval host-manifest extraction remains a documented blocker (machinery-only)");
}

main();
