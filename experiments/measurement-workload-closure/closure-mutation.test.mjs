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

function makeFixture(parent = os.tmpdir()) {
  const base = fs.mkdtempSync(path.join(parent, "pm-measurement-closure-"));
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

function writeFixtureFile(root, relativePath, text) {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

const TS_NODE_NEXT_SUBSTITUTION_FAMILIES = [
  { label: "js-to-ts", specifierExtension: "js", sourceExtension: "ts" },
  { label: "jsx-to-tsx", specifierExtension: "jsx", sourceExtension: "tsx" },
  { label: "mjs-to-mts", specifierExtension: "mjs", sourceExtension: "mts" },
  { label: "cjs-to-cts", specifierExtension: "cjs", sourceExtension: "cts" },
];

function appendSubstitutionImport(root, stem, specifierExtension) {
  mutateSourceAndDist(root, `import {} from "./${stem}.${specifierExtension}";`);
}

function writeSubstitutionFixture(root, family, stem, options) {
  const sourceDirectory = "packages/measurement-workload/src";
  const distDirectory = "packages/measurement-workload/dist";
  appendSubstitutionImport(root, stem, family.specifierExtension);
  if (options.sourceImplementation !== undefined) writeFixtureFile(root, `${sourceDirectory}/${stem}.${family.sourceExtension}`, options.sourceImplementation);
  if (options.sourceLiteral !== undefined) writeFixtureFile(root, `${sourceDirectory}/${stem}.${family.specifierExtension}`, options.sourceLiteral);
  if (options.distLiteral !== undefined) writeFixtureFile(root, `${distDirectory}/${stem}.${family.specifierExtension}`, options.distLiteral);
  if (options.distSourceSubstitute !== undefined) writeFixtureFile(root, `${distDirectory}/${stem}.${family.sourceExtension}`, options.distSourceSubstitute);
}

function expectRegeneratedFailure(t, name, mutate, pattern) {
  const root = makeFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  mutate(root);
  const write = runChecker(root, ["--write"]);
  assert.notEqual(write.status, 0, `${name}: regenerate-and-commit attack unexpectedly produced a passing inventory\n${write.stdout}\n${write.stderr}`);
  assert.match(`${write.stdout}\n${write.stderr}`, pattern, `${name}: expected regenerate failure pattern`);
}

function expectRegeneratedSuccess(t, name, mutate) {
  const root = makeFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  mutate(root);
  const write = runChecker(root, ["--write"]);
  assert.equal(write.status, 0, `${name}: positive regenerate control failed\n${write.stdout}\n${write.stderr}`);
  const check = runChecker(root);
  assert.equal(check.status, 0, `${name}: positive normal-check control failed\n${check.stdout}\n${check.stderr}`);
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

function mutatePackageJson(root, packagePath, mutate) {
  mutateText(root, `${packagePath}/package.json`, (text) => {
    const document = JSON.parse(text);
    mutate(document);
    return `${JSON.stringify(document, null, 2)}\n`;
  });
}

function mutateLockfileImporter(root, importer, mutateBlock) {
  mutateText(root, "pnpm-lock.yaml", (text) => {
    const marker = `  ${importer}:\n`;
    const start = text.indexOf(marker);
    assert.notEqual(start, -1, `fixture did not find importer ${importer}`);
    const nextPackage = text.indexOf("\n  packages/", start + marker.length);
    const packagesSection = text.indexOf("\npackages:\n", start + marker.length);
    const end = nextPackage >= 0 ? nextPackage : packagesSection;
    assert.notEqual(end, -1, `fixture did not find end of importer ${importer}`);
    const block = text.slice(start, end);
    const mutated = mutateBlock(block);
    assert.notEqual(mutated, block, `fixture did not mutate importer ${importer}`);
    return text.slice(0, start) + mutated + text.slice(end);
  });
}

function mutateSharedZodImporter(root, specifier, version) {
  mutateLockfileImporter(root, "packages/shared", (block) => {
    const original = "      zod:\n        specifier: ^4.6.7\n        version: 4.6.7";
    assert.ok(block.includes(original), "fixture did not inspect the intended packages/shared zod importer");
    return block.replace(original, `      zod:\n        specifier: ${specifier}\n        version: ${version}`);
  });
}

function mutateServerUndiciImporter(root, specifier, version) {
  mutateLockfileImporter(root, "packages/server", (block) => {
    const original = "      undici:\n        specifier: ^7.29.1\n        version: 7.30.5";
    assert.ok(block.includes(original), "fixture did not inspect the intended packages/server undici importer");
    return block.replace(original, `      undici:\n        specifier: ${specifier}\n        version: ${version}`);
  });
}

function addPackageResolution(root, packageName, version) {
  mutateText(root, "pnpm-lock.yaml", (text) => {
    const entry = `\n  ${packageName}@${version}:\n    resolution: {integrity: sha512-fixture-only-not-a-real-package}\n`;
    const mutated = text.replace("\nsnapshots:\n", `${entry}\nsnapshots:\n`);
    assert.notEqual(mutated, text, `fixture did not add ${packageName} package resolution`);
    return mutated;
  });
}

function addZodPackageResolution(root, version) {
  addPackageResolution(root, "zod", version);
}

function addSnapshotKey(root, key) {
  mutateText(root, "pnpm-lock.yaml", (text) => `${text}\n  ${key}: {}\n`);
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

  await t.test("TypeScript runtime import-equals require is a source closure edge and fails before inventory write", (st) => {
    expectRegeneratedFailure(st, "TS runtime import-equals require", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nimport mutationCp = require("node:child_process");\nvoid mutationCp;\n`), /unreviewed-builtin:node:child_process|forbidden closure entry/u);
  });

  await t.test("namespace-nested TypeScript runtime import-equals require is also a source closure edge", (st) => {
    expectRegeneratedFailure(st, "TS namespace-nested runtime import-equals require", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nnamespace MutationImportEqualsNested { import cp = require("node:child_process"); export const nestedUse = cp; }\nvoid MutationImportEqualsNested;\n`), /unreviewed-builtin:node:child_process|forbidden closure entry/u);
  });

  await t.test("exported TypeScript runtime import-equals require is also a source closure edge", (st) => {
    expectRegeneratedFailure(st, "TS exported runtime import-equals require", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nexport import mutationExportedCp = require("node:child_process");\nvoid mutationExportedCp;\n`), /unreviewed-builtin:node:child_process|forbidden closure entry/u);
  });

  await t.test("TypeScript nonliteral import-equals module reference fails closed before inventory write", (st) => {
    expectRegeneratedFailure(st, "TS nonliteral import-equals require", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nconst mutationSpecifier = "node:child_process";\nimport mutationCpNonliteral = require(mutationSpecifier);\nvoid mutationCpNonliteral;\n`), /unsupported-import-equals-module-reference|forbidden workload ambient capability/u);
  });

  await t.test("TypeScript import-equals positive forms remain exact without becoming ambient require uses", async (st) => {
    expectRegeneratedSuccess(st, "TS runtime import-equals reviewed external positive", (root) => mutateText(root, "packages/shared/src/utils/id.ts", (text) => `${text}\nimport mutationNanoid = require("nanoid");\nvoid mutationNanoid;\n`));
    expectRegeneratedSuccess(st, "TS type-only import-equals positive", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nimport type mutationCpType = require("node:child_process");\ntype MutationCpTypeOnly = typeof mutationCpType;\nvoid (0 as unknown as MutationCpTypeOnly | undefined);\n`));
    expectRegeneratedSuccess(st, "TS type-only import-equals ambient-root-named positive", (root) => mutateText(root, "packages/shared/src/utils/id.ts", (text) => `${text}\nimport type process = require("nanoid");\ntype MutationImportEqualsProcessType = typeof process;\nvoid (0 as unknown as MutationImportEqualsProcessType | undefined);\n`));
  });

  await t.test("mixed shorthand type-only import specifiers do not count as executable ambient roots", async (st) => {
    expectRegeneratedSuccess(st, "mixed shorthand type-only process import positive", (root) => mutateText(root, "packages/shared/src/utils/id.ts", (text) => `${text}\nimport { type process, nanoid as mutationNanoidMixed } from "nanoid";\nvoid mutationNanoidMixed;\ntype MutationTypeProcessUse = process;\nvoid (0 as unknown as MutationTypeProcessUse | undefined);\n`));
    expectRegeneratedSuccess(st, "mixed aliased type-only process import positive", (root) => mutateText(root, "packages/shared/src/utils/id.ts", (text) => `${text}\nimport { type process as mutationTypeProcess, nanoid as mutationNanoidAliasedMixed } from "nanoid";\nvoid mutationNanoidAliasedMixed;\ntype MutationAliasedTypeProcessUse = mutationTypeProcess;\nvoid (0 as unknown as MutationAliasedTypeProcessUse | undefined);\n`));
    expectRegeneratedSuccess(st, "mixed shorthand type-only process export positive", (root) => mutateText(root, "packages/shared/src/utils/id.ts", (text) => `${text}\nimport { type process } from "nanoid";\nexport { type process };\n`));
    expectRegeneratedSuccess(st, "pure type binding ambient-root-name positive", (root) => mutateText(root, "packages/shared/src/utils/id.ts", (text) => `${text}\ntype process = string;\ninterface global { mutationTypeOnly: true }\nfunction mutationTypeParameterFixture<process>(): process | undefined { return undefined; }\nvoid mutationTypeParameterFixture;\n`));
    expectRegeneratedFailure(st, "mixed shorthand runtime process import", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nimport { process, nanoid as mutationNanoidRuntimeMixed } from "nanoid";\nvoid mutationNanoidRuntimeMixed;\n`), /ambient-root:process/u);
    expectRegeneratedFailure(st, "aliased runtime process import", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nimport { nanoid as process } from "nanoid";\nvoid process;\n`), /ambient-root:process/u);
  });

  await t.test("inline import-type dependencies are inventoried without entering runtime closure", (st) => {
    const root = makeFixture();
    st.after(() => fs.rmSync(root, { recursive: true, force: true }));
    mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\ntype MutationInlineImportType = import("@perfectman/server/measurement").LLMConfig;\nvoid (0 as unknown as MutationInlineImportType | undefined);\n`);
    const write = runChecker(root, ["--write"]);
    assert.equal(write.status, 0, `${write.stdout}\n${write.stderr}`);
    const inventory = JSON.parse(fs.readFileSync(path.join(root, "experiments/measurement-workload-closure/closure.json"), "utf8"));
    assert.ok(inventory.runtimeClosure.source.typeEdges.some((edge) => edge.importer === "packages/measurement-workload/src/index.ts" && edge.specifier === "@perfectman/server/measurement"), "inline import type missing from typeEdges");
    assert.equal(inventory.runtimeClosure.source.edges.filter((edge) => edge.importer === "packages/measurement-workload/src/index.ts" && edge.specifier === "@perfectman/server/measurement").length, 1, "inline import type added a second runtime edge beyond the existing explicit runtime surface import");
  });

  await t.test("nonliteral inline import-type module reference fails closed before inventory write", (st) => {
    expectRegeneratedFailure(st, "nonliteral inline import type", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\nconst mutationInlineSpecifier = "@perfectman/server/measurement";\ntype MutationMalformedInlineImportType = import(mutationInlineSpecifier).LLMConfig;\nvoid (0 as unknown as MutationMalformedInlineImportType | undefined);\n`), /unsupported-inline-import-type-module-reference|forbidden workload ambient capability/u);
  });

  await t.test("empty named static imports/re-exports are runtime closure edges and fail closed", async (st) => {
    // In native ESM, `import {} from "x"` and `export {} from "x"` bind or
    // re-export no names but still resolve, load, and instantiate the target
    // module with its entire transitive closure. The empty elements array
    // must never erase the edge from either source or dist scanning.
    for (const [name, snippet, pattern] of [
      ["empty import forbidden builtin node:child_process", 'import {} from "node:child_process";', /unreviewed-builtin:node:child_process/u],
      ["empty re-export forbidden builtin node:child_process", 'export {} from "node:child_process";', /unreviewed-builtin:node:child_process/u],
      ["empty import bare fs builtin", 'import {} from "fs";', /unreviewed-builtin:fs/u],
      ["empty re-export bare fs builtin", 'export {} from "fs";', /unreviewed-builtin:fs/u],
      ["whitespace-and-comment empty import builtin", 'import /* x */ { } /* y */ from "node:child_process";', /unreviewed-builtin:node:child_process/u],
      ["newline-and-tab empty re-export builtin", 'export {\n\t} from\n"node:child_process";', /unreviewed-builtin:node:child_process/u],
      ["empty import unreviewed external ws", 'import {} from "ws";', /unreviewed-runtime-external/u],
      ["empty re-export unreviewed external ws", 'export {} from "ws";', /unreviewed-runtime-external/u],
      ["empty import forbidden external ai", 'import {} from "ai";', /unreviewed-runtime-external|forbidden/u],
      ["default-plus-empty-named builtin import", 'import mutationDefEmpty, {} from "node:child_process";\nvoid mutationDefEmpty;', /unreviewed-builtin:node:child_process/u],
      ["export-star-as-namespace builtin", 'export * as mutationNsEmpty from "node:child_process";', /unreviewed-builtin:node:child_process/u],
    ]) {
      await st.test(`${name} fails closed after regeneration`, (sst) => {
        expectRegeneratedFailure(sst, name, (root) => mutateSourceAndDist(root, snippet), pattern);
      });
    }

    for (const [name, edge] of [
      ["empty import", "import"],
      ["empty re-export", "export"],
    ]) {
      await st.test(`${name} of relative module with forbidden transitive closure fails closed`, (sst) => {
        expectRegeneratedFailure(sst, `${name} relative evil transitive`, (root) => {
          fs.writeFileSync(path.join(root, "packages/measurement-workload/dist/evil.js"), 'import fs from "node:fs";\nexport const evil = fs;\n');
          fs.writeFileSync(path.join(root, "packages/measurement-workload/src/evil.ts"), 'import fs from "node:fs";\nexport const evil = fs;\n');
          mutateSourceAndDist(root, `${edge} {} from "./evil.js";`);
        }, /unreviewed-builtin:node:fs/u);
      });
    }
  });

  await t.test("empty named clause positive controls inventory exact files/edges", async (st) => {
    for (const [name, edge] of [
      ["empty import", "import"],
      ["empty re-export", "export"],
    ]) {
      await st.test(`${name} of allowable relative module regenerates and inventories the file/edge`, (sst) => {
        const root = makeFixture();
        sst.after(() => fs.rmSync(root, { recursive: true, force: true }));
        fs.writeFileSync(path.join(root, "packages/measurement-workload/dist/harmless-empty-target.js"), "export const harmlessEmptyTarget = 1;\n");
        fs.writeFileSync(path.join(root, "packages/measurement-workload/src/harmless-empty-target.ts"), "export const harmlessEmptyTarget = 1;\n");
        mutateSourceAndDist(root, `${edge} {} from "./harmless-empty-target.js";`);
        const write = runChecker(root, ["--write"]);
        assert.equal(write.status, 0, `${write.stdout}\n${write.stderr}`);
        const inventory = JSON.parse(fs.readFileSync(path.join(root, "experiments/measurement-workload-closure/closure.json"), "utf8"));
        assert.ok(inventory.runtimeClosure.dist.files.some((file) => file.path === "packages/measurement-workload/dist/harmless-empty-target.js"), "dist target file missing from inventory");
        assert.ok(inventory.runtimeClosure.dist.edges.some((e) => e.specifier === "./harmless-empty-target.js" && e.resolved === "packages/measurement-workload/dist/harmless-empty-target.js"), "dist empty-clause edge missing from inventory");
        assert.ok(inventory.runtimeClosure.source.files.some((file) => file.path === "packages/measurement-workload/src/harmless-empty-target.ts"), "source target file missing from inventory");
        assert.ok(inventory.runtimeClosure.source.edges.some((e) => e.specifier === "./harmless-empty-target.js"), "source empty-clause edge missing from inventory");
        const check = runChecker(root);
        assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
      });
    }
  });

  await t.test("empty named clause exact reviewed positives and type-only distinctions", async (st) => {
    expectRegeneratedSuccess(st, "empty clause reviewed builtin node:crypto positive", (root) => mutateSourceAndDist(root, 'import {} from "node:crypto";\nexport {} from "node:crypto";'));
    expectRegeneratedSuccess(st, "empty clause reviewed externals nanoid/zod positive", (root) => {
      for (const file of ["packages/shared/src/utils/id.ts", "packages/shared/dist/utils/id.js"]) {
        fs.appendFileSync(path.join(root, file), '\nimport {} from "nanoid";\nexport {} from "zod";\nimport {} from "zod/v4/core";\n');
      }
    });
    expectRegeneratedSuccess(st, "exact named positive controls unchanged", (root) => {
      for (const file of ["packages/shared/src/utils/id.ts", "packages/shared/dist/utils/id.js"]) {
        fs.appendFileSync(path.join(root, file), '\nimport { nanoid as mutationNanoidEmptyControl } from "nanoid";\nimport { z as mutationZodEmptyControl } from "zod";\nvoid mutationNanoidEmptyControl; void mutationZodEmptyControl;\n');
      }
    });
    for (const [name, snippet] of [
      ["import type empty clause", 'import type {} from "node:child_process";'],
      ["export type empty clause", 'export type {} from "node:child_process";'],
    ]) {
      await st.test(`${name} remains a type-only edge, never runtime`, (sst) => {
        const root = makeFixture();
        sst.after(() => fs.rmSync(root, { recursive: true, force: true }));
        mutateText(root, "packages/measurement-workload/src/index.ts", (text) => `${text}\n${snippet}\n`);
        const write = runChecker(root, ["--write"]);
        assert.equal(write.status, 0, `${write.stdout}\n${write.stderr}`);
        const inventory = JSON.parse(fs.readFileSync(path.join(root, "experiments/measurement-workload-closure/closure.json"), "utf8"));
        assert.ok(!inventory.runtimeClosure.source.edges.some((e) => e.specifier === "node:child_process"), `${name} falsely became a runtime edge`);
        assert.ok(inventory.runtimeClosure.source.typeEdges.some((e) => e.specifier === "node:child_process" && e.importer === "packages/measurement-workload/src/index.ts"), `${name} type edge missing from inventory`);
      });
    }
    expectRegeneratedSuccess(st, "fully type-only per-specifier nonempty clause stays type-only", (root) => {
      for (const file of ["packages/shared/src/utils/id.ts", "packages/shared/dist/utils/id.js"]) {
        fs.appendFileSync(path.join(root, file), '\nimport { type nanoid as mutationTypeOnlyNanoidSpelling } from "nanoid";\ntype MutationTypeOnlyNanoidUse = typeof mutationTypeOnlyNanoidSpelling;\nvoid (0 as unknown as MutationTypeOnlyNanoidUse | undefined);\n');
      }
    });
  });

  await t.test("TypeScript NodeNext source extension substitution is authoritative and separate from dist", async (st) => {
    const benignModule = (marker) => `export const ${marker} = 1;\n`;
    const forbiddenFsModule = (marker) => `import fs from "node:fs";\nexport const ${marker} = fs;\n`;

    for (const family of TS_NODE_NEXT_SUBSTITUTION_FAMILIES) {
      await st.test(`${family.label} conflict: forbidden authoritative source implementation fails before inventory write`, (sst) => {
        const stem = `shadow-forbidden-${family.label}`;
        expectRegeneratedFailure(sst, `${family.label} forbidden authoritative implementation`, (root) => {
          writeSubstitutionFixture(root, family, stem, {
            sourceImplementation: forbiddenFsModule("forbiddenAuthoritative"),
            sourceLiteral: benignModule("benignLiteralShadow"),
            distLiteral: benignModule("benignDistLiteral"),
          });
        }, /unreviewed-builtin:node:fs/u);
      });

      await st.test(`${family.label} conflict: benign authoritative source implementation does not inventory the forbidden literal shadow`, (sst) => {
        const root = makeFixture();
        sst.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const stem = `shadow-benign-${family.label}`;
        writeSubstitutionFixture(root, family, stem, {
          sourceImplementation: benignModule("benignAuthoritative"),
          sourceLiteral: forbiddenFsModule("forbiddenLiteralShadow"),
          distLiteral: benignModule("benignDistLiteral"),
          distSourceSubstitute: forbiddenFsModule("forbiddenDistSubstituteShadow"),
        });
        const write = runChecker(root, ["--write"]);
        assert.equal(write.status, 0, `${family.label} positive conflict control failed\n${write.stdout}\n${write.stderr}`);
        const inventory = JSON.parse(fs.readFileSync(path.join(root, "experiments/measurement-workload-closure/closure.json"), "utf8"));
        const specifier = `./${stem}.${family.specifierExtension}`;
        const sourceTarget = `packages/measurement-workload/src/${stem}.${family.sourceExtension}`;
        const sourceShadow = `packages/measurement-workload/src/${stem}.${family.specifierExtension}`;
        const distTarget = `packages/measurement-workload/dist/${stem}.${family.specifierExtension}`;
        const distShadow = `packages/measurement-workload/dist/${stem}.${family.sourceExtension}`;
        assert.equal(inventory.runtimeClosure.source.edges.find((edge) => edge.specifier === specifier)?.resolved, sourceTarget, `${family.label} source edge did not resolve to the authoritative TypeScript implementation`);
        assert.ok(inventory.runtimeClosure.source.files.some((file) => file.path === sourceTarget), `${family.label} authoritative source implementation missing`);
        assert.ok(!inventory.runtimeClosure.source.files.some((file) => file.path === sourceShadow), `${family.label} non-authoritative source literal shadow was inventoried`);
        assert.equal(inventory.runtimeClosure.dist.edges.find((edge) => edge.specifier === specifier)?.resolved, distTarget, `${family.label} dist edge did not remain exact literal native resolution`);
        assert.ok(inventory.runtimeClosure.dist.files.some((file) => file.path === distTarget), `${family.label} exact dist literal missing`);
        assert.ok(!inventory.runtimeClosure.dist.files.some((file) => file.path === distShadow), `${family.label} dist mode incorrectly inventoried the TypeScript substitute`);
        assert.equal(inventory.runtimeClosure.source.builtins["node:fs"], undefined, `${family.label} forbidden literal shadow entered source builtin closure`);
        assert.equal(inventory.runtimeClosure.dist.builtins["node:fs"], undefined, `${family.label} forbidden dist substitute shadow entered dist builtin closure`);
      });
    }

    await st.test("unconflicted valid positive controls resolve all four substitution families exactly", (sst) => {
      const root = makeFixture();
      sst.after(() => fs.rmSync(root, { recursive: true, force: true }));
      for (const family of TS_NODE_NEXT_SUBSTITUTION_FAMILIES) {
        const stem = `positive-${family.label}`;
        writeSubstitutionFixture(root, family, stem, {
          sourceImplementation: benignModule(`positive_${family.label.replaceAll("-", "_")}`),
          distLiteral: benignModule(`positiveDist_${family.label.replaceAll("-", "_")}`),
          distSourceSubstitute: forbiddenFsModule(`forbiddenDistPositiveShadow_${family.label.replaceAll("-", "_")}`),
        });
      }
      const write = runChecker(root, ["--write"]);
      assert.equal(write.status, 0, `unconflicted substitution positives failed\n${write.stdout}\n${write.stderr}`);
      const inventory = JSON.parse(fs.readFileSync(path.join(root, "experiments/measurement-workload-closure/closure.json"), "utf8"));
      for (const family of TS_NODE_NEXT_SUBSTITUTION_FAMILIES) {
        const stem = `positive-${family.label}`;
        const specifier = `./${stem}.${family.specifierExtension}`;
        assert.equal(inventory.runtimeClosure.source.edges.find((edge) => edge.specifier === specifier)?.resolved, `packages/measurement-workload/src/${stem}.${family.sourceExtension}`, `${family.label} unconflicted source positive resolution mismatch`);
        assert.equal(inventory.runtimeClosure.dist.edges.find((edge) => edge.specifier === specifier)?.resolved, `packages/measurement-workload/dist/${stem}.${family.specifierExtension}`, `${family.label} unconflicted dist positive resolution mismatch`);
      }
      const check = runChecker(root);
      assert.equal(check.status, 0, `unconflicted substitution positive normal check failed\n${check.stdout}\n${check.stderr}`);
    });

    await st.test("type-only nearby controls remain inventory-only and do not instantiate either same-stem file", (sst) => {
      const root = makeFixture();
      sst.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const specifiers = [];
      for (const family of TS_NODE_NEXT_SUBSTITUTION_FAMILIES) {
        const stem = `typeonly-${family.label}`;
        const specifier = `./${stem}.${family.specifierExtension}`;
        specifiers.push(specifier);
        writeFixtureFile(root, `packages/measurement-workload/src/${stem}.${family.sourceExtension}`, forbiddenFsModule("forbiddenTypeOnlyImplementation"));
        writeFixtureFile(root, `packages/measurement-workload/src/${stem}.${family.specifierExtension}`, forbiddenFsModule("forbiddenTypeOnlyLiteral"));
        fs.appendFileSync(path.join(root, "packages/measurement-workload/src/index.ts"), `\nimport type {} from ${JSON.stringify(specifier)};\n`);
      }
      const write = runChecker(root, ["--write"]);
      assert.equal(write.status, 0, `type-only substitution controls failed\n${write.stdout}\n${write.stderr}`);
      const inventory = JSON.parse(fs.readFileSync(path.join(root, "experiments/measurement-workload-closure/closure.json"), "utf8"));
      for (const specifier of specifiers) {
        assert.ok(inventory.runtimeClosure.source.typeEdges.some((edge) => edge.specifier === specifier), `${specifier} missing from type edge inventory`);
        assert.ok(!inventory.runtimeClosure.source.edges.some((edge) => edge.specifier === specifier), `${specifier} falsely became a runtime edge`);
      }
      assert.ok(!inventory.runtimeClosure.source.files.some((file) => file.path.includes("typeonly-")), "type-only same-stem target was instantiated into runtime closure");
    });

    await st.test("forbidden transitive closure through the authoritative TypeScript file fails before inventory write", (sst) => {
      const root = makeFixture();
      sst.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const inventoryPath = path.join(root, "experiments/measurement-workload-closure/closure.json");
      const before = fs.readFileSync(inventoryPath, "utf8");
      const entryStem = "shadow-transitive-entry";
      const leafStem = "shadow-transitive-leaf";
      writeSubstitutionFixture(root, TS_NODE_NEXT_SUBSTITUTION_FAMILIES[0], entryStem, {
        sourceImplementation: `import {} from "./${leafStem}.js";\nexport const transitiveEntry = 1;\n`,
        sourceLiteral: benignModule("benignTransitiveEntryLiteral"),
        distLiteral: benignModule("benignTransitiveDistEntry"),
      });
      writeFixtureFile(root, `packages/measurement-workload/src/${leafStem}.ts`, forbiddenFsModule("forbiddenTransitiveLeaf"));
      writeFixtureFile(root, `packages/measurement-workload/src/${leafStem}.js`, benignModule("benignTransitiveLeafLiteral"));
      const write = runChecker(root, ["--write"]);
      assert.notEqual(write.status, 0, `authoritative transitive forbidden closure unexpectedly regenerated\n${write.stdout}\n${write.stderr}`);
      assert.match(`${write.stdout}\n${write.stderr}`, /unreviewed-builtin:node:fs/u);
      assert.equal(fs.readFileSync(inventoryPath, "utf8"), before, "failing authoritative transitive regeneration modified the committed inventory");
    });
  });

  await t.test("broad eval surface fails closed", (st) => {
    expectFailure(st, "broad eval", (root) => mutateText(root, "packages/measurement-workload/src/index.ts", (text) => text.replaceAll("@perfectman/eval/measurement", "@perfectman/eval")), /broad-workspace-surface|forbidden closure entry/u);
  });

  await t.test("lockfile integrity mutation fails closed", (st) => {
    expectFailure(st, "lock integrity", (root) => mutateText(root, "pnpm-lock.yaml", (text) => text.replace("sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==", "sha512-mutated")), /byte-match deterministic regeneration|integrity/u);
  });

  for (const [name, snippet, pattern] of [
    ["regenerated direct dynamic import", "export async function mutationDynamicRegenerated() { return import(\"ollama\"); }", /dynamic import expression/u],
    ["regenerated globalThis process env", "const mutationEnvA = globalThis.process.env.X;", /ambient-root:/u],
    ["regenerated element process env", "const mutationEnvB = process[\"env\"].X;", /ambient-root:/u],
    ["regenerated aliased process env", "const mutationProcessAlias = process; const mutationEnvC = mutationProcessAlias.env.X;", /ambient-root:/u],
    ["regenerated indirect eval", "(0, eval)(\"1+1\");", /ambient-root:/u],
    ["regenerated direct eval", "eval(\"1+1\");", /ambient-root:/u],
    ["regenerated globalThis fetch", "globalThis.fetch(\"https://example.invalid\");", /ambient-root:/u],
    ["regenerated direct fetch", "fetch(\"https://example.invalid\");", /ambient-root:/u],
    ["regenerated element WebSocket", "new globalThis[\"WebSocket\"](\"wss://example.invalid\");", /ambient-root:/u],
    ["regenerated direct WebSocket", "new WebSocket(\"wss://example.invalid\");", /ambient-root:/u],
    ["regenerated new Function", "new globalThis.Function(\"return 1\")();", /ambient-root:/u],
    ["regenerated direct new Function", "new Function(\"return 1\")();", /ambient-root:/u],
    ["regenerated require alias", "const mutationRequireAlias = require; mutationRequireAlias(\"x\");", /ambient-root:/u],
    ["regenerated createRequire alias", "const mutationCreateRequireAlias = createRequire; mutationCreateRequireAlias(\"node:module\");", /ambient-root:/u],
    ["regenerated shell builtin import", "import \"node:child_process\";", /unreviewed-builtin:node:child_process/u],
    ["regenerated dev builtin import", "import \"node:test\";", /unreviewed-builtin:node:test/u],
    ["regenerated bare filesystem builtin import", "import \"fs\";", /unreviewed-builtin:fs/u],
    ["regenerated process exit", "process.exit(1);", /ambient-root:/u],
    ["regenerated globalThis process exit", "globalThis.process.exit(1);", /ambient-root:/u],
    ["regenerated process element exit", "process[\"exit\"](1);", /ambient-root:/u],
    ["regenerated aliased process member call", "const mutationExit = process.exit; mutationExit(1);", /ambient-root:/u],
    ["regenerated process builtin module", "const mutationCp = process.getBuiltinModule(\"node:child_process\"); mutationCp.execSync(\"true\");", /ambient-root:/u],
    ["regenerated destructured process env", "const { env: mutationDestructuredEnv } = process; mutationDestructuredEnv.X;", /ambient-root:/u],
    ["regenerated destructured global fetch", "const { fetch: mutationFetch } = globalThis; mutationFetch(\"https://example.invalid\");", /ambient-root:/u],
    ["regenerated globalThis alias process", "const mutationG = globalThis; mutationG.process.env.X;", /ambient-root:/u],
    ["regenerated Node global process exit", "global.process.exit(1);", /ambient-root:global/u],
    ["regenerated Node global element process exit", "global[\"process\"].exit(1);", /ambient-root:global/u],
    ["regenerated Node global alias process", "const mutationNodeGlobalAlias = global; mutationNodeGlobalAlias.process.exit(1);", /ambient-root:global/u],
    ["regenerated Node global fetch", "global.fetch(\"https://example.invalid\");", /ambient-root:global/u],
    ["regenerated Node global eval", "global.eval(\"1+1\");", /ambient-root:global/u],
    ["regenerated Node global builtin module", "const mutationCpThroughGlobal = global.process.getBuiltinModule(\"node:child_process\"); mutationCpThroughGlobal.execSync(\"true\");", /ambient-root:global/u],
    ["regenerated Node global reflection Function", "const mutationFThroughGlobal = global.Reflect.construct(global.Function, [\"return 1\"]); mutationFThroughGlobal();", /ambient-root:global/u],
    ["regenerated Node global passed as value", "function mutationGlobalSink(x){ return x; } mutationGlobalSink(global).process.exit(1);", /ambient-root:global/u],
    ["regenerated globalThis indirect eval", "(0, globalThis.eval)(\"1+1\");", /ambient-root:/u],
    ["regenerated Reflect apply eval", "Reflect.apply(eval, null, [\"1+1\"]);", /ambient-root:/u],
    ["regenerated Reflect construct Function", "Reflect.construct(Function, [\"return 1\"]);", /ambient-root:/u],
    ["regenerated nested process destructuring", "const { env: { PATH: mutationLeakedPath } } = process; void mutationLeakedPath;", /ambient-root:/u],
    ["regenerated process passed to function", "function mutationSink(x){ return x; } const mutationEscapedProcess = mutationSink(process); mutationEscapedProcess.exit(1);", /ambient-root:/u],
    ["regenerated process passed as value", "function mutationSinkValue(x){ return x; } mutationSinkValue(process);", /ambient-root:/u],
    ["regenerated process returned through callback", "function mutationTakeCallback(cb){ return cb(); } mutationTakeCallback(() => process);", /ambient-root:/u],
    ["regenerated process returned directly", "function mutationReturnsProcess(){ return process; } mutationReturnsProcess().exit(1);", /ambient-root:/u],
    ["regenerated Reflect get eval", "Reflect.get(globalThis, \"eval\")(\"1+1\");", /ambient-root:/u],
    ["regenerated Reflect element get eval", "Reflect[\"get\"](globalThis, \"eval\")(\"1+1\");", /ambient-root:/u],
    ["regenerated Reflect get process", "const mutationP = Reflect.get(globalThis, \"process\"); mutationP.exit(1);", /ambient-root:/u],
    ["regenerated eval dot call", "globalThis.eval.call(null, \"1+1\");", /ambient-root:/u],
    ["regenerated process assignment alias", "let mutationAssignedProcess; mutationAssignedProcess = process; mutationAssignedProcess.exit(1);", /ambient-root:/u],
    ["regenerated shadowed process alias", "const mutationSafeTarget={exit(){}}; const mutationScoped=process; { const mutationScoped=mutationSafeTarget; void mutationScoped; } mutationScoped.exit(1);", /ambient-root:/u],
    ["regenerated globalThis rest destructuring", "const { ...mutationRestGlobal } = globalThis; mutationRestGlobal.process.exit(1);", /ambient-root:/u],
    ["regenerated own property descriptor extraction", "const mutationDesc=Object.getOwnPropertyDescriptor(process,\"exit\"); mutationDesc.value(1);", /ambient-root:/u],
    ["regenerated optional process chain", "process?.exit?.(1);", /ambient-root:/u],
    ["regenerated optional global eval chain", "globalThis?.eval?.(\"1+1\");", /ambient-root:/u],
    ["regenerated arrow constructor prototype access", "const mutationConstructorArrow=(()=>0).constructor; void mutationConstructorArrow;", /ambient-constructor-prototype-access/u],
    ["regenerated constructor process evaluation", "const mutationConstructorArrow=(()=>0).constructor; mutationConstructorArrow(\"return process\")().exit(1);", /ambient-constructor-prototype-access/u],
    ["regenerated string constructor chain", "const mutationConstructorString=\"\".constructor.constructor; void mutationConstructorString;", /ambient-constructor-prototype-access/u],
    ["regenerated object constructor chain", "const mutationConstructorObject=({}).constructor.constructor; void mutationConstructorObject;", /ambient-constructor-prototype-access/u],
    ["regenerated async constructor access", "const mutationConstructorAsync=(async()=>0).constructor; void mutationConstructorAsync;", /ambient-constructor-prototype-access/u],
    ["regenerated generator constructor access", "const mutationConstructorGenerator=(function*(){yield 0;}).constructor; void mutationConstructorGenerator;", /ambient-constructor-prototype-access/u],
    ["regenerated async generator constructor access", "const mutationConstructorAsyncGenerator=(async function*(){yield 0;}).constructor; void mutationConstructorAsyncGenerator;", /ambient-constructor-prototype-access/u],
    ["regenerated element constructor access", "const mutationConstructorElement=(()=>0)[\"constructor\"]; void mutationConstructorElement;", /ambient-constructor-prototype-access/u],
    ["regenerated destructured constructor access", "const {constructor:mutationConstructorDestructured}=(()=>0); void mutationConstructorDestructured;", /ambient-constructor-prototype-access/u],
    ["regenerated literal destructured constructor access", "const {\"constructor\":mutationConstructorDestructured}=(()=>0); void mutationConstructorDestructured;", /ambient-constructor-prototype-access/u],
    ["regenerated computed destructured constructor access", "const {[\"constructor\"]:mutationConstructorDestructured}=(()=>0); void mutationConstructorDestructured;", /ambient-constructor-prototype-access/u],
    ["regenerated constructor descriptor reflection", "const mutationConstructorDescriptor=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(()=>0),\"constructor\"); void mutationConstructorDescriptor;", /ambient-constructor-prototype-access/u],
  ]) {
    await t.test(`${name} fails closed after inventory regeneration`, (st) => {
      expectRegeneratedFailure(st, name, (root) => mutateSourceAndDist(root, snippet), pattern);
    });
  }

  for (const specifier of [
    "nanoid//nonsecure",
    "nanoid/./nonsecure",
    "nanoid/../index.js",
    "nanoid/nonsecure",
    "zod//v4",
    "zod/v4/",
    "zod/%2e%2e/index.js",
    "zod//v4/core",
    "zod/not-exported",
    "zod/v4/locales/en",
    "zod/v4/locales/not-a-locale.js",
  ]) {
    await t.test(`invalid pinned external subpath ${specifier} fails closed after regeneration`, (st) => {
      expectRegeneratedFailure(st, `invalid external subpath ${specifier}`, (root) => mutateSourceAndDist(root, `import ${JSON.stringify(specifier)};`), /external-subpath|unresolved closure edge/u);
    });
  }

  await t.test("lockfile-consistent but non-pinned runtime external version fails closed", (st) => {
    expectRegeneratedFailure(st, "nanoid version substitution", (root) => {
      mutatePackageJson(root, "packages/shared", (document) => {
        document.dependencies.nanoid = "3.3.12";
      });
      mutateLockfileImporter(root, "packages/shared", (block) => {
        const original = "      nanoid:\n        specifier: ^5.1.16\n        version: 5.1.16";
        assert.ok(block.includes(original), "fixture did not inspect the intended packages/shared nanoid importer");
        return block.replace(original, "      nanoid:\n        specifier: 3.3.12\n        version: 3.3.12");
      });
    }, /reviewed-external-version-mismatch|unresolved closure edge/u);
  });

  for (const [name, sourceSnippet, distSnippet] of [
    [
      "server source measurement export bypass",
      "import { mockOpener as bypassedExportMockOpener } from \"../../server/src/llm/mock-voices.js\"; void bypassedExportMockOpener;",
      "import { mockOpener as bypassedExportMockOpener } from \"../../server/dist/llm/mock-voices.js\"; void bypassedExportMockOpener;",
    ],
    [
      "server source wall-clock machinery export bypass",
      "import { WallClockPulseLoop as bypassedWallClockLoop } from \"../../server/src/simulation/wall-clock-pulse-loop.js\"; void bypassedWallClockLoop;",
      "import { WallClockPulseLoop as bypassedWallClockLoop } from \"../../server/dist/simulation/wall-clock-pulse-loop.js\"; void bypassedWallClockLoop;",
    ],
  ]) {
    await t.test(`${name} fails closed after regeneration`, (st) => {
      expectRegeneratedFailure(st, name, (root) => {
        copyPackageRuntimeTree(root, "server");
        fs.appendFileSync(path.join(root, "packages/measurement-workload/src/index.ts"), `\n${sourceSnippet}\n`);
        fs.appendFileSync(path.join(root, "packages/measurement-workload/dist/index.js"), `\n${distSnippet}\n`);
      }, /cross-package-relative-export-bypass|unresolved closure edge/u);
    });
  }

  await t.test("symlinked package ancestor fails closed after regeneration", (st) => {
    expectRegeneratedFailure(st, "symlinked server dist ancestor", (root) => {
      const substitute = path.join(root, "substituted-server-dist");
      fs.cpSync(path.join(REPO, "packages/server/dist"), substitute, { recursive: true });
      fs.rmSync(path.join(root, "packages/server/dist"), { recursive: true, force: true });
      fs.symlinkSync(substitute, path.join(root, "packages/server/dist"), "dir");
    }, /path-substitution:symlinked-ancestor|unresolved closure edge/u);
  });

  await t.test("symlinked ancestor above the inventory root remains an environmental positive control", (st) => {
    const realParent = fs.mkdtempSync(path.join(os.tmpdir(), "pm-measurement-closure-real-"));
    const alias = path.join(os.tmpdir(), `pm-measurement-closure-alias-${process.pid}-${Date.now()}`);
    fs.symlinkSync(realParent, alias, "dir");
    const root = makeFixture(realParent);
    const aliasedRoot = path.join(alias, path.basename(root));
    st.after(() => {
      fs.rmSync(realParent, { recursive: true, force: true });
      fs.rmSync(alias, { force: true });
    });
    const write = runChecker(aliasedRoot, ["--write"]);
    assert.equal(write.status, 0, `fixture through symlinked parent must regenerate\n${write.stdout}\n${write.stderr}`);
    const check = runChecker(aliasedRoot);
    assert.equal(check.status, 0, `fixture through symlinked parent must check\n${check.stdout}\n${check.stderr}`);
  });

  await t.test("constructor object keys, export aliases, comments, strings, and type positions remain positive controls", (st) => {
    expectRegeneratedSuccess(st, "constructor key positive controls", (root) => {
      fs.appendFileSync(path.join(root, "packages/measurement-workload/src/index.ts"), `
const constructorKeySurface = { constructor: 1 };
type ConstructorKeyType = { constructor: string };
type ConstructorTypeQuery = typeof constructorKeySurface.constructor;
export { constructorKeySurface as constructor };
const constructorCommentOrStringOnly = "value.constructor is text here";
// value.constructor is comment text here
void constructorCommentOrStringOnly;
`);
      fs.appendFileSync(path.join(root, "packages/measurement-workload/dist/index.js"), `
const constructorKeySurface = { constructor: 1 };
export { constructorKeySurface as constructor };
const constructorCommentOrStringOnly = "value.constructor is text here";
// value.constructor is comment text here
void constructorCommentOrStringOnly;
`);
    });
  });

  await t.test("valid pinned external package and exported-subpath positives regenerate and check", (st) => {
    expectRegeneratedSuccess(st, "valid external subpaths", (root) => {
      // Positive external resolution must remain dependency-correct as well as
      // export-correct: shared is the package that actually pins nanoid/zod.
      for (const file of ["packages/shared/src/utils/id.ts", "packages/shared/dist/utils/id.js"]) {
        fs.appendFileSync(path.join(root, file), "\nimport \"nanoid\"; import \"nanoid/non-secure\"; import \"zod\"; import \"zod/v4\"; import \"zod/v4/core\"; import \"zod/v4/locales/en.js\"; import \"zod/v4/locales/en.cjs\";\n");
      }
    });
  });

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

  for (const [name, target, escapedFiles] of [
    ["parent traversal export target", "./dist/../escaped.js", true],
    ["repeated separator export target", "./dist//measurement.js", false],
    ["dot segment export target", "./dist/./measurement.js", false],
    ["nested parent traversal export target", "./dist/sub/../../escaped.js", true],
    ["backslash export target alias", "./dist\\measurement.js", false],
    ["percent-encoded traversal export target", "./dist/%2e%2e/escaped.js", false],
    ["dot-only segment export target", "./dist/.../escaped.js", false],
    ["trailing-dot segment export target", "./dist/measurement.js./../escaped.js", false],
    ["absolute export target", "/dist/measurement.js", false],
  ]) {
    await t.test(`${name} is rejected before package-export path joining`, (st) => {
      expectRegeneratedFailure(st, name, (root) => {
        mutatePackageJson(root, "packages/server", (document) => {
          document.exports["./measurement"].import = target;
        });
        if (escapedFiles) {
          fs.writeFileSync(path.join(root, "packages/server/escaped.ts"), "export const escaped = true;\n");
          fs.writeFileSync(path.join(root, "packages/server/escaped.js"), "export const escaped = true;\n");
        }
      }, /noncanonical-export-target|export-target-not-relative|unsupported-package-exports/u);
    });
  }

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

  await t.test("ws transport package is unreviewed runtime/production closure and fails closed", (st) => {
    expectRegeneratedFailure(st, "ws transport package", (root) => {
      mutateSourceAndDist(root, "import \"ws\";");
      mutateText(root, "packages/measurement-workload/package.json", (text) => {
        const document = JSON.parse(text);
        document.dependencies = { ws: "8.23.1" };
        return `${JSON.stringify(document, null, 2)}\n`;
      });
      mutateText(root, "pnpm-lock.yaml", (text) => text.replace(
        "  packages/measurement-workload:\n    devDependencies:",
        "  packages/measurement-workload:\n    dependencies:\n      ws:\n        specifier: 8.23.1\n        version: 8.23.1\n    devDependencies:",
      ));
    }, /unreviewed-runtime-external|unreviewed external package ws@8\.23\.1/u);
  });

  await t.test("external production entry without lockfile package resolution or snapshot fails closed", (st) => {
    expectRegeneratedFailure(st, "nonexistent fixture package", (root) => {
      mutateText(root, "packages/measurement-workload/package.json", (text) => {
        const document = JSON.parse(text);
        document.optionalDependencies = { "nonexistent-fixture-package": "1.0.0" };
        return `${JSON.stringify(document, null, 2)}\n`;
      });
      mutateText(root, "pnpm-lock.yaml", (text) => text.replace(
        "  packages/measurement-workload:\n    devDependencies:",
        "  packages/measurement-workload:\n    optionalDependencies:\n      nonexistent-fixture-package:\n        specifier: 1.0.0\n        version: 1.0.0\n    devDependencies:",
      ));
    }, /no lockfile package resolution|no exact lockfile snapshot|lacks exact lockfile resolution integrity/u);
  });

  await t.test("workspace importer link target mismatch fails closed", (st) => {
    expectRegeneratedFailure(st, "workspace link mismatch", (root) => {
      mutateText(root, "pnpm-lock.yaml", (text) => {
        const marker = "  packages/server:\n    dependencies:\n      '@ai-sdk/openai-compatible':\n        specifier: ^3.0.35\n        version: 3.0.36(zod@4.6.7)\n      '@perfectman/engine':\n        specifier: workspace:*\n        version: link:../engine";
        assert.ok(text.includes(marker), "fixture did not mutate the intended packages/server @perfectman/engine importer");
        return text.replace(marker, marker.replace("link:../engine", "link:../hotel"));
      });
    }, /workspace link|importer link|link target/u);
  });

  await t.test("manifest production dependency missing from its importer fails closed", (st) => {
    expectRegeneratedFailure(st, "missing importer dependency", (root) => {
      mutateText(root, "packages/measurement-workload/package.json", (text) => {
        const document = JSON.parse(text);
        document.optionalDependencies = { zod: "4.6.7" };
        return `${JSON.stringify(document, null, 2)}\n`;
      });
    }, /lacks optionalDependencies entry zod/u);
  });

  await t.test("lockfile importer specifier mismatch fails closed", (st) => {
    expectRegeneratedFailure(st, "importer specifier mismatch", (root) => {
      mutateText(root, "pnpm-lock.yaml", (text) => {
        const marker = "  packages/server:\n    dependencies:\n      '@ai-sdk/openai-compatible':";
        assert.ok(text.includes(marker), "fixture did not inspect the intended packages/server importer");
        const serverStart = text.indexOf(marker);
        const serverEnd = text.indexOf("\n  packages/", serverStart + marker.length);
        const serverBlock = text.slice(serverStart, serverEnd);
        const mutatedBlock = serverBlock.replace("      zod:\n        specifier: ^4.6.7\n        version: 4.6.7", "      zod:\n        specifier: ^9.9.9\n        version: 4.6.7");
        assert.notEqual(mutatedBlock, serverBlock, "fixture did not mutate the intended zod importer specifier");
        return text.slice(0, serverStart) + mutatedBlock + text.slice(serverEnd);
      });
    }, /specifier .*does not exactly equal manifest specifier/u);
  });

  await t.test("lockfile-present but semver-inconsistent importer version fails closed", (st) => {
    expectRegeneratedFailure(st, "semver inconsistent importer version", (root) => {
      mutateText(root, "pnpm-lock.yaml", (text) => {
        const marker = "  packages/server:\n    dependencies:\n      '@ai-sdk/openai-compatible':";
        assert.ok(text.includes(marker), "fixture did not inspect the intended packages/server importer");
        const serverStart = text.indexOf(marker);
        const serverEnd = text.indexOf("\n  packages/", serverStart + marker.length);
        const serverBlock = text.slice(serverStart, serverEnd);
        const mutatedBlock = serverBlock.replace("      undici:\n        specifier: ^7.29.1\n        version: 7.30.5", "      undici:\n        specifier: ^7.29.1\n        version: 8.10.2");
        assert.notEqual(mutatedBlock, serverBlock, "fixture did not mutate the intended undici importer version");
        return text.slice(0, serverStart) + mutatedBlock + text.slice(serverEnd);
      });
    }, /version\/specifier inconsistency|outside caret specifier/u);
  });

  await t.test("distinct high-precision exact versions are not collapsed by JavaScript Number", (st) => {
    expectRegeneratedFailure(st, "high-precision exact mismatch", (root) => {
      const specifier = "9007199254740993.0.0";
      const locked = "9007199254740992.0.0";
      mutatePackageJson(root, "packages/shared", (document) => {
        document.dependencies.zod = specifier;
      });
      mutateSharedZodImporter(root, specifier, locked);
      addZodPackageResolution(root, locked);
      addSnapshotKey(root, `zod@${locked}`);
    }, /does not exactly equal specifier|version\/specifier inconsistency/u);
  });

  await t.test("leading-zero exact semver components are invalid rather than numerically equal", (st) => {
    expectRegeneratedFailure(st, "leading-zero exact version", (root) => {
      mutatePackageJson(root, "packages/shared", (document) => {
        document.dependencies.zod = "04.6.7";
      });
      mutateSharedZodImporter(root, "04.6.7", "4.6.7");
    }, /unsupported production specifier|unsupported, malformed, or non-exact locked version|version\/specifier inconsistency/u);
  });

  for (const locked of [
    "4.6.7()",
    "4.6.7(zod)",
    "4.6.7(zod@04.6.7)",
    "4.6.7(zod@4.6.7",
    "4.6.7(zod@4.6.7)trailing",
  ]) {
    await t.test(`malformed or empty peer suffix ${locked} fails closed`, (st) => {
      expectRegeneratedFailure(st, `malformed peer suffix ${locked}`, (root) => {
        mutateSharedZodImporter(root, "^4.6.7", locked);
        addSnapshotKey(root, `zod@${locked}`);
      }, /unsupported, malformed, or non-exact locked version\/peer suffix|unsupported, malformed, or non-exact version\/peer suffix|version\/specifier inconsistency/u);
    });
  }

  for (const [specifier, locked] of [
    ["^0.2.3", "0.3.0"],
    ["^0.0.3", "0.0.4"],
  ]) {
    await t.test(`zero-major caret upper bound violation ${specifier} -> ${locked} fails closed`, (st) => {
      expectRegeneratedFailure(st, `caret upper violation ${specifier} ${locked}`, (root) => {
        mutatePackageJson(root, "packages/shared", (document) => {
          document.dependencies.zod = specifier;
        });
        mutateSharedZodImporter(root, specifier, locked);
      }, /outside caret specifier|version\/specifier inconsistency/u);
    });
  }

  await t.test("unexplained workload production importer entry fails closed", (st) => {
    expectRegeneratedFailure(st, "extra workload importer entry", (root) => {
      mutateText(root, "pnpm-lock.yaml", (text) => text.replace(
        "  packages/measurement-workload:\n    devDependencies:",
        "  packages/measurement-workload:\n    dependencies:\n      yaml:\n        specifier: ^2.9.0\n        version: 2.9.0\n    devDependencies:",
      ));
    }, /unexplained dependencies entry yaml absent from the manifest/u);
  });

  await t.test("duplicate workspace package names fail closed rather than choosing a substitution path", (st) => {
    expectRegeneratedFailure(st, "duplicate workspace package name", (root) => {
      const zz = path.join(root, "packages/zz");
      fs.mkdirSync(path.join(zz, "src"), { recursive: true });
      fs.mkdirSync(path.join(zz, "dist"), { recursive: true });
      fs.writeFileSync(path.join(zz, "package.json"), `${JSON.stringify({
        name: "@perfectman/engine",
        version: "0.0.0",
        private: true,
        type: "module",
        exports: { ".": { import: "./dist/index.js", types: "./dist/index.d.ts" } },
      }, null, 2)}\n`);
      fs.writeFileSync(path.join(zz, "src/index.ts"), "export const substituted = true;\n");
      fs.writeFileSync(path.join(zz, "dist/index.js"), "export const substituted = true;\n");
      mutateText(root, "pnpm-lock.yaml", (text) => text
        .replaceAll("link:../engine", "link:../zz")
        .replace("  packages/measurement-workload:", "  packages/zz: {}\n\n  packages/measurement-workload:"));
    }, /duplicate workspace package name|ambiguous duplicate workspace package name|duplicate-workspace-package-name/u);
  });
});

test("exact decimal and zero-major caret positive controls regenerate and check successfully", async (t) => {
  // Use production-only server/undici entries for generic lockfile arithmetic
  // positives. zod/nanoid are runtime-pinned measurement externals whose export
  // surfaces are version-exact; synthetic versions of those packages are not a
  // valid positive runtime-resolution narrative.
  for (const [specifier, locked, synthetic] of [
    ["7.30.5", "7.30.5", false],
    ["9007199254740993.0.0", "9007199254740993.0.0", true],
    ["^0.2.3", "0.2.4", true],
    ["^0.0.3", "0.0.3", true],
  ]) {
    await t.test(`${specifier} satisfied exactly by ${locked}`, (st) => {
      expectRegeneratedSuccess(st, `positive lockfile control ${specifier} ${locked}`, (root) => {
        mutatePackageJson(root, "packages/server", (document) => {
          document.dependencies.undici = specifier;
        });
        mutateServerUndiciImporter(root, specifier, locked);
        if (synthetic) {
          addPackageResolution(root, "undici", locked);
          addSnapshotKey(root, `undici@${locked}`);
        }
      });
    });
  }
});

test("concrete simple multi-peer and nested pnpm peer suffixes regenerate and check successfully", async (t) => {
  for (const locked of [
    "7.30.5(zod@4.6.7)",
    "7.30.5(zod@4.6.7)(nanoid@5.1.16)",
    "7.30.5(zod@4.6.7(nanoid@5.1.16))(nanoid@5.1.16)",
  ]) {
    await t.test(`concrete peer suffix ${locked}`, (st) => {
      expectRegeneratedSuccess(st, `positive peer suffix ${locked}`, (root) => {
        mutateServerUndiciImporter(root, "^7.29.1", locked);
        addSnapshotKey(root, `undici@${locked}`);
      });
    });
  }
});

test("consistent cyclic workspace production links regenerate and check successfully", (t) => {
  const root = makeFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  mutateText(root, "packages/engine/package.json", (text) => {
    const document = JSON.parse(text);
    document.dependencies["@perfectman/server"] = "workspace:*";
    return `${JSON.stringify(document, null, 2)}\n`;
  });
  mutateText(root, "pnpm-lock.yaml", (text) => {
    const marker = "  packages/engine:\n    dependencies:\n      '@perfectman/shared':";
    assert.ok(text.includes(marker), "fixture did not inspect the intended packages/engine importer");
    return text.replace(
      marker,
      "  packages/engine:\n    dependencies:\n      '@perfectman/server':\n        specifier: workspace:*\n        version: link:../server\n      '@perfectman/shared':",
    );
  });
  const write = runChecker(root, ["--write"]);
  assert.equal(write.status, 0, `${write.stdout}\n${write.stderr}`);
  const check = runChecker(root);
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
});
