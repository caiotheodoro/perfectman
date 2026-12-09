import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function v1Targets() {
  const docs = read("docs/README.md");
  const section = docs.split("## V1 Target Behaviors")[1]?.split("## Running A Simulation")[0] ?? "";
  return [...section.matchAll(/^- (.+)$/gm)].map((m) => (m[1] ?? "").trim());
}

describe("docs/PLAN-STATUS.md", () => {
  it("has one row per V1 target", () => {
    const status = read("docs/PLAN-STATUS.md");
    const targets = v1Targets();
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) expect(status, target).toContain(target);
  });

  it("every open row names a trigger and a tracking link", () => {
    const rows = read("docs/PLAN-STATUS.md").split("\n").filter((line) => line.startsWith("| ") && !line.includes("V1 target") && !line.startsWith("|---"));
    for (const row of rows) {
      const cells = row.split("|").slice(1, -1).map((c) => c.trim());
      expect((cells[5] ?? "").length, row).toBeGreaterThan(0);
      expect((cells[6] ?? "").length, row).toBeGreaterThan(0);
      expect((cells[7] ?? "").length, row).toBeGreaterThan(0);
    }
  });
});
