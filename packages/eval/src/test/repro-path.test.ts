import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
interface FetchModelsModule {
  MODELS: Record<string, { revision: string; file: string; bytes: number; sha256: string; modelId: string }>;
}

const { checkSums } = await load<ChecksumsModule>("scripts/repro/checksums.mjs");
const { toEpochSeconds } = await load<CutoffModule>("scripts/repro/cutoff.mjs");
const { MODELS } = await load<FetchModelsModule>("scripts/repro/fetch-models.mjs");

describe("portable reproduction path", () => {
  it("checkSums accepts every committed results folder", () => {
    for (const dir of [
      "experiments/decision-gate/results",
      "experiments/decision-gate/hold/results",
      "experiments/decision-gate/sampled/results",
    ]) {
      expect(checkSums(join(ROOT, dir))).toEqual([]);
    }
  });

  it("checkSums reports a changed byte", () => {
    const dir = mkdtempSync(join(tmpdir(), "pm-sums-"));
    writeFileSync(join(dir, "effort.json"), "{\"x\":1}\n");
    const originalHash = createHash("sha256").update(readFileSync(join(dir, "effort.json"))).digest("hex");
    writeFileSync(join(dir, "SHA256SUMS"), `${originalHash}  effort.json\n`);
    writeFileSync(join(dir, "effort.json"), "{\"x\":2}\n");
    expect(checkSums(dir)).toHaveLength(1);
    expect(checkSums(dir)[0]).toContain("effort.json");
  });

  it("checkSums reports a malformed line instead of crashing", () => {
    const dir = mkdtempSync(join(tmpdir(), "pm-sums-bad-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SHA256SUMS"), "not-a-sum\n");
    expect(checkSums(dir)[0]).toContain("malformed SHA256SUMS line");
  });

  it("toEpochSeconds matches Date.parse and rejects zoneless input", () => {
    expect(toEpochSeconds("2026-12-07T00:00:00Z")).toBe(Date.parse("2026-12-07T00:00:00Z") / 1000);
    expect(toEpochSeconds("2026-12-07T01:00:00+01:00")).toBe(Date.parse("2026-12-07T01:00:00+01:00") / 1000);
    expect(() => toEpochSeconds("2026-12-07T00:00:00")).toThrow(/no explicit zone/);
  });

  it("models.json matches the pre-registration and frozen live runner", () => {
    const prereq = readFileSync(join(ROOT, "experiments/decision-gate/sampled/PRE-REGISTRATION.md"), "utf8");
    const runner = readFileSync(join(ROOT, "experiments/decision-gate/sampled/run-live.sh"), "utf8");
    for (const model of Object.values(MODELS)) {
      expect(prereq).toContain(model.revision);
      expect(prereq).toContain(model.file);
      expect(prereq.replaceAll(",", "")).toContain(String(model.bytes));
      expect(prereq).toContain(model.sha256);
      expect(runner).toContain(model.sha256);
      expect(runner).toContain(model.modelId);
    }
  });

  it("the live mode refuses experiment 4", () => {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts/repro/headline.mjs"), "--live", "--experiment", "sampled"], { encoding: "utf8", cwd: ROOT });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/provenance/i);
  });
});
