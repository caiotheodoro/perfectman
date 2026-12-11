import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const load = async <T>(rel: string) => (await import(pathToFileURL(join(ROOT, rel)).href)) as T;

interface ChecksumsModule {
  checkSums: (dir: string) => string[];
}
interface CutoffModule {
  toEpochSeconds: (iso: string) => number;
}
interface RegisteredModel {
  revision: string;
  file: string;
  bytes: number;
  sha256: string;
  modelId: string;
}
interface FetchModelsModule {
  MODELS: { qwen15: RegisteredModel; llama1b: RegisteredModel } & Record<string, RegisteredModel>;
  ensureModel: (key: string, cache?: string, fetchImpl?: typeof fetch) => Promise<{ path: string }>;
  modelRegistryProblems: (models: Record<string, unknown>, expectedKeys?: readonly string[]) => string[];
}
interface NodeVersionModule {
  assertNode22: (version?: string) => void;
}
interface HeadlineModule {
  fromRows: (id: string, experiment: {
    models: string[];
    inputs?: (model: string) => Record<string, string>;
    analyze: (model: string, out: string, inputs: Record<string, string>) => string[];
    committed: (model: string) => string;
    report: string[];
  }) => { problems: string[]; table: unknown[] };
}

const { checkSums } = await load<ChecksumsModule>("scripts/repro/checksums.mjs");
const { toEpochSeconds } = await load<CutoffModule>("scripts/repro/cutoff.mjs");
const { MODELS, ensureModel, modelRegistryProblems } = await load<FetchModelsModule>("scripts/repro/fetch-models.mjs");
const { assertNode22 } = await load<NodeVersionModule>("scripts/repro/node-version.mjs");
const { fromRows } = await load<HeadlineModule>("scripts/repro/headline.mjs");

const hashText = (text: string) => createHash("sha256").update(text).digest("hex");
function checksumDir(entries: Record<string, string>, extraPinned: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "pm-sums-"));
  const lines = [];
  for (const [name, text] of Object.entries(entries)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    lines.push(`${hashText(text)}  ${name}`);
  }
  lines.push(...extraPinned);
  writeFileSync(join(dir, "SHA256SUMS"), `${lines.join("\n")}\n`);
  return { dir, entries };
}

describe("portable reproduction path", () => {
  it("checkSums accepts every committed results folder with a checksum manifest", () => {
    for (const dir of [
      "experiments/decision-gate/results",
      "experiments/decision-gate/hold/results",
      "experiments/decision-gate/sampled/results",
      "experiments/decision-gate/sampled/pilot",
      "experiments/decision-gate/stakes/results",
    ]) {
      expect(checkSums(join(ROOT, dir))).toEqual([]);
    }
  });

  it("checkSums reports a changed byte", () => {
    const { dir } = checksumDir({ "effort.json": "{\"x\":1}\n" });
    writeFileSync(join(dir, "effort.json"), "{\"x\":2}\n");
    expect(checkSums(dir)).toHaveLength(1);
    expect(checkSums(dir)[0]).toContain("effort.json");
  });

  it("checkSums reports a malformed line instead of crashing", () => {
    const dir = mkdtempSync(join(tmpdir(), "pm-sums-bad-"));
    writeFileSync(join(dir, "SHA256SUMS"), "not-a-sum\n");
    expect(checkSums(dir)[0]).toContain("malformed SHA256SUMS line");
  });

  it("checkSums reports a missing pinned file", () => {
    const dir = mkdtempSync(join(tmpdir(), "pm-sums-missing-"));
    writeFileSync(join(dir, "SHA256SUMS"), `${hashText("x")}  absent.json\n`);
    expect(checkSums(dir).join("\n")).toContain("absent.json");
  });

  it("checkSums rejects path traversal, absolute paths, duplicates, and self-pins", () => {
    for (const [pinned, expected] of [
      [`${hashText("x")}  ../escape.json`, "traversing"],
      [`${hashText("x")}  /tmp/escape.json`, "absolute"],
      [`${hashText("x")}  C:escape.json`, "absolute"],
      [`${hashText("x")}  nested/../../escape.json`, "traversing"],
      [`${hashText("x")}  SHA256SUMS`, "cannot pin itself"],
    ] as const) {
      const { dir } = checksumDir({ "ok.json": "ok\n" }, [pinned]);
      expect(checkSums(dir).join("\n"), pinned).toContain(expected);
    }
    const duplicated = checksumDir({ "ok.json": "ok\n" }, [`${hashText("ok\n")}  ok.json`]);
    expect(checkSums(duplicated.dir).join("\n")).toContain("duplicate pinned path");
  });

  it("checkSums rejects symlinked pinned files and symlinked parent directories", () => {
    const outside = mkdtempSync(join(tmpdir(), "pm-sums-outside-"));
    writeFileSync(join(outside, "secret.json"), "outside\n");
    writeFileSync(join(outside, "linked.json"), "outside\n");
    const linkedFile = checksumDir({ "ok.json": "ok\n" }, [`${hashText("outside\n")}  linked.json`]);
    symlinkSync(join(outside, "secret.json"), join(linkedFile.dir, "linked.json"));
    expect(checkSums(linkedFile.dir).join("\n")).toContain("linked.json");

    const linkedParent = checksumDir({ "ok.json": "ok\n" }, [`${hashText("outside\n")}  nested/linked.json`]);
    symlinkSync(outside, join(linkedParent.dir, "nested"));
    expect(checkSums(linkedParent.dir).join("\n")).toContain("nested/linked.json");
  });


  it("checksum manifests use standard pin-list semantics for unpinned neighbors", () => {
    const { dir } = checksumDir({ "pinned.json": "pinned\n" });
    writeFileSync(join(dir, "stale-unpinned.json"), "attacker controlled but outside the manifest\n");
    expect(checkSums(dir)).toEqual([]);
  });

  it("checkSums rejects a symlinked checksum-root alias", () => {
    const { dir } = checksumDir({ "pinned.json": "pinned\n" });
    const alias = join(tmpdir(), `pm-sums-alias-${process.pid}-${Date.now()}`);
    symlinkSync(dir, alias, "dir");
    expect(checkSums(alias).join("\n")).toContain("checksum root is not a controlled regular directory");
  });

  it("toEpochSeconds strictly accepts valid explicit-zone ISO instants", () => {
    expect(toEpochSeconds("2026-12-07T00:00:00Z")).toBe(Date.parse("2026-12-07T00:00:00Z") / 1000);
    expect(toEpochSeconds("2026-12-07T01:00:00+01:00")).toBe(Date.parse("2026-12-07T01:00:00+01:00") / 1000);
    expect(toEpochSeconds("2024-02-29T23:59:59.999Z")).toBe(Math.floor(Date.parse("2024-02-29T23:59:59.999Z") / 1000));
    expect(toEpochSeconds("2024-02-29T23:59:59.123456789Z")).toBe(Date.parse("2024-02-29T23:59:59Z") / 1000);
  });

  it("toEpochSeconds rejects impossible dates, parser-lenient forms, and malformed components", () => {
    for (const invalid of [
      "2026-02-30T00:00:00Z",
      "2023-02-29T00:00:00Z",
      "2026-04-31T00:00:00Z",
      "March 1 2026 Z",
      "Sun, 01 Mar 2026 00:00:00 GMT",
      "2026-12-07T00:00:00",
      "2026-12-07T00:00Z",
      "2026-12-07T00:00:00+0100",
      "2026-12-07T24:00:00Z",
      "2026-12-07T00:60:00Z",
      "2026-12-07T00:00:60Z",
      "2026-12-07T00:00:00+24:00",
      "2026-12-07T00:00:00+01:60",
      "2026-12-07T00:00:00.Z",
      "2026-12-07T00:00:00.xZ",
      "2026-13-01T00:00:00Z/2026-12-02T00:00:00Z",
      "not-a-timeZ",
    ]) {
      expect(() => toEpochSeconds(invalid), invalid).toThrow(/not a valid instant|no explicit zone/);
    }
  });

  it("the Node runtime guard accepts only the pinned major line", () => {
    expect(() => assertNode22("v22.23.5")).not.toThrow();
    expect(() => assertNode22("v24.0.0")).toThrow(/Node 22\.x/);
    expect(() => assertNode22("v26.0.0")).toThrow(/Node 22\.x/);
  });

  it("models.json matches the pre-registration and frozen live runner", () => {
    const prereq = readFileSync(join(ROOT, "experiments/decision-gate/sampled/PRE-REGISTRATION.md"), "utf8");
    const runner = readFileSync(join(ROOT, "experiments/decision-gate/sampled/run-live.sh"), "utf8");
    for (const model of Object.values(MODELS)) {
      expect(model.file).not.toMatch(/[\\/]|\.\./);
      expect(prereq).toContain(model.revision);
      expect(prereq).toContain(model.file);
      expect(prereq.replaceAll(",", "")).toContain(String(model.bytes));
      expect(prereq).toContain(model.sha256);
      expect(runner).toContain(model.sha256);
      expect(runner).toContain(model.modelId);
    }
  });

  it("model registry validation rejects cache-escaping or malformed metadata", () => {
    const valid = MODELS.qwen15;
    expect(modelRegistryProblems({ valid })).toEqual([]);
    expect(modelRegistryProblems({ bad: { ...valid, file: "../weights.gguf" } }).join("\n")).toContain("cache-safe");
    expect(modelRegistryProblems({ bad: { ...valid, revision: "main" } }).join("\n")).toContain("revision");
    expect(modelRegistryProblems({ bad: { ...valid, sha256: "0" } }).join("\n")).toContain("sha256");
    expect(modelRegistryProblems({ bad: { ...valid, unexpected: true } }).join("\n")).toContain("exactly the registered metadata fields");
  });

  it("model registry validation rejects traversal-like, encoded, control, missing, and extra shapes", () => {
    const valid = MODELS.qwen15;
    for (const repo of ["../evil", "%2e%2e/evil", "evil\n/x", ".hidden/x", "a//b", "a/b/c"]) {
      expect(modelRegistryProblems({ bad: { ...valid, repo } }).join("\n"), repo).toContain("invalid repository");
    }
    for (const file of ["..\nweights.gguf", "%2e%2e.gguf", "evil\n.gguf", "a/b.gguf", "a\\b.gguf", "..", "."]) {
      expect(modelRegistryProblems({ bad: { ...valid, file } }).join("\n"), JSON.stringify(file)).toContain("cache-safe");
    }
    expect(modelRegistryProblems(MODELS, ["qwen15", "llama1b"])).toEqual([]);
    expect(modelRegistryProblems({ qwen15: valid }, ["qwen15", "llama1b"]).join("\n")).toContain("exactly match");
    expect(modelRegistryProblems({ ...MODELS, extra: valid }, ["qwen15", "llama1b"]).join("\n")).toContain("exactly match");
  });


  it("model fetch refuses a preexisting .part symlink before writing and preserves its victim", async () => {
    const cache = mkdtempSync(join(tmpdir(), "pm-model-cache-"));
    const victim = join(cache, "victim.txt");
    writeFileSync(victim, "original");
    symlinkSync(victim, join(cache, `${MODELS.qwen15.file}.part`));
    const fakeFetch = (() => Promise.resolve(new Response("attacker bytes", { status: 200 }))) as typeof fetch;
    await expect(ensureModel("qwen15", cache, fakeFetch)).rejects.toThrow(/preexisting temporary path refused/);
    expect(readFileSync(victim, "utf8")).toBe("original");
  });

  it("model fetch refuses symlinked and non-regular cache destinations and symlinked cache roots", async () => {
    const cache = mkdtempSync(join(tmpdir(), "pm-model-cache-"));
    const victim = join(cache, "victim.txt");
    writeFileSync(victim, "original");
    const dest = join(cache, MODELS.qwen15.file);
    symlinkSync(victim, dest);
    const impossibleFetch = (() => Promise.reject(new Error("fetch must not be reached"))) as typeof fetch;
    await expect(ensureModel("qwen15", cache, impossibleFetch)).rejects.toThrow(/symbolic link refused/);
    expect(readFileSync(victim, "utf8")).toBe("original");

    const directoryCache = mkdtempSync(join(tmpdir(), "pm-model-cache-"));
    mkdirSync(join(directoryCache, MODELS.qwen15.file));
    await expect(ensureModel("qwen15", directoryCache, impossibleFetch)).rejects.toThrow(/not a regular file/);

    const realCache = mkdtempSync(join(tmpdir(), "pm-model-cache-real-"));
    const alias = join(tmpdir(), `pm-model-cache-alias-${process.pid}-${Date.now()}`);
    symlinkSync(realCache, alias);
    await expect(ensureModel("qwen15", alias, impossibleFetch)).rejects.toThrow(/cache root .*symbolic link refused/);
  });

  it("an absent model with a failed fetch fails closed and leaves no servable artifact", async () => {
    const cache = mkdtempSync(join(tmpdir(), "pm-model-cache-"));
    const failingFetch = (() => Promise.resolve(new Response("forbidden", { status: 403 }))) as typeof fetch;
    await expect(ensureModel("qwen15", cache, failingFetch)).rejects.toThrow(/HTTP 403/);
    expect(readdirSync(cache)).toEqual([]);
  });

  it("a corrupt cached model is quarantined rather than served", async () => {
    const cache = mkdtempSync(join(tmpdir(), "pm-model-cache-"));
    const dest = join(cache, MODELS.qwen15.file);
    writeFileSync(dest, "not a model");
    const impossibleFetch = (() => Promise.reject(new Error("fetch must not be reached for an existing file"))) as typeof fetch;
    await expect(ensureModel("qwen15", cache, impossibleFetch)).rejects.toThrow(/mismatch quarantined/);
    expect(existsSync(dest)).toBe(false);
    expect(readdirSync(cache).some((name) => name.startsWith(`${MODELS.qwen15.file}.quarantined-`))).toBe(true);
  });

  it("from-rows regeneration mismatch, missing output, and report drift fail closed in synthetic fixtures", () => {
    const fixture = mkdtempSync(join(tmpdir(), "pm-headline-fixture-"));
    const committed = join(fixture, "committed-analysis.json");
    const committedText = `${JSON.stringify({ families: { primary: [] } })}\n`;
    writeFileSync(committed, committedText);
    const analyzeWritesDifferent = join(fixture, "analyze-different.mjs");
    writeFileSync(analyzeWritesDifferent, 'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], "different\\n");\n');
    const analyzeWritesSame = join(fixture, "analyze-same.mjs");
    writeFileSync(analyzeWritesSame, `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], ${JSON.stringify(committedText)});\n`);
    const analyzeWritesNothing = join(fixture, "analyze-nothing.mjs");
    writeFileSync(analyzeWritesNothing, 'process.exit(0);\n');
    const reportOk = join(fixture, "report-ok.mjs");
    writeFileSync(reportOk, 'process.exit(0);\n');
    const reportBad = join(fixture, "report-bad.mjs");
    writeFileSync(reportBad, 'console.error("report drift"); process.exit(1);\n');
    const committedRel = relative(ROOT, committed);
    const shape = (analyze: string, report: string) => ({
      models: ["synthetic"],
      analyze: (_model: string, out: string) => [analyze, out],
      committed: () => committedRel,
      report: [report],
    });

    expect(fromRows("synthetic", shape(analyzeWritesDifferent, reportOk)).problems.join("\n")).toContain("regenerated analysis differs");
    expect(fromRows("synthetic", shape(analyzeWritesNothing, reportOk)).problems.join("\n")).toContain("wrote no output");
    expect(fromRows("synthetic", shape(analyzeWritesSame, reportBad)).problems.join("\n")).toContain("report --check");
    expect(fromRows("synthetic", shape(analyzeWritesSame, reportOk)).problems).toEqual([]);
  });


  it("from-rows copies inputs, detects scratch input mutation, and refuses output symlink laundering", () => {
    const fixture = mkdtempSync(join(tmpdir(), "pm-headline-inputs-"));
    const input = join(fixture, "rows.jsonl");
    writeFileSync(input, '{"row":1}\n');
    const committed = join(fixture, "committed-analysis.json");
    const committedText = `${JSON.stringify({ families: { primary: [] } })}\n`;
    writeFileSync(committed, committedText);
    const reportOk = join(fixture, "report-ok.mjs");
    writeFileSync(reportOk, "process.exit(0);\n");
    const analyzeUsesCopy = join(fixture, "analyze-use-copy.mjs");
    writeFileSync(analyzeUsesCopy, `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[3], ${JSON.stringify(committedText)});\n`);
    const analyzeMutatesCopy = join(fixture, "analyze-mutates-copy.mjs");
    writeFileSync(analyzeMutatesCopy, `import { appendFileSync, writeFileSync } from "node:fs"; appendFileSync(process.argv[2], "mutation\\n"); writeFileSync(process.argv[3], ${JSON.stringify(committedText)});\n`);
    const analyzeSymlinksOutput = join(fixture, "analyze-symlinks-output.mjs");
    writeFileSync(analyzeSymlinksOutput, 'import { symlinkSync } from "node:fs"; symlinkSync(process.argv[2], process.argv[3]);\n');
    const inputRel = relative(ROOT, input);
    const committedRel = relative(ROOT, committed);
    const shape = (analyze: string, copyMode: "use" | "mutate" | "symlink") => ({
      models: ["synthetic"],
      inputs: () => ({ rows: inputRel }),
      analyze: (_model: string, out: string, inputs: Record<string, string>) => copyMode === "symlink" ? [analyze, committed, out] : [analyze, inputs.rows!, out],
      committed: () => committedRel,
      report: [reportOk],
    });

    expect(fromRows("synthetic", shape(analyzeUsesCopy, "use")).problems).toEqual([]);
    expect(fromRows("synthetic", shape(analyzeMutatesCopy, "mutate")).problems.join("\n")).toContain("scratch copy sha256 changed after analysis");
    expect(fromRows("synthetic", shape(analyzeSymlinksOutput, "symlink")).problems.join("\n")).toContain("analysis output is a symbolic link");
    expect(readFileSync(input, "utf8")).toBe('{"row":1}\n');
  });

  it("from-rows refuses symlinked analysis inputs", () => {
    const fixture = mkdtempSync(join(tmpdir(), "pm-headline-input-link-"));
    const victim = join(fixture, "victim.jsonl");
    writeFileSync(victim, "{}\n");
    const input = join(fixture, "rows.jsonl");
    symlinkSync(victim, input);
    const committed = join(fixture, "committed-analysis.json");
    writeFileSync(committed, `${JSON.stringify({ families: { primary: [] } })}\n`);
    const reportOk = join(fixture, "report-ok.mjs");
    writeFileSync(reportOk, "process.exit(0);\n");
    const analyze = join(fixture, "analyze.mjs");
    writeFileSync(analyze, "process.exit(0);\n");
    expect(fromRows("synthetic", {
      models: ["synthetic"],
      inputs: () => ({ rows: relative(ROOT, input) }),
      analyze: (_model: string, out: string, inputs: Record<string, string>) => [analyze, inputs.rows!, out],
      committed: () => relative(ROOT, committed),
      report: [reportOk],
    }).problems.join("\n")).toContain("symbolic link refused");
  });

  it("the live mode refuses experiment 4", () => {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts/repro/headline.mjs"), "--live", "--experiment", "sampled"], { encoding: "utf8", cwd: ROOT });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/provenance/i);
  });

  it("the live mode refuses replication before a complete registered freeze and outcome", () => {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts/repro/headline.mjs"), "--live", "--experiment", "replication"], { encoding: "utf8", cwd: ROOT });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/no publicly frozen pre-registration or committed rows/i);
  });

  it("headline reproduction rejects unknown and contradictory arguments", () => {
    for (const argv of [["--bogus"], ["--live", "--from-rows"], ["--experiment"], ["--live", "--experiment", "unknown"]]) {
      const r = spawnSync(process.execPath, [join(ROOT, "scripts/repro/headline.mjs"), ...argv], { encoding: "utf8", cwd: ROOT });
      expect(r.status, argv.join(" ")).toBe(2);
      expect(r.stderr, argv.join(" ")).toMatch(/REFUSED/);
    }
  });
});
