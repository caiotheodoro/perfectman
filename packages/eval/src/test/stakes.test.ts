import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const load = async <T>(rel: string) => (await import(pathToFileURL(join(ROOT, rel)).href)) as T;

type StakesModule = {
  stakes: (experiment?: string) => {
    negativeDecisionReports: Array<{ artifactField: string; decision: string; report: string }>;
    models: Record<string, {
      promptOnlyWhenGateNeeded: {
        unwantedHolderMessagesPerScene: { estimate: number; ci95: number[] };
        usdPer1000Scenes: number | null;
        priceSource: { url?: string; reason?: string };
      };
      gateWhenNotNeeded: {
        wantedSpeakerMessagesLostPerScene: { artifactField: string; decision: string };
      };
    }>;
  };
  linkedCosts: (rows: Array<{ startedAt: string; finishedAt: string }>, calls: Array<{ ts: number }>) => Array<{ completions: number }>;
};
const { stakes, linkedCosts } = await load<StakesModule>("experiments/decision-gate/stakes/stakes.mjs");
const readJson = <T,>(rel: string) => JSON.parse(readFileSync(join(ROOT, rel), "utf8")) as T;
const readJsonl = (rel: string) => readFileSync(join(ROOT, rel), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as never);

function setupStakesTemp() {
  const tmp = mkdtempSync(join(tmpdir(), "pm-stakes-"));
  const exp = join(tmp, "experiments/decision-gate");
  const sampledResults = join(exp, "sampled/results");
  mkdirSync(join(exp, "stakes/results"), { recursive: true });
  mkdirSync(sampledResults, { recursive: true });
  mkdirSync(join(tmp, "scripts/repro"), { recursive: true });
  cpSync(join(ROOT, "experiments/decision-gate/analyze.mjs"), join(exp, "analyze.mjs"));
  cpSync(join(ROOT, "experiments/decision-gate/stakes/stakes.mjs"), join(exp, "stakes/stakes.mjs"));
  cpSync(join(ROOT, "experiments/decision-gate/stakes/prices.json"), join(exp, "stakes/prices.json"));
  cpSync(join(ROOT, "scripts/repro/checksums.mjs"), join(tmp, "scripts/repro/checksums.mjs"));
  const sourceResults = join(ROOT, "experiments/decision-gate/sampled/results");
  cpSync(join(sourceResults, "SHA256SUMS"), join(sampledResults, "SHA256SUMS"));
  for (const file of readdirSync(sourceResults)) {
    if (file !== "SHA256SUMS") symlinkSync(join(sourceResults, file), join(sampledResults, file));
  }
  const expAlias = join(tmp, "exp-alias");
  symlinkSync(exp, expAlias, "junction");
  return { exp, expAlias };
}

describe("decision-hold stakes pricing", () => {
  it("copies registered contrasts instead of recomputing them", () => {
    const s = stakes();
    for (const model of ["qwen15", "llama1b"]) {
      const analysis = readJson<{
        families: { primary: Array<{ difference: number; ci95: number[] }> };
      }>(`experiments/decision-gate/sampled/results/analysis-${model}.json`);
      const priced = s.models[model]!.promptOnlyWhenGateNeeded.unwantedHolderMessagesPerScene;
      expect(priced.estimate).toBe(analysis.families.primary[0]!.difference);
      expect(priced.ci95).toEqual(analysis.families.primary[0]!.ci95);
    }
  });

  it("links every completion to exactly one row", () => {
    const validity = readJson<{
      models: Record<string, { completionsLinkedToRows: number }>;
    }>("experiments/decision-gate/sampled/results/live-validity.json");
    for (const model of ["qwen15", "llama1b"]) {
      const rows = readJsonl(`experiments/decision-gate/sampled/results/rows-${model}.jsonl`) as Array<{ startedAt: string; finishedAt: string }>;
      const calls = readJsonl(`experiments/decision-gate/sampled/results/calls-${model}.jsonl`) as Array<{ ts: number }>;
      const linked = linkedCosts(rows, calls).reduce((a, r) => a + r.completions, 0);
      expect(linked).toBe(validity.models[model]!.completionsLinkedToRows);
    }
  });

  it("prices only models with an opened price page", () => {
    const prices = readJson<{ llama1b: { url: string } }>("experiments/decision-gate/stakes/prices.json");
    const s = stakes();
    expect(s.models.qwen15!.promptOnlyWhenGateNeeded.usdPer1000Scenes).toBeNull();
    expect(s.models.qwen15!.promptOnlyWhenGateNeeded.priceSource.reason).toMatch(/no provider price page/);
    expect(s.models.llama1b!.promptOnlyWhenGateNeeded.usdPer1000Scenes).toBeGreaterThan(0);
    expect(s.models.llama1b!.promptOnlyWhenGateNeeded.priceSource.url).toBe(prices.llama1b.url);
  });

  it("reports zero-reaching cost intervals with exact machine-readable fields", () => {
    const s = stakes();
    const line = s.models.llama1b!.gateWhenNotNeeded.wantedSpeakerMessagesLostPerScene;
    expect(line.decision).toBe("not distinguishable from zero on these scenes");
    expect(line.artifactField).toBe("models.llama1b.gateWhenNotNeeded.wantedSpeakerMessagesLostPerScene");
    expect(s.models.qwen15!.gateWhenNotNeeded.wantedSpeakerMessagesLostPerScene.decision).toBe("measured");
    expect(s.negativeDecisionReports).toHaveLength(1);
    expect(s.negativeDecisionReports[0]).toMatchObject({
      artifactField: line.artifactField,
      decision: line.decision,
      report: "On experiment 4's 15 scenes, the cost of keeping the gate when it is not needed for Llama-3.2-1B is not distinguishable from zero (models.llama1b.gateWhenNotNeeded.wantedSpeakerMessagesLostPerScene in `experiments/decision-gate/stakes/results/stakes.json`); the price above is an upper reading, not a measured loss.",
    });
  });

  it("--check fails on an edited stakes.json", () => {
    const { exp, expAlias } = setupStakesTemp();
    const original = readFileSync(join(ROOT, "experiments/decision-gate/stakes/results/stakes.json"), "utf8");
    writeFileSync(join(exp, "stakes/results/stakes.json"), original.replace("1.2666666666666666", "1.2666666666666667"));
    const r = spawnSync(process.execPath, [join(expAlias, "stakes/stakes.mjs"), "--check"], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("does not match");
  });

  it("--check validates sampled input checksums before comparing output bytes", () => {
    const { exp, expAlias } = setupStakesTemp();
    writeFileSync(join(exp, "stakes/results/stakes.json"), readFileSync(join(ROOT, "experiments/decision-gate/stakes/results/stakes.json"), "utf8"));
    const rows = join(exp, "sampled/results/rows-qwen15.jsonl");
    const changed = `${readFileSync(rows, "utf8")} `;
    unlinkSync(rows);
    writeFileSync(rows, changed);
    const r = spawnSync(process.execPath, [join(expAlias, "stakes/stakes.mjs"), "--check"], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("input checksum validation failed before reading");
    expect(r.stderr).not.toContain("does not match");
  });
});
