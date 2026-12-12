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
/**
 * Exact runtime export surfaces of the reviewed pinned packages, transcribed
 * into executable policy rather than approximating every specifier as package
 * root. These are the Node 22 import-resolution surfaces for the locked
 * nanoid@5.1.16 and zod@4.6.7 packages used by this closure: exact keys map to
 * their runtime target after ordinary import/default condition selection;
 * types/browser/react-native/require conditions are not runtime import targets
 * here. The single zod trailing-star export is represented separately and is
 * further constrained to the exact runtime .js/.cjs locale files present in the
 * pinned package, so extensionless or nonexistent aliases do not masquerade as
 * loadable closure. This is deliberately narrow pinned-package policy, not
 * broad package-manager support.
 */
const ZOD_4_6_7_LOCALE_STEMS = [
  "ar", "az", "be", "bg", "bn", "ca", "ckb", "cs", "da", "de", "el", "en", "eo", "es", "fa", "fi",
  "fr", "fr-CA", "gu", "he", "hi", "hr", "hu", "hy", "id", "index", "is", "it", "ja", "ka", "kh", "km",
  "kn", "ko", "lt", "mk", "ms", "ne", "nl", "nn", "no", "ota", "pl", "ps", "pt", "pt-BR", "ro", "ru",
  "sk", "sl", "sv", "ta", "tg", "th", "tk", "tr", "ua", "uk", "ur", "uz", "vi", "yo", "zh-CN", "zh-TW",
];
const REVIEWED_EXTERNAL_EXPORT_TARGETS = {
  nanoid: {
    lockedVersion: "5.1.16",
    exact: {
      ".": "./index.js",
      "./non-secure": "./non-secure/index.js",
      "./package.json": "./package.json",
    },
    patterns: [],
  },
  zod: {
    lockedVersion: "4.6.7",
    exact: {
      ".": "./index.js",
      "./compile": "./compile.js",
      "./locales": "./locales/index.js",
      "./mini": "./mini/index.js",
      "./package.json": "./package.json",
      "./v3": "./v3/index.js",
      "./v4": "./v4/index.js",
      "./v4-mini": "./v4-mini/index.js",
      "./v4/core": "./v4/core/index.js",
      "./v4/locales": "./v4/locales/index.js",
      "./v4/mini": "./v4/mini/index.js",
    },
    patterns: [
      {
        key: "./v4/locales/*",
        target: "./v4/locales/*",
        allowedReplacements: new Set(ZOD_4_6_7_LOCALE_STEMS.flatMap((stem) => [`${stem}.js`, `${stem}.cjs`])),
      },
    ],
  },
};
const BUILTIN_SPECIFIERS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

const workspacePackageCache = new Map();

function workspacePackages() {
  if (workspacePackageCache.has("all")) return workspacePackageCache.get("all");
  const packages = new Map();
  const duplicateNames = new Map();
  for (const entry of fs.readdirSync(abs("packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packagePath = `packages/${entry.name}`;
    const manifestPath = abs(`${packagePath}/package.json`);
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (typeof manifest.name !== "string") continue;
    if (packages.has(manifest.name)) {
      const firstPath = packages.get(manifest.name).packagePath;
      if (!duplicateNames.has(manifest.name)) duplicateNames.set(manifest.name, [firstPath]);
      duplicateNames.get(manifest.name).push(packagePath);
    } else {
      packages.set(manifest.name, { packagePath, manifest });
    }
  }
  workspacePackageCache.set("all", packages);
  workspacePackageCache.set("duplicates", duplicateNames);
  return packages;
}

function workspaceDuplicateNames() {
  workspacePackages();
  return workspacePackageCache.get("duplicates") ?? new Map();
}

function unsupportedExports(reason) {
  return { unsupported: reason };
}

function canonicalPackageExportTarget(target) {
  // Package export targets are resolved lexically before path.join. Accept only
  // an already-canonical POSIX relative spelling so normalization cannot turn a
  // declared dist target into a different inventoried file. This deliberately
  // rejects empty/dot/dotdot segments, repeated separators, backslashes,
  // percent-encoded lexical aliases, URL-significant/query/fragment characters,
  // whitespace/control/non-ASCII characters, drive/stream-like colons, and
  // dot-only/trailing-dot aliases even when a particular host runtime or
  // filesystem would treat some of them as ordinary filenames.
  if (!target.startsWith("./")) return false;
  if (/[^\x21-\x7e]/u.test(target) || /[\\%:?#]/u.test(target)) return false;
  const segments = target.split("/");
  if (segments[0] !== "." || segments.length < 3) return false;
  return segments.slice(1).every((segment) =>
    segment.length > 0
    && !/^\.+$/u.test(segment)
    && !segment.endsWith(".")
    && !/^[A-Za-z]:$/u.test(segment)
  );
}

function exportTargetValue(value) {
  if (typeof value === "string") {
    if (!value.startsWith("./")) return unsupportedExports("export-target-not-relative");
    if (value.includes("*")) return unsupportedExports("pattern-export-unsupported");
    if (!canonicalPackageExportTarget(value)) return unsupportedExports("noncanonical-export-target");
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
  if (workspaceDuplicateNames().has(packageName)) return { kind: "unresolved", reason: "duplicate-workspace-package-name", packageName };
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

function canonicalExternalSubpath(spec, packageName) {
  // This is the exact lexical subpath authority for the two pinned reviewed
  // packages. It is not general npm specifier support: non-ASCII, percent,
  // backslash, URL-significant, empty, dot, parent, repeated-separator, and
  // trailing-separator spellings are fail-closed even when some filesystem or
  // downstream normalizer might alias them. The runtime package export key is
  // "." for the package root and otherwise exactly "./" plus the canonical
  // specifier suffix.
  if (spec === packageName) return { subpath: "." };
  const suffix = spec.slice(packageName.length);
  if (!suffix.startsWith("/")) return { invalid: "external-subpath-does-not-start-after-package-name" };
  if (suffix.endsWith("/")) return { invalid: "external-subpath-trailing-separator" };
  if (/[^\x21-\x7e]/u.test(suffix) || /[\\%:?#]/u.test(suffix)) return { invalid: "external-subpath-noncanonical-character" };
  const segments = suffix.slice(1).split("/");
  if (segments.some((segment) => segment.length === 0)) return { invalid: "external-subpath-empty-or-repeated-separator-segment" };
  if (segments.some((segment) => segment === "." || segment === "..")) return { invalid: "external-subpath-dot-or-parent-segment" };
  if (segments.some((segment) => /^\.+$/u.test(segment) || segment.endsWith("."))) return { invalid: "external-subpath-dot-alias-segment" };
  return { subpath: `.${suffix}` };
}

function resolveReviewedExternalSubpath(spec, packageName) {
  if (!REVIEWED_MEASUREMENT_RUNTIME_EXTERNALS.has(packageName)) return { ok: true, subpath: null, target: null };
  const lexical = canonicalExternalSubpath(spec, packageName);
  if (lexical.invalid) return { ok: false, reason: lexical.invalid };
  const surface = REVIEWED_EXTERNAL_EXPORT_TARGETS[packageName];
  const exactTarget = surface.exact[lexical.subpath];
  if (exactTarget !== undefined) return { ok: true, subpath: lexical.subpath, target: exactTarget };
  for (const pattern of surface.patterns) {
    const star = pattern.key.indexOf("*");
    const prefix = pattern.key.slice(0, star);
    const suffix = pattern.key.slice(star + 1);
    if (!lexical.subpath.startsWith(prefix) || !lexical.subpath.endsWith(suffix)) continue;
    const replacement = lexical.subpath.slice(prefix.length, lexical.subpath.length - suffix.length);
    if (replacement.length === 0) return { ok: false, reason: "external-pattern-subpath-empty-star" };
    const replacementSegments = replacement.split("/");
    if (replacementSegments.some((segment) => segment.length === 0 || segment === "." || segment === ".." || /^\.+$/u.test(segment) || segment.endsWith("."))) {
      return { ok: false, reason: "external-pattern-subpath-noncanonical-star" };
    }
    if (!pattern.allowedReplacements.has(replacement)) {
      return { ok: false, reason: "external-pattern-subpath-target-not-in-pinned-package" };
    }
    return { ok: true, subpath: lexical.subpath, target: pattern.target.replace("*", replacement) };
  }
  return { ok: false, reason: "external-subpath-not-exported-by-reviewed-pinned-package" };
}

function sourceExtensionSubstitutionCandidates(base) {
  // TypeScript NodeNext performs extension substitution before considering a
  // literal JavaScript file as a source-resolution fallback. The authoritative
  // implementation file for `./x.js` is therefore `x.ts` when both exist (and
  // likewise for the jsx/mjs/cjs families). Reversing this order inventories
  // the wrong module and can omit the forbidden transitive closure of the file
  // TypeScript actually selects. Dist mode deliberately does not use this
  // function: executable native ESM honors the literal specifier instead.
  if (base.endsWith(".jsx")) return [base.replace(/\.jsx$/u, ".tsx"), base.replace(/\.jsx$/u, ".ts")];
  if (base.endsWith(".mjs")) return [base.replace(/\.mjs$/u, ".mts")];
  if (base.endsWith(".cjs")) return [base.replace(/\.cjs$/u, ".cts")];
  if (base.endsWith(".js")) return [base.replace(/\.js$/u, ".ts"), base.replace(/\.js$/u, ".tsx")];
  return [];
}

function resolveRelative(importer, spec, mode) {
  const base = path.resolve(path.dirname(importer), spec);
  let candidates;
  if (mode === "dist") {
    // Executable native ESM is exact-runtime resolution. TypeScript source
    // substitution must never rewrite a dist specifier away from the literal
    // file that Node would load.
    candidates = [base, `${base}.js`, path.join(base, "index.js")];
  } else {
    const substitutions = sourceExtensionSubstitutionCandidates(base);
    if (substitutions.length > 0) {
      // For explicit JavaScript-family spellings, TypeScript's same-stem
      // implementation substitution is authoritative. The literal JavaScript
      // path remains only as a conservative fallback when no implementation
      // substitution exists. Declaration files are never treated as runtime
      // implementation closure, and extensionless/directory cases remain
      // deliberately narrow and fail closed.
      candidates = [...substitutions, base];
    } else {
      candidates = [
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.mts`,
        `${base}.cts`,
        base,
        path.join(base, "index.ts"),
        path.join(base, "index.tsx"),
        path.join(base, "index.mts"),
        path.join(base, "index.cts"),
      ];
    }
  }
  const found = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  return found ?? null;
}

function lockedRuntimeExternalVersion(lock, importer, packageName) {
  const importerPackage = packagePathForFile(rel(importer));
  const importerEntry = importerPackage ? lock?.importers?.[importerPackage] : null;
  const locked = importerEntry?.dependencies?.[packageName]
    ?? importerEntry?.optionalDependencies?.[packageName]
    ?? importerEntry?.peerDependencies?.[packageName]
    ?? null;
  if (typeof locked?.version !== "string" || locked.version.length === 0) return null;
  return stripPeerSuffix(locked.version);
}

function resolveSpecifier(importer, spec, mode, lock) {
  if (spec.startsWith(".")) {
    const resolved = resolveRelative(importer, spec, mode);
    if (!resolved) return { kind: "unresolved", reason: "unresolved-relative" };
    // Package boundaries are export-surface boundaries. A relative specifier is
    // legitimate only inside the same workspace package; otherwise it would be
    // a package-internal bypass around @perfectman/*/measurement exports even
    // when the target file is visible in the inventory.
    const importerPackage = packagePathForFile(rel(importer));
    const targetPackage = packagePathForFile(rel(resolved));
    if (importerPackage === null || targetPackage === null || importerPackage !== targetPackage) {
      return {
        kind: "unresolved",
        reason: `cross-package-relative-export-bypass:${importerPackage ?? "outside-workspace"}->${targetPackage ?? "outside-workspace"}`,
      };
    }
    return { kind: "file", file: resolved };
  }
  const name = packageRoot(spec);
  if (name.startsWith("@perfectman/")) return resolveWorkspaceSpecifier(spec, mode);
  if (isBuiltin(spec) || BUILTIN_SPECIFIERS.has(spec)) return { kind: "builtin", spec };
  const externalSubpath = resolveReviewedExternalSubpath(spec, name);
  if (!externalSubpath.ok) return { kind: "unresolved", reason: externalSubpath.reason };
  if (REVIEWED_MEASUREMENT_RUNTIME_EXTERNALS.has(name)) {
    const expectedVersion = REVIEWED_EXTERNAL_EXPORT_TARGETS[name].lockedVersion;
    const lockedVersion = lockedRuntimeExternalVersion(lock, importer, name);
    if (lockedVersion !== expectedVersion) {
      return { kind: "unresolved", reason: `reviewed-external-version-mismatch:${name}@${lockedVersion ?? "missing"}-not-${expectedVersion}` };
    }
  }
  return { kind: "external", spec, packageName: name };
}

function scanText(file, text) {
  let kind = ts.ScriptKind.JS;
  if (file.endsWith(".tsx")) kind = ts.ScriptKind.TSX;
  else if (file.endsWith(".jsx")) kind = ts.ScriptKind.JSX;
  else if (/\.(?:ts|mts|cts)$/u.test(file)) kind = ts.ScriptKind.TS;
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
            else if (clause.namedBindings.elements.length === 0) {
              // `import {} from "x"` binds no names, but in native ESM the
              // module is still resolved, loaded, and instantiated together
              // with its entire transitive closure. The empty elements array
              // must never erase this runtime edge. Only a whole-clause
              // `import type` marker (handled above) makes it type-only.
              runtime = true;
            } else {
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
      // `export {} from "x"` re-exports no names, but in native ESM the module
      // is still resolved, loaded, and instantiated with its transitive
      // closure. Only nonempty named export clauses participate in the
      // per-specifier type-only distinction; the empty clause stays runtime
      // unless the whole statement is `export type`.
      if (runtime && st.exportClause && ts.isNamedExports(st.exportClause) && st.exportClause.elements.length > 0) {
        runtime = st.exportClause.elements.some((element) => !element.isTypeOnly);
        type ||= st.exportClause.elements.some((element) => element.isTypeOnly);
      }
      addImportLike(st.moduleSpecifier.text, st.moduleSpecifier, runtime, type);
    }
  }

  // Fail-closed ambient-root policy. The measurement closure has no legitimate
  // runtime use of process/global/evaluation/transport/module-loader roots, so
  // any executable identifier reference to one is forbidden without trying to
  // chase aliases, destructuring, callbacks, reflection, optional chains, or
  // scope. This is deliberately conservative and non-flow-sensitive: a local
  // binding that merely shadows one of these names is rejected too. That false
  // positive is preferable to laundering because the closure currently needs
  // none of these names. This remains an AST inventory, not universal negative
  // proof: indirect string computation, prototype mutation, host-provided
  // malicious objects, and sufficiently transformed code cannot be excluded
  // lexically. Object/type member keys are not references merely because their
  // property spelling matches a root (for example the measurement surface's
  // eval property); shorthand properties and binding identifiers remain refs.
  const AMBIENT_ROOTS = new Set(["process", "global", "globalThis", "eval", "Function", "Reflect", "fetch", "WebSocket", "require", "createRequire"]);

  function isPropertyKeyRatherThanReference(node) {
    const parent = node.parent;
    if (!parent) return false;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
    if ((ts.isPropertyAssignment(parent)
      || ts.isPropertySignature(parent)
      || ts.isMethodSignature(parent)
      || ts.isPropertyDeclaration(parent)
      || ts.isMethodDeclaration(parent)
      || ts.isGetAccessorDeclaration(parent)
      || ts.isSetAccessorDeclaration(parent)
      || ts.isEnumMember(parent)) && parent.name === node) return true;
    // In `export { local as eval }` the right-hand name is only an export key.
    // Shorthand runtime `export { eval }` has no propertyName and remains a
    // local use, but an explicit per-specifier type export does not create or
    // read a runtime binding.
    if (ts.isExportSpecifier(parent) && parent.propertyName !== undefined && parent.name === node) return true;
    if (ts.isExportSpecifier(parent) && parent.name === node && parent.isTypeOnly) return true;
    // In `import { eval as local }` the left-hand name is only the imported key.
    if (ts.isImportSpecifier(parent) && parent.propertyName === node) return true;
    // In mixed imports such as `import { type process, nanoid }`, a specifier
    // explicitly marked `type` creates no runtime binding at all. Suppress that
    // type-only spelling while leaving shorthand/aliased runtime imports such as
    // `import { process }` and `import { x as process }` fail-closed references.
    if (ts.isImportSpecifier(parent) && parent.name === node && parent.isTypeOnly) return true;
    // Type-only import-equals and pure type binding declarations do not create
    // runtime bindings either. Suppressing only their declaration names does
    // not suppress later executable uses of the same spelling.
    if (ts.isImportEqualsDeclaration(parent) && parent.name === node && parent.isTypeOnly) return true;
    if ((ts.isTypeAliasDeclaration(parent) || ts.isInterfaceDeclaration(parent) || ts.isTypeParameterDeclaration(parent)) && parent.name === node) return true;
    return false;
  }

  function isTypeOnlyImportExport(node) {
    if (ts.isImportDeclaration(node)) return node.importClause?.isTypeOnly === true;
    if (ts.isExportDeclaration(node)) return node.isTypeOnly === true;
    return false;
  }

  function isExecutableConstructorRead(node) {
    // The measurement closure has no legitimate runtime use of constructor.
    // Rejecting executable constructor member/destructuring reads and direct
    // constructor-named property-descriptor reflection closes the ordinary
    // prototype-chain route to the real Function constructor without claiming
    // proof against string composition or host-object attacks.
    // Object literal/type member keys are not reads and remain accepted; type
    // positions are suppressed by the caller's inType tracking.
    if (ts.isPropertyAccessExpression(node) && node.name.text === "constructor") return true;
    if (ts.isElementAccessExpression(node)
      && ts.isStringLiteralLike(node.argumentExpression)
      && node.argumentExpression.text === "constructor") return true;
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const propertyName = node.propertyName ?? node.name;
      if ((ts.isIdentifier(propertyName) || ts.isStringLiteralLike(propertyName)) && propertyName.text === "constructor") return true;
      if (ts.isComputedPropertyName(propertyName)
        && ts.isStringLiteralLike(propertyName.expression)
        && propertyName.expression.text === "constructor") return true;
    }
    if (ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && ["getOwnPropertyDescriptor", "defineProperty"].includes(node.expression.name.text)
      && node.arguments.some((argument) => ts.isStringLiteralLike(argument) && argument.text === "constructor")) return true;
    return false;
  }

  function scanImportEquals(node) {
    if (!ts.isExternalModuleReference(node.moduleReference)) return;
    // TypeScript's static `import x = require("...")` is a real runtime
    // module edge even though the `require` spelling is part of the import
    // grammar rather than an executable identifier reference. TypeScript's
    // explicit `import type x = require("...")` form remains type-only. This
    // scan is deliberately AST-deep rather than statement-top-level-only:
    // TypeScript also parses import-equals declarations inside namespaces.
    const expression = node.moduleReference.expression;
    if (ts.isStringLiteralLike(expression)) {
      addImportLike(expression.text, expression, !node.isTypeOnly, node.isTypeOnly);
    } else {
      // Error-tolerant TypeScript parsing can produce a nonliteral external
      // module reference even though valid TypeScript require-import syntax
      // is string-literal-only. Never invent a specifier for it and never
      // silently omit it from the exact source inventory.
      ambientFindings.push({ kind: "unsupported-import-equals-module-reference", ...position(node.moduleReference) });
    }
  }

  function walk(node, inType = false) {
    const nowInType = inType || ts.isTypeNode(node) || isTypeOnlyImportExport(node);
    if (ts.isImportEqualsDeclaration(node)) scanImportEquals(node);
    if (ts.isImportTypeNode(node)) {
      // Inline type-position imports are type inventory edges, never runtime
      // closure. Their LiteralType wrapper is the TypeScript 5.x AST shape;
      // accept a direct string-literal argument too for parser-compatible
      // robustness without turning nonliteral/computed forms into inventory.
      const literal = ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument;
      if (ts.isStringLiteralLike(literal)) {
        typeEdges.push({ spec: literal.text, ...position(node) });
      } else {
        ambientFindings.push({ kind: "unsupported-inline-import-type-module-reference", ...position(node) });
      }
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      dynamicImports.push({ ...position(node), text: node.getText(sf).slice(0, 160) });
    }
    if (!nowInType && isExecutableConstructorRead(node)) {
      ambientFindings.push({ kind: "ambient-constructor-prototype-access", ...position(node) });
    }
    if (!nowInType && ts.isIdentifier(node) && AMBIENT_ROOTS.has(node.text) && !isPropertyKeyRatherThanReference(node)) {
      ambientFindings.push({ kind: `ambient-root:${node.text}`, ...position(node) });
    }
    ts.forEachChild(node, (child) => walk(child, nowInType));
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

function ancestorPathSubstitution(file) {
  // lstat every path component inside the inventory root without following
  // symlinks. The final file has its own exact single-link regular-file check
  // below; this control covers otherwise invisible substitution of workspace,
  // package, src, and dist ancestor directories. Components above ROOT are the
  // caller's checkout/tempdir placement, not inventory content: macOS commonly
  // implements /var as a symlink, and rejecting that environmental ancestor
  // would make every temporary fixture fail without adding closure evidence.
  const relative = path.relative(ROOT, file);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return "outside-inventory-root";
  let current = ROOT;
  const components = relative.split(path.sep).filter((component) => component.length > 0);
  for (const component of components.slice(0, -1)) {
    current = path.join(current, component);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return `missing-ancestor:${rel(current)}`;
    }
    if (stat.isSymbolicLink()) return `symlinked-ancestor:${rel(current)}`;
    if (!stat.isDirectory()) return `non-directory-ancestor:${rel(current)}`;
  }
  return null;
}

function scanGraph(entries, mode, lock) {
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
    const substitution = ancestorPathSubstitution(file);
    if (substitution !== null) {
      unresolved.push({ file: rel(file), reason: `path-substitution:${substitution}` });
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
      const resolved = resolveSpecifier(file, edge.spec, mode, lock);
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

function parseVersionCoreAt(text, start) {
  const match = /^([0-9]+)\.([0-9]+)\.([0-9]+)/u.exec(text.slice(start));
  if (!match) return null;
  if (match.slice(1).some((component) => component.length > 1 && component.startsWith("0"))) return null;
  return {
    components: [BigInt(match[1]), BigInt(match[2]), BigInt(match[3])],
    baseVersion: match[0],
    end: start + match[0].length,
  };
}

function parsePeerGroup(text, start) {
  if (text[start] !== "(") return null;
  let position = start + 1;
  const nameMatch = /^(?:@[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+|[A-Za-z0-9._~-]+)@/u.exec(text.slice(position));
  if (!nameMatch) return null;
  const peerName = nameMatch[0].slice(0, -1);
  position += nameMatch[0].length;
  const versionStart = position;
  const core = parseVersionCoreAt(text, position);
  if (!core) return null;
  position = core.end;
  while (text[position] === "(") {
    const nested = parsePeerGroup(text, position);
    if (!nested) return null;
    position = nested.end;
  }
  if (text[position] !== ")") return null;
  return {
    peer: `${peerName}@${text.slice(versionStart, position)}`,
    end: position + 1,
  };
}

// Validate the concrete pnpm peer-suffix grammar used in this lockfile instead
// of blindly stripping a trailing parenthesis pair. The supported production
// version contract remains exact x.y.z; each suffix is one or more nonempty,
// balanced parenthesized peerName@x.y.z occurrences, recursively allowing the
// same concrete peer suffixes on those peer versions. Anything empty,
// unbalanced, malformed, prerelease/range-like, or otherwise outside that
// documented subset is rejected rather than approximated.
function parsePeerSuffixedVersion(version) {
  const text = String(version);
  const core = parseVersionCoreAt(text, 0);
  if (!core) return null;
  let position = core.end;
  const peers = [];
  while (position < text.length) {
    const group = parsePeerGroup(text, position);
    if (!group) return null;
    peers.push(group.peer);
    position = group.end;
  }
  return { baseVersion: core.baseVersion, components: core.components, peers };
}

function stripPeerSuffix(version) {
  return parsePeerSuffixedVersion(version)?.baseVersion ?? null;
}

function lockKey(name, version) {
  return `${name}@${version}`;
}

function parseSimpleVersion(version) {
  const parsed = parseVersionCoreAt(String(version), 0);
  return parsed !== null && parsed.end === String(version).length ? parsed.components : null;
}

function compareSimpleVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] < right[index]) return -1;
    if (left[index] > right[index]) return 1;
  }
  return 0;
}

// This repository intentionally uses only exact x.y.z, caret x.y.z, and
// workspace:* production specifiers. Do not pretend to solve arbitrary semver:
// every other range/operator is a consistency failure rather than a guess.
function simpleVersionSatisfiesSpecifier(specifier, lockedVersionWithPeerSuffix) {
  const parsedLocked = parsePeerSuffixedVersion(lockedVersionWithPeerSuffix);
  if (!parsedLocked) return { ok: false, reason: `unsupported, malformed, or non-exact locked version/peer suffix ${JSON.stringify(lockedVersionWithPeerSuffix)}` };
  const lockedVersion = parsedLocked.baseVersion;
  const locked = parsedLocked.components;
  if (specifier.startsWith("^")) {
    const base = parseSimpleVersion(specifier.slice(1));
    if (!base) return { ok: false, reason: `unsupported caret specifier ${JSON.stringify(specifier)}` };
    if (compareSimpleVersions(locked, base) < 0) return { ok: false, reason: `locked version ${lockedVersion} is below caret base ${specifier}` };
    const upper = [...base];
    if (base[0] > 0n) {
      upper[0] += 1n; upper[1] = 0n; upper[2] = 0n;
    } else if (base[1] > 0n) {
      upper[1] += 1n; upper[2] = 0n;
    } else {
      upper[2] += 1n;
    }
    if (compareSimpleVersions(locked, upper) >= 0) return { ok: false, reason: `locked version ${lockedVersion} is outside caret specifier ${specifier}` };
    return { ok: true };
  }
  const exact = parseSimpleVersion(specifier);
  if (!exact) return { ok: false, reason: `unsupported production specifier ${JSON.stringify(specifier)}` };
  if (compareSimpleVersions(locked, exact) !== 0) return { ok: false, reason: `locked version ${lockedVersion} does not exactly equal specifier ${specifier}` };
  return { ok: true };
}

function externalProductionClosure(startPackagePath, lock, manifests, consistencyFailures) {
  const externals = new Map();
  const workspaceSeen = new Set();
  const externalSeen = new Set();
  const packagesByName = workspacePackages();
  const fail = (message) => consistencyFailures.add(`${startPackagePath}: ${message}`);
  for (const [name, paths] of workspaceDuplicateNames()) {
    fail(`duplicate workspace package name ${name} is ambiguous across ${paths.sort().join(", ")}`);
  }

  function addExternal(name, version, dependencyPath, dependencyKind) {
    const key = lockKey(name, version);
    const parsedVersion = parsePeerSuffixedVersion(version);
    if (!parsedVersion) {
      fail(`external production entry ${key} has an unsupported, malformed, or non-exact version/peer suffix`);
    }
    const baseKey = lockKey(name, parsedVersion?.baseVersion ?? version);
    const base = parsedVersion ? lock.packages?.[baseKey] : null;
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
      for (const name of Object.keys(importer?.[section] ?? {})) {
        if (!Object.hasOwn(manifest[section] ?? {}, name)) {
          fail(`lockfile importer ${packagePath} has unexplained ${section} entry ${name} absent from the manifest`);
        }
      }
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
          if (spec !== "workspace:*") {
            fail(`workspace dependency ${packagePath} ${section}.${name} uses unsupported workspace specifier ${JSON.stringify(spec)}`);
            continue;
          }
          if (workspaceDuplicateNames().has(name)) {
            fail(`workspace dependency ${packagePath} ${section}.${name} has ambiguous duplicate workspace package name mapping`);
            continue;
          }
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
          const satisfaction = simpleVersionSatisfiesSpecifier(spec, locked.version);
          if (!satisfaction.ok) {
            fail(`lockfile importer ${packagePath} ${section}.${name} version/specifier inconsistency: ${satisfaction.reason}`);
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
import {} from "empty-import-fixture";
import { } from "empty-spaced-import-fixture";
import /*comment*/ {} /*comment*/ from "empty-comment-import-fixture";
import type {} from "empty-type-import-fixture";
export {} from "empty-export-fixture";
export { } from "empty-spaced-export-fixture";
export /*comment*/ {} /*comment*/ from "empty-comment-export-fixture";
export type {} from "empty-type-export-fixture";
import runtimeEquals = require("runtime-equals");
import type typeEquals = require("type-equals");
namespace ImportEqualsNestedFixture { import nestedRuntimeEquals = require("nested-runtime-equals"); export const nestedUse = nestedRuntimeEquals; }
export type { Z } from "type-export";
type InlineImportTypeFixture = import("inline-type-fixture").InlineType;
void (0 as unknown as InlineImportTypeFixture | undefined);
void runtimeEquals;
type TypeEqualsUse = typeof typeEquals;
void (0 as unknown as TypeEqualsUse | undefined);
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
const mutationNodeGlobal = global; mutationNodeGlobal.process.env.X;
global.process.exit(1);
global["process"].exit(1);
global.fetch("https://example.invalid");
global.eval("1+1");
const cpThroughGlobal = global.process.getBuiltinModule("node:child_process"); cpThroughGlobal.execSync("true");
const FThroughGlobal = global.Reflect.construct(global.Function, ["return 1"]); FThroughGlobal();
Reflect.apply(eval, null, ["1+1"]);
Reflect.construct(Function, ["return 1"]);
new WebSocket("wss://example.invalid");
const mutationCreateRequireAlias = createRequire; mutationCreateRequireAlias("node:module");
const mutationConstructorArrow = (() => 0).constructor;
const mutationConstructorAsync = (async () => 0).constructor;
const mutationConstructorGenerator = (function* () { yield 0; }).constructor;
const mutationConstructorAsyncGenerator = (async function* () { yield 0; }).constructor;
const mutationConstructorString = "".constructor.constructor;
const mutationConstructorObject = ({}).constructor.constructor;
const mutationConstructorElement = (() => 0)["constructor"];
const { constructor: mutationConstructorDestructured } = (() => 0);
const { "constructor": mutationConstructorLiteralDestructured } = (() => 0);
const { ["constructor"]: mutationConstructorComputedDestructured } = (() => 0);
const mutationConstructorDescriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(() => 0), "constructor");
void mutationConstructorDescriptor;
const mutationConstructorDefine = Object.defineProperty({}, "constructor", { value: 1 });
void mutationConstructorDefine;
void mutationConstructorArrow; void mutationConstructorAsync; void mutationConstructorGenerator; void mutationConstructorAsyncGenerator;
void mutationConstructorString; void mutationConstructorObject; void mutationConstructorElement; void mutationConstructorDestructured;
void mutationConstructorLiteralDestructured; void mutationConstructorComputedDestructured;
const surface = { eval: 1 };
const typedSurface = surface;
export { typedSurface as eval };
`);
  const runtimeSpecs = scanned.runtimeEdges.map((edge) => edge.spec);
  const typeSpecs = scanned.typeEdges.map((edge) => edge.spec);
  const failures = [];
  if (!runtimeSpecs.includes("mixed")) failures.push("mixed value import was not a runtime edge");
  if (!runtimeSpecs.includes("runtime-equals")) failures.push("runtime import-equals require was not a runtime edge");
  if (!runtimeSpecs.includes("nested-runtime-equals")) failures.push("namespace-nested runtime import-equals require was not a runtime edge");
  for (const emptySpec of ["empty-import-fixture", "empty-spaced-import-fixture", "empty-comment-import-fixture", "empty-export-fixture", "empty-spaced-export-fixture", "empty-comment-export-fixture"]) {
    if (!runtimeSpecs.includes(emptySpec)) failures.push(`empty named-clause module dependency ${emptySpec} was not a runtime edge`);
  }
  if (runtimeSpecs.includes("type-only") || runtimeSpecs.includes("type-export") || runtimeSpecs.includes("type-equals") || runtimeSpecs.includes("inline-type-fixture")
    || runtimeSpecs.includes("empty-type-import-fixture") || runtimeSpecs.includes("empty-type-export-fixture")) failures.push("type-only import/export became a runtime edge");
  if (!typeSpecs.includes("type-only") || !typeSpecs.includes("type-export") || !typeSpecs.includes("mixed") || !typeSpecs.includes("type-equals") || !typeSpecs.includes("inline-type-fixture")
    || !typeSpecs.includes("empty-type-import-fixture") || !typeSpecs.includes("empty-type-export-fixture")) failures.push("type closure edges missing");
  const malformedImportEqualsScan = scanText(fixture, "import malformedEquals = require(computedSpecifier);");
  if (!malformedImportEqualsScan.ambientFindings.some((finding) => finding.kind === "unsupported-import-equals-module-reference")) {
    failures.push("nonliteral import-equals module reference did not fail closed");
  }
  const malformedInlineImportTypeScan = scanText(fixture, "type MalformedInline = import(computedSpecifier).Type;");
  if (!malformedInlineImportTypeScan.ambientFindings.some((finding) => finding.kind === "unsupported-inline-import-type-module-reference")) {
    failures.push("nonliteral inline import-type module reference did not fail closed");
  }
  if (scanned.dynamicImports.length !== 1) failures.push("exactly one AST dynamic import was not detected");
  for (const root of ["process", "global", "globalThis", "eval", "Function", "Reflect", "fetch", "WebSocket", "require", "createRequire"]) {
    if (!scanned.ambientFindings.some((finding) => finding.kind === `ambient-root:${root}`)) failures.push(`ambient root ${root} finding missing`);
  }
  // Two executable eval identifier references exist (`(0, eval)` and the
  // Reflect.apply argument). The object literal key and export alias spelling
  // eval are property/export names, not identifier references, and must not add
  // a third finding.
  if (scanned.ambientFindings.filter((finding) => finding.kind === "ambient-root:eval").length !== 2) {
    failures.push("eval property/export key distinction failed");
  }
  if (scanned.ambientFindings.filter((finding) => finding.kind === "ambient-constructor-prototype-access").length < 8) {
    failures.push("constructor member/element/destructuring prototype-access findings missing");
  }
  const benignKeyScan = scanText(fixture, `
import type { process as typeOnlyProcess } from "type-only-process";
import { type process, type global as typeOnlyGlobal, value as benignValue } from "mixed-benign-type";
import type process = require("type-equals-process");
import { global as importedGlobalKey, constructor as importedConstructorKey } from "key-fixture";
export { type process };
void benignValue;
type process = string;
interface global { typeOnly: true }
function typeParameterFixture<process>(): process | undefined { return undefined; }
void typeParameterFixture;
const keySurface = { global: 1, process: 2, eval: 3, constructor: 4 };
type KeySurfaceType = { global: string; process: string; constructor: string };
type ConstructorTypeQuery = typeof keySurface.constructor;
export { keySurface as global };
export { keySurface as constructor };
const commentAndStringOnly = "global.process.exit(1); process.fetch eval; value.constructor";
// global.process.exit(1); globalThis.fetch("https://example.invalid"); value.constructor
void keySurface;
void importedGlobalKey;
void importedConstructorKey;
`);
  if (benignKeyScan.ambientFindings.length !== 0) {
    failures.push(`property/comment/string/type-only ambient spellings were falsely rejected: ${JSON.stringify(benignKeyScan.ambientFindings)}`);
  }
  return failures;
}

function buildInventory() {
  const selfTestFailures = selfTest();
  const lockText = fs.readFileSync(abs("pnpm-lock.yaml"), "utf8");
  const lock = YAML.parse(lockText);
  const source = scanGraph([workloadEntry("source")], "source", lock);
  const dist = scanGraph([workloadEntry("dist")], "dist", lock);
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
      externalSubpathResolution: "exact-narrow-node22-export-surface-policy-for-pinned-nanoid-5.1.16-and-zod-4.6.7",
      constructorPrototypeAccess: "executable-constructor-member-element-object-destructuring-and-direct-constructor-descriptor-reflection-reads-rejected-not-universal-negative-capability-proof",
      workspacePackageBoundaries: "cross-package-relative-imports-rejected-as-export-surface-bypasses",
      pathSubstitution: "scanned-files-single-link-regular-and-all-ancestors-lstat-no-follow-symlink-rejected",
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
