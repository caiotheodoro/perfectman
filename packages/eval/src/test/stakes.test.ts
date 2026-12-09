import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const load = async <T>(rel: string) => (await import(pathToFileURL(join(ROOT, rel)).href)) as T;

type StakesModule = {
  stakes: (experiment?: string) => {
    models: Record<string, {
      promptOnlyWhenGateNeeded: {
        unwantedHolderMessagesPerScene: { estimate: number; ci95: number[] };
        usdPer1000Scenes: number | null;
        priceSource: { url?: string; reason?: string };
      };
    }>;
  };
  linkedCosts: (rows: Array<{ startedAt: string; finishedAt: string }>, calls: Array<{ ts: number }>) => Array<{ completions: number }>;
};
const { stakes, linkedCosts } = await load<StakesModule>("experiments/decision-gate/stakes/stakes.mjs");
const readJson = <T,>(rel: string) => JSON.parse(readFileSync(join(ROOT, rel), "utf8")) as T;
const readJsonl = (rel: string) => readFileSync(join(ROOT, rel), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as never);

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

  it("--check fails on an edited stakes.json", () => {
    const tmp = mkdtempSync(join(tmpdir(), "pm-stakes-"));
    const exp = join(tmp, "experiments/decision-gate");
    mkdirSync(join(exp, "stakes/results"), { recursive: true });
    mkdirSync(join(exp, "sampled/results"), { recursive: true });
    cpSync(join(ROOT, "experiments/decision-gate/analyze.mjs"), join(exp, "analyze.mjs"));
    cpSync(join(ROOT, "experiments/decision-gate/stakes/stakes.mjs"), join(exp, "stakes/stakes.mjs"));
    cpSync(join(ROOT, "experiments/decision-gate/stakes/prices.json"), join(exp, "stakes/prices.json"));
    for (const model of ["qwen15", "llama1b"]) {
      for (const prefix of ["analysis", "rows", "calls"]) {
        symlinkSync(join(ROOT, `experiments/decision-gate/sampled/results/${prefix}-${model}.json${prefix === "analysis" ? "" : "l"}`), join(exp, `sampled/results/${prefix}-${model}.json${prefix === "analysis" ? "" : "l"}`));
      }
    }
    const original = readFileSync(join(ROOT, "experiments/decision-gate/stakes/results/stakes.json"), "utf8");
    writeFileSync(join(exp, "stakes/results/stakes.json"), original.replace("1.2666666666666666", "1.2666666666666667"));
    const expAlias = join(tmp, "exp-alias");
    symlinkSync(exp, expAlias, { type: "junction" });
    const r = spawnSync(process.execPath, [join(expAlias, "stakes/stakes.mjs"), "--check"], { encoding: "utf8", cwd: tmp });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("does not match");
  });
});
