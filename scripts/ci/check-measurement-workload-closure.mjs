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
import { builtinModules, isBuiltin } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import YAML from "yaml";

function cliOption(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : undefined;
}

const ROOT = path.resolve(cliOption("--root") ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."));
const INVENTORY_PATH = path.join(ROOT, "experiments/measurement-workload-closure/closure.json");
const WORKLOAD_ENTRY_SPECIFIER = "@perfectman/measurement-workload";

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
// Fail-closed runtime policy: the measurement closure currently needs exactly
// node:crypto and exactly the reviewed nanoid/zod runtime packages. Every other
// runtime builtin or external package is rejected as unreviewed capability,
// rather than growing a denylist of transports, providers, dev tools, shells,
// filesystems, or integration packages. This is a positive authorization list
// for this closure, not a claim that the two packages are behaviorally safe.
const ALLOWED_WORKLOAD_BUILTINS = new Set(["node:crypto"]);
const REVIEWED_MEASUREMENT_RUNTIME_EXTERNALS = new Set(["nanoid", "zod"]);
const BUILTIN_SPECIFIERS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

const workspacePackageCache = new Map();

function workspacePackages() {
  if (workspacePackageCache.has("all")) return workspacePackageCache.get("all");
  const packages = new Map();
  for (const entry of fs.readdirSync(abs("packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packagePath = `packages/${entry.name}`;
    const manifestPath = abs(`${packagePath}/package.json`);
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (typeof manifest.name === "string") packages.set(manifest.name, { packagePath, manifest });
  }
  workspacePackageCache.set("all", packages);
  return packages;
}

function unsupportedExports(reason) {
  return { unsupported: reason };
}

function exportTargetValue(value) {
  if (typeof value === "string") {
    if (!value.startsWith("./")) return unsupportedExports("export-target-not-relative");
    if (value.includes("*")) return unsupportedExports("pattern-export-unsupported");
    return { target: value };
  }
  if (Array.isArray(value) || value === null || typeof value !== "object") {
    return unsupportedExports("unsupported-export-shape");
  }
  const keys = Object.keys(value);
  if (keys.some((key) => !["types", "import", "default"].includes(key))) {
    return unsupportedExports(`unsupported-export-condition:${keys.join(",")}`);
  }
  if (typeof value.import === "object" || typeof value.default === "object") return unsupportedExports("nested-export-conditions-unsupported");
  // Conditional export object order is semantically significant in Node. The
  // first runtime-applicable condition wins; types is TypeScript metadata and
  // is not a Node runtime condition. Do not prefer import merely because it exists.
  let selected;
  for (const key of keys) {
    if (key === "types") continue;
    selected = value[key];
    break;
  }
  if (typeof selected !== "string") return unsupportedExports("no-import-or-default-string-export");
  return exportTargetValue(selected);
}

function resolvePackageExport(packageInfo, spec, packageName) {
  const subpath = spec === packageName ? "." : `.${spec.slice(packageName.length)}`;
  const exportsField = packageInfo.manifest.exports;
  if (exportsField === undefined) return unsupportedExports("missing-package-exports");
  let entry;
  if (typeof exportsField === "object" && exportsField !== null && !Array.isArray(exportsField) && Object.keys(exportsField).some((key) => key.startsWith("."))) {
    const subpathKeys = Object.keys(exportsField).filter((key) => key.startsWith("."));
    if (subpathKeys.some((key) => key.includes("*"))) return unsupportedExports("pattern-export-unsupported");
    if (!Object.hasOwn(exportsField, subpath)) return { missing: subpath };
    entry = exportsField[subpath];
    for (const key of Object.keys(exportsField)) {
      if (!key.startsWith(".")) return unsupportedExports("mixed-export-root-and-subpath-shape");
    }
  } else if (subpath === ".") {
    entry = exportsField;
  } else {
    return { missing: subpath };
  }
  const resolved = exportTargetValue(entry);
  if (resolved.unsupported) return resolved;
  return { target: resolved.target.slice(2) };
}

function resolveWorkspaceSpecifier(spec, mode) {
  const packageName = packageRoot(spec);
  const packageInfo = workspacePackages().get(packageName);
  if (!packageInfo) return { kind: "unresolved", reason: "unknown-workspace-package", packageName };
  const exported = resolvePackageExport(packageInfo, spec, packageName);
  if (exported.unsupported) return { kind: "unresolved", reason: `unsupported-package-exports:${exported.unsupported}`, packageName };
  if (exported.missing) return { kind: "unresolved", reason: "missing-package-export-subpath", packageName };
  let target = exported.target;
  if (mode === "source") {
    // Source scanning uses the package export's runtime target as the authority,
    // then follows this repository's fixed build derivation dist/x.js <- src/x.ts.
    // Anything outside that exact derivation is refused rather than guessed.
    if (!/^dist\/.+\.js$/u.test(target)) return { kind: "unresolved", reason: "unsupported-source-export-target-derivation", packageName };
    target = `src/${target.slice(5, -3)}.ts`;
  } else if (!/^dist\/.+\.js$/u.test(target)) {
    return { kind: "unresolved", reason: "unsupported-dist-export-target", packageName };
  }
  return { kind: "file", file: abs(`${packageInfo.packagePath}/${target}`) };
}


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
    return `{${Object.keys(value).sort(compareText).map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(",")}}`;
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
  const name = packageRoot(spec);
  if (name.startsWith("@perfectman/")) return resolveWorkspaceSpecifier(spec, mode);
  if (isBuiltin(spec) || BUILTIN_SPECIFIERS.has(spec)) return { kind: "builtin", spec };
  return { kind: "external", spec, packageName: name };
}

function scanText(file, text) {
  const kind = file.endsWith(".ts") || file.endsWith(".tsx") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const runtimeEdges = [];
  const typeEdges = [];
  const dynamicImports = [];
  const ambientFindings = [];
  const hotelLexicalFindings = text.split(/\r?\n/u).flatMap((line, index) =>
    /(?:\bhotel\b|room-speech|split-pulse|scene-stall)/iu.test(line)
      ? [{ line: index + 1, text: line }]
      : []);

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

  // Direct/obvious ambient capability inventory. This is deliberately an AST
  // inventory, not negative-capability proof: indirect computation, prototype
  // mutation, host-provided malicious objects, and sufficiently transformed
  // code cannot be excluded lexically. The direct forms that are in scope are
  // fail-closed: process capability (not merely process.env), direct and
  // globalThis eval/fetch/WebSocket/require/createRequire/Function forms,
  // member/element/call spellings, simple aliases and object destructuring
  // aliases, aliases to globalThis itself, comma-sequence indirect eval, and
  // direct Reflect.apply/Reflect.construct laundering forms.
  const aliases = new Map();

  function accessChainWithoutAliases(expression) {
    if (ts.isParenthesizedExpression(expression)) return accessChainWithoutAliases(expression.expression);
    if (ts.isIdentifier(expression)) {
      const aliased = aliases.get(expression.text);
      return aliased ? { root: aliased.root, path: [...aliased.path] } : { root: expression.text, path: [] };
    }
    if (ts.isPropertyAccessExpression(expression)) {
      const base = accessChainWithoutAliases(expression.expression);
      return base ? { root: base.root, path: [...base.path, expression.name.text] } : null;
    }
    if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) {
      const base = accessChainWithoutAliases(expression.expression);
      return base ? { root: base.root, path: [...base.path, expression.argumentExpression.text] } : null;
    }
    return null;
  }

  function accessChain(expression) {
    if (ts.isParenthesizedExpression(expression)) return accessChain(expression.expression);
    if (ts.isIdentifier(expression)) {
      const aliased = aliases.get(expression.text);
      return aliased ? { root: aliased.root, path: [...aliased.path] } : { root: expression.text, path: [] };
    }
    if (ts.isPropertyAccessExpression(expression)) {
      const base = accessChain(expression.expression);
      return base ? { root: base.root, path: [...base.path, expression.name.text] } : null;
    }
    if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) {
      const base = accessChain(expression.expression);
      return base ? { root: base.root, path: [...base.path, expression.argumentExpression.text] } : null;
    }
    return null;
  }

  function processPath(chain) {
    if (!chain) return null;
    if (chain.root === "process") return chain.path;
    if (chain.root === "globalThis" && chain.path[0] === "process") return chain.path.slice(1);
    return null;
  }

  function globalCapability(chain) {
    if (!chain) return null;
    if (chain.path.length === 0 && ["eval", "fetch", "WebSocket", "require", "createRequire", "Function"].includes(chain.root)) return chain.root;
    if (chain.root === "globalThis" && chain.path.length === 1 && ["eval", "fetch", "WebSocket", "require", "createRequire", "Function"].includes(chain.path[0])) return chain.path[0];
    return null;
  }

  function reflectCapability(chain) {
    if (!chain) return null;
    if (chain.root === "Reflect" && ["apply", "construct"].includes(chain.path[0])) return `reflect-${chain.path[0]}`;
    if (chain.root === "globalThis" && chain.path[0] === "Reflect" && ["apply", "construct"].includes(chain.path[1])) return `reflect-${chain.path[1]}`;
    return null;
  }

  function processCapabilityKind(chain) {
    const pathAfterProcess = processPath(chain);
    if (!pathAfterProcess) return null;
    return pathAfterProcess[0] === "env" ? "process-env" : "process-capability";
  }

  function ambientCapability(chain) {
    if (!chain) return null;
    const processKind = processCapabilityKind(chain);
    if (processKind) return processKind;
    const capability = globalCapability(chain);
    if (capability) return `ambient-global:${capability}`;
    return reflectCapability(chain);
  }

  function bindingElementProperty(element) {
    if (element.propertyName === undefined) return ts.isIdentifier(element.name) ? element.name.text : null;
    if (ts.isIdentifier(element.propertyName) || ts.isStringLiteralLike(element.propertyName)) return element.propertyName.text;
    return null;
  }

  function collectAliases(node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const initializer = accessChainWithoutAliases(node.initializer);
      if (initializer && ts.isIdentifier(node.name)) {
        // Keep the complete direct chain. Thus process.exit, globalThis.eval,
        // and globalThis itself can all propagate through ordinary variables.
        aliases.set(node.name.text, initializer);
      }
      if (initializer && ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (!ts.isIdentifier(element.name)) continue;
          const property = bindingElementProperty(element);
          if (property === null) continue;
          const destructured = { root: initializer.root, path: [...initializer.path, property] };
          aliases.set(element.name.text, destructured);
          if (ambientCapability(destructured)) {
            ambientFindings.push({ kind: `destructured-${ambientCapability(destructured)}`, ...position(element) });
          }
        }
      }
    }
    ts.forEachChild(node, collectAliases);
  }
  collectAliases(sf);

  function isOutermostAccess(node) {
    const parent = node.parent;
    return !parent || !(
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === node
    );
  }

  function commaSequenceFinal(expression) {
    const unparenthesized = ts.isParenthesizedExpression(expression) ? expression.expression : expression;
    if (ts.isBinaryExpression(unparenthesized) && unparenthesized.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      const right = ts.isParenthesizedExpression(unparenthesized.right) ? unparenthesized.right.expression : unparenthesized.right;
      return ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.CommaToken ? commaSequenceFinal(right) : right;
    }
    return null;
  }

  function callCapability(expression) {
    const sequenceFinal = commaSequenceFinal(expression);
    if (sequenceFinal) {
      const sequenceChain = accessChain(sequenceFinal);
      if (globalCapability(sequenceChain) === "eval") return "indirect-eval";
    }
    const chain = accessChain(expression);
    if (!chain) return null;
    if (processCapabilityKind(chain)) return "process";
    const reflected = reflectCapability(chain);
    if (reflected) return reflected;
    const capability = globalCapability(chain);
    if (capability === "eval") return "eval";
    if (["fetch", "WebSocket", "require", "createRequire"].includes(capability)) return capability;
    return null;
  }

  function constructCapability(expression) {
    const chain = accessChain(expression);
    if (!chain) return null;
    if (globalCapability(chain) === "Function") return "new-function";
    if (globalCapability(chain) === "WebSocket") return "new-websocket";
    return null;
  }

  function walk(node) {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      dynamicImports.push({ ...position(node), text: node.getText(sf).slice(0, 160) });
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isOutermostAccess(node)) {
      const ambient = ambientCapability(accessChain(node));
      if (ambient) ambientFindings.push({ kind: ambient, ...position(node) });
    }
    if (ts.isCallExpression(node)) {
      const capability = callCapability(node.expression);
      if (capability) ambientFindings.push({ kind: `forbidden-call:${capability}`, ...position(node) });
    }
    if (ts.isNewExpression(node)) {
      const capability = constructCapability(node.expression);
      if (capability) ambientFindings.push({ kind: capability, ...position(node) });
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);
  return { runtimeEdges, typeEdges, dynamicImports, ambientFindings, hotelLexicalFindings };
}

function workloadEntry(mode) {
  const resolved = resolveWorkspaceSpecifier(WORKLOAD_ENTRY_SPECIFIER, mode);
  if (resolved.kind === "file") return rel(resolved.file);
  return `packages/measurement-workload/__unresolved-${mode}-entry-${resolved.reason}__`;
}

function packagePathForFile(fileRel) {
  const match = [...workspacePackages().values()]
    .map((info) => info.packagePath)
    .filter((packagePath) => fileRel === packagePath || fileRel.startsWith(`${packagePath}/`))
    .sort((a, b) => b.length - a.length)[0];
  return match ?? null;
}

function scanGraph(entries, mode) {
  const files = new Map();
  const externals = new Map();
  const builtins = new Map();
  const unresolved = [];
  const dynamicImports = [];
  const ambientFindings = [];
  const hotelLexicalFindings = [];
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
    for (const finding of scanned.hotelLexicalFindings) hotelLexicalFindings.push({ file: fileRel, ...finding });

    for (const edge of scanned.runtimeEdges) {
      const resolved = resolveSpecifier(file, edge.spec, mode);
      if (resolved.kind === "file") {
        const resolvedRel = rel(resolved.file);
        files.get(file).deps.push({ ...edge, resolved: resolvedRel });
        if (!files.has(resolved.file)) queue.push(resolved.file);
      } else if (resolved.kind === "external") {
        if (!externals.has(resolved.packageName)) externals.set(resolved.packageName, []);
        externals.get(resolved.packageName).push({ file: fileRel, line: edge.line, spec: edge.spec, importerPackage: packagePathForFile(fileRel) });
        files.get(file).deps.push({ ...edge, resolved: `external:${resolved.packageName}` });
      } else if (resolved.kind === "builtin") {
        if (!builtins.has(resolved.spec)) builtins.set(resolved.spec, []);
        builtins.get(resolved.spec).push({ file: fileRel, line: edge.line, spec: edge.spec });
        files.get(file).deps.push({ ...edge, resolved: resolved.spec });
        if (!ALLOWED_WORKLOAD_BUILTINS.has(resolved.spec)) {
          ambientFindings.push({ file: fileRel, line: edge.line, column: edge.column, kind: `unreviewed-builtin:${resolved.spec}` });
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
    const sortedUses = uses.sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
    if (!REVIEWED_MEASUREMENT_RUNTIME_EXTERNALS.has(name)) {
      forbiddenFindings.push({ kind: "unreviewed-runtime-external", package: name, uses: sortedUses });
    } else if (forbiddenExternal(name)) {
      forbiddenFindings.push({ kind: "forbidden-external", package: name, uses: sortedUses });
    }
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
    externals: Object.fromEntries([...externals.entries()].sort((a, b) => compareText(a[0], b[0])).map(([name, uses]) => [name, uses.sort((a, b) => compareText(a.file, b.file) || a.line - b.line)])),
    builtins: Object.fromEntries([...builtins.entries()].sort((a, b) => compareText(a[0], b[0])).map(([name, uses]) => [name, uses.sort((a, b) => compareText(a.file, b.file) || a.line - b.line)])),
    dynamicImports: dynamicImports.sort((a, b) => compareText(a.file, b.file) || a.line - b.line),
    ambientFindings: ambientFindings.sort((a, b) => compareText(a.file, b.file) || a.line - b.line),
    hotelLexicalFindings: hotelLexicalFindings.sort((a, b) => compareText(a.file, b.file) || a.line - b.line),
    unresolved: unresolved.sort((a, b) => compareText(String(a.file), String(b.file)) || (a.line ?? 0) - (b.line ?? 0)),
    forbiddenFindings,
    embeddedHotelFeatureFiles: embeddedHotelFeatureFiles.sort(compareText),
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

function externalProductionClosure(startPackagePath, lock, manifests, consistencyFailures) {
  const externals = new Map();
  const workspaceSeen = new Set();
  const externalSeen = new Set();
  const packagesByName = workspacePackages();
  const fail = (message) => consistencyFailures.add(`${startPackagePath}: ${message}`);

  function addExternal(name, version, dependencyPath, dependencyKind) {
    const key = lockKey(name, version);
    const baseKey = lockKey(name, stripPeerSuffix(version));
    const base = lock.packages?.[baseKey];
    if (!externals.has(key)) {
      if (!base) fail(`external production entry ${key} has no lockfile package resolution at ${baseKey}`);
      if (typeof base?.resolution?.integrity !== "string" || base.resolution.integrity.length === 0) {
        fail(`external production entry ${key} lacks exact lockfile resolution integrity`);
      }
      if (!Object.hasOwn(lock.snapshots ?? {}, key)) fail(`external production entry ${key} has no exact lockfile snapshot`);
      externals.set(key, {
        package: name,
        version,
        lockfileKey: key,
        resolutionIntegrity: base?.resolution?.integrity ?? null,
        dependencyKinds: [],
        dependencyPaths: [],
        forbidden: forbiddenExternal(name),
      });
    }
    const entry = externals.get(key);
    if (!entry.dependencyKinds.includes(dependencyKind)) entry.dependencyKinds.push(dependencyKind);
    entry.dependencyPaths.push(dependencyPath);
    if (externalSeen.has(key)) return;
    externalSeen.add(key);
    const snapshot = lock.snapshots?.[key];
    for (const section of ["dependencies", "optionalDependencies"]) {
      for (const [childName, childVersion] of Object.entries(snapshot?.[section] ?? {})) {
        addExternal(childName, String(childVersion), `${dependencyPath}>${childName}`, section);
      }
    }
  }

  function visitWorkspace(packagePath, dependencyPath) {
    if (workspaceSeen.has(packagePath)) return;
    workspaceSeen.add(packagePath);
    const manifest = manifests[packagePath];
    if (!manifest) {
      fail(`missing workspace manifest ${packagePath}`);
      return;
    }
    const importer = lock.importers?.[packagePath];
    if (!importer) fail(`lockfile lacks importer entry ${packagePath}`);
    for (const section of ["dependencies", "optionalDependencies"]) {
      for (const [name, spec] of Object.entries(manifest[section] ?? {})) {
        const locked = importer?.[section]?.[name];
        if (!locked) {
          fail(`lockfile importer ${packagePath} lacks ${section} entry ${name}`);
          continue;
        }
        if (locked.specifier !== spec) {
          fail(`lockfile importer ${packagePath} ${section}.${name} specifier ${JSON.stringify(locked.specifier)} does not exactly equal manifest specifier ${JSON.stringify(spec)}`);
        }
        if (typeof locked.version !== "string" || locked.version.length === 0) {
          fail(`lockfile importer ${packagePath} ${section}.${name} lacks an exact version`);
          continue;
        }
        if (spec === "workspace:*" || spec.startsWith("workspace:")) {
          const targetInfo = packagesByName.get(name);
          if (!targetInfo) {
            fail(`workspace dependency ${packagePath} ${section}.${name} has no workspace package manifest/name mapping`);
            continue;
          }
          if (!locked.version.startsWith("link:")) {
            fail(`workspace dependency ${packagePath} ${section}.${name} version ${locked.version} is not a workspace link`);
            continue;
          }
          const expectedLink = `link:${path.posix.relative(packagePath, targetInfo.packagePath)}`;
          const actualTarget = path.posix.normalize(path.posix.join(packagePath, locked.version.slice("link:".length)));
          if (locked.version !== expectedLink) {
            fail(`workspace dependency ${packagePath} ${section}.${name} importer link ${locked.version} does not exactly equal expected ${expectedLink}`);
          }
          if (actualTarget !== targetInfo.packagePath) {
            fail(`workspace dependency ${packagePath} ${section}.${name} link target ${actualTarget} does not resolve to ${targetInfo.packagePath}`);
          }
          visitWorkspace(targetInfo.packagePath, `${dependencyPath}>${name}`);
        } else {
          if (locked.version.startsWith("link:")) {
            fail(`external dependency ${packagePath} ${section}.${name} unexpectedly resolves to workspace link ${locked.version}`);
            continue;
          }
          addExternal(name, String(locked.version), `${dependencyPath}>${name}`, section);
        }
      }
    }
  }

  visitWorkspace(startPackagePath, startPackagePath);
  return [...externals.values()]
    .map((entry) => ({ ...entry, dependencyKinds: entry.dependencyKinds.sort(compareText), dependencyPaths: entry.dependencyPaths.sort(compareText) }))
    .sort((a, b) => compareText(a.lockfileKey, b.lockfileKey));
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
const env2 = globalThis.process.env.X;
const env3 = process["env"].X;
(0, eval)("1+1");
(0, globalThis.eval)("1+1");
globalThis.fetch("https://example.invalid");
const r = require; r("x");
const F = globalThis.Function; new F("return 1");
process.exit(1);
globalThis.process.exit(1);
const cp = process.getBuiltinModule("node:child_process");
const { env: destructuredEnv } = process; destructuredEnv.X;
const { fetch: destructuredFetch } = globalThis; destructuredFetch("https://example.invalid");
const mutationG = globalThis; mutationG.process.env.X;
Reflect.apply(eval, null, ["1+1"]);
Reflect.construct(Function, ["return 1"]);
`);
  const runtimeSpecs = scanned.runtimeEdges.map((edge) => edge.spec);
  const typeSpecs = scanned.typeEdges.map((edge) => edge.spec);
  const failures = [];
  if (!runtimeSpecs.includes("mixed")) failures.push("mixed value import was not a runtime edge");
  if (runtimeSpecs.includes("type-only") || runtimeSpecs.includes("type-export")) failures.push("type-only import/export became a runtime edge");
  if (!typeSpecs.includes("type-only") || !typeSpecs.includes("type-export") || !typeSpecs.includes("mixed")) failures.push("type closure edges missing");
  if (scanned.dynamicImports.length !== 1) failures.push("exactly one AST dynamic import was not detected");
  if (scanned.ambientFindings.filter((finding) => finding.kind === "process-env").length < 3) failures.push("direct/globalThis/element process.env ambient findings missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "process-capability")) failures.push("ordinary process capability ambient finding missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "forbidden-call:process")) failures.push("process call ambient finding missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "destructured-process-env")) failures.push("destructured process env ambient finding missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "destructured-ambient-global:fetch")) failures.push("destructured global fetch ambient finding missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "forbidden-call:indirect-eval")) failures.push("indirect eval ambient finding missing");
  if (scanned.ambientFindings.filter((finding) => finding.kind === "forbidden-call:indirect-eval").length < 2) failures.push("globalThis indirect eval ambient finding missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "forbidden-call:fetch")) failures.push("globalThis.fetch ambient finding missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "forbidden-call:require")) failures.push("require alias ambient finding missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "forbidden-call:reflect-apply")) failures.push("Reflect.apply ambient finding missing");
  if (!scanned.ambientFindings.some((finding) => finding.kind === "forbidden-call:reflect-construct")) failures.push("Reflect.construct ambient finding missing");
  return failures;
}

function buildInventory() {
  const selfTestFailures = selfTest();
  const source = scanGraph([workloadEntry("source")], "source");
  const dist = scanGraph([workloadEntry("dist")], "dist");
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
    "packages/server/tsconfig.json",
    "packages/eval/tsconfig.json",
    ...Object.keys(manifests).map((packagePath) => `${packagePath}/package.json`),
  ].filter((file, index, files) => files.indexOf(file) === index).map((file) => fileRecord(abs(file))).sort((a, b) => compareText(a.path, b.path));

  const workloadPackage = readJson(abs("packages/measurement-workload/package.json"));
  const runtimeExternalUses = new Map();
  for (const closure of [source, dist]) {
    for (const [name, uses] of Object.entries(closure.externals)) {
      for (const use of uses) {
        const importerKey = `${name}\0${use.importerPackage ?? "unknown"}`;
        if (!runtimeExternalUses.has(importerKey)) runtimeExternalUses.set(importerKey, { package: name, importerPackage: use.importerPackage ?? null });
      }
    }
  }
  const runtimeExternalPinMap = new Map();
  for (const use of runtimeExternalUses.values()) {
    const importer = use.importerPackage ? lock.importers?.[use.importerPackage] : null;
    const locked = importer?.dependencies?.[use.package]
      ?? importer?.optionalDependencies?.[use.package]
      ?? importer?.peerDependencies?.[use.package]
      ?? null;
    const version = locked?.version ?? null;
    const key = version ? lockKey(use.package, version) : null;
    const pinKey = `${use.package}\0${version ?? "missing"}`;
    if (!runtimeExternalPinMap.has(pinKey)) {
      const base = version ? lock.packages?.[lockKey(use.package, stripPeerSuffix(version))] : null;
      runtimeExternalPinMap.set(pinKey, {
        package: use.package,
        version,
        lockfileKey: key,
        resolutionIntegrity: base?.resolution?.integrity ?? null,
        importerPackages: [],
      });
    }
    const pin = runtimeExternalPinMap.get(pinKey);
    if (use.importerPackage && !pin.importerPackages.includes(use.importerPackage)) pin.importerPackages.push(use.importerPackage);
  }
  const runtimeExternalPins = [...runtimeExternalPinMap.values()]
    .map((pin) => ({ ...pin, importerPackages: pin.importerPackages.sort(compareText) }))
    .sort((a, b) => compareText(a.lockfileKey ?? `${a.package}\0missing`, b.lockfileKey ?? `${b.package}\0missing`));

  const productionConsistencyFailures = new Set();
  const surfaceProductionClosures = {
    "packages/server": externalProductionClosure("packages/server", lock, manifests, productionConsistencyFailures),
    "packages/eval": externalProductionClosure("packages/eval", lock, manifests, productionConsistencyFailures),
  };
  const workloadProductionClosure = externalProductionClosure("packages/measurement-workload", lock, manifests, productionConsistencyFailures);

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
      optionalDependencies: workloadPackage.optionalDependencies ?? {},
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
      consistencyFailures: [...productionConsistencyFailures].sort(compareText),
      strictPackageClosureAchieved: false,
      blocker: "@perfectman/server and @perfectman/eval remain legacy compatibility packages whose production manifests include SQLite/Discord/Ollama/provider/web-adjacent dependencies; strict package extraction is outside this lane's completed runtime closure",
    },
    residuals: {
      embeddedHotelFeatureFiles: [...new Set([...source.embeddedHotelFeatureFiles, ...dist.embeddedHotelFeatureFiles])].sort(compareText),
      hotelLexicalFindings: {
        source: source.hotelLexicalFindings,
        dist: dist.hotelLexicalFindings,
      },
      note: "lexical hotel-token inventory is an exact disclosure of matching lines, not semantic proof of feature coupling or non-coupling; comments and ordinary domain text are included by design. Structural hotel-conditioned cognition remains embedded in general runtime files. @perfectman/hotel, the server hotel facade, HTTP, SQLite, Discord, browser, video, puppeteer and dev tooling are absent from the enforced runtime closure as inventoried, but strict production package closure remains unachieved",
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
    requireKeys(`runtimeClosure.${mode}`, document?.runtimeClosure?.[mode], ["files", "edges", "typeEdges", "externals", "builtins", "dynamicImports", "ambientFindings", "hotelLexicalFindings", "unresolved", "forbiddenFindings", "embeddedHotelFeatureFiles"]);
  }
  requireKeys("residuals", document?.residuals, ["embeddedHotelFeatureFiles", "hotelLexicalFindings", "note"]);
  requireKeys("residuals.hotelLexicalFindings", document?.residuals?.hotelLexicalFindings, ["source", "dist"]);
  requireKeys("productionClosure", document?.productionClosure, ["workload", "measurementSurfaceHosts", "consistencyFailures", "strictPackageClosureAchieved", "blocker"]);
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
  for (const failure of inventory.productionClosure.consistencyFailures) failures.push(`production lockfile/importer consistency failure: ${failure}`);
  for (const entry of inventory.productionClosure.workload) {
    if (!REVIEWED_MEASUREMENT_RUNTIME_EXTERNALS.has(entry.package)) {
      failures.push(`workload production closure contains unreviewed external package ${entry.lockfileKey}`);
    }
    if (entry.forbidden) failures.push(`workload production closure contains forbidden package ${entry.lockfileKey}`);
    if (!entry.version || !entry.lockfileKey || !entry.resolutionIntegrity) {
      failures.push(`workload production closure entry ${entry.lockfileKey} lacks exact lockfile version/resolution integrity`);
    }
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
