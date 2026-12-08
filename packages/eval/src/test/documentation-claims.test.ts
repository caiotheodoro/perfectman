import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const compact = (text: string): string => text.replace(/\s+/g, " ");

describe("documentation claims about real models, provenance, and consult exposure", () => {
  const readme = compact(read("README.md"));
  const experiments = compact(read("experiments/README.md"));
  const docsReadme = compact(read("docs/README.md"));
  const examplesReadme = compact(read("examples/simulations/README.md"));
  const relatedWorkNotes = compact(read("docs/research/related-work/notes.md"));

  it("keeps the real-model quickstart explicit that the committed qwen examples are preflight-blocked", () => {
    expect(readme).toContain("run-start preflight checks every non-mock agent against the persona-provenance gate before endpoint health probes");
    expect(readme).toContain("copying them is expected to fail preflight closed");
    expect(readme).toContain("copying it must fail the preflight");
    expect(readme).toContain("not consent evidence or a deployment-safety claim");
    expect(readme).toContain("endpoint classifier cannot prove what that loopback service does with a prompt");
    expect(docsReadme).toContain("are expected to fail preflight");
    expect(docsReadme).toContain("loopback service is a proxy to external providers");
    expect(examplesReadme).toContain("not directly runnable quickstarts");
    expect(examplesReadme.match(/preflight-blocked for real-model use/g)).toHaveLength(3);
  });

  it("keeps the quickstart warning aligned with the actual example fixtures", () => {
    for (const file of [
      "examples/simulations/qwen3-local.example.json",
      "examples/simulations/qwen3-8b.example.json",
      "examples/simulations/freellmapi.example.json",
    ]) {
      const config = JSON.parse(read(file)) as { agents: Array<{ promptProfile?: { provenance?: unknown } }> };
      expect(config.agents.length, file).toBeGreaterThan(0);
      expect(config.agents.every((agent) => agent.promptProfile?.provenance === undefined), file).toBe(true);
    }
  });

  it("does not restore the overbroad claim that no person's data was used", () => {
    expect(experiments).not.toContain("no person's data is used");
    expect(experiments).toContain("unresolved pre-round-17 source whose consent status is unknown");
    expect(experiments).toContain("historical real-person-derived lineage");
  });

  it("keeps the current live-rerun provenance boundary beside the rerun commands", () => {
    expect(experiments).toContain("## Current live-rerun boundary");
    expect(experiments).toContain("not as a currently usable measurement path");
    expect(experiments).toContain("provenance-blocked no-op rows rather than evidence about the model");
    expect(experiments.indexOf("## Current live-rerun boundary")).toBeLessThan(experiments.indexOf("## Run experiment 3's live part again"));
  });

  it("foregrounds consult exposure beside the published Qwen verdict summaries", () => {
    for (const text of [readme, experiments, relatedWorkNotes]) {
      expect(text).toContain("no consult-rate-matched random-decision arm");
    }
    expect(readme).toContain("primary always-act and coin-act contrasts do not hold");
    expect(readme).toContain("decision content rather than consult opportunity caused restraint");
    expect(readme.indexOf("no consult-rate-matched random-decision arm")).toBeLessThan(readme.indexOf("Qwen2.5-1.5B has both primary"));
    expect(experiments).toContain("opportunity to speak remains a confound");
    expect(experiments.indexOf("unequal holder-consult exposure")).toBeLessThan(experiments.indexOf("Neither consult-equal control separates"));
  });
});
