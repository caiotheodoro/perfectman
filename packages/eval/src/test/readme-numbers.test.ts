import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const load = async <T>(rel: string) => (await import(pathToFileURL(join(ROOT, rel)).href)) as T;
type Checker = {
  checkNumbers: (root?: string) => string[];
  proseLines: (text: string) => string[];
};
const { checkNumbers, proseLines } = await load<Checker>("scripts/ci/check-readme-numbers.mjs");

function tempDocsRoot(): string {
  const tmp = mkdtempSync(join(tmpdir(), "pm-readme-numbers-"));
  const manifest = JSON.parse(readFileSync(join(ROOT, "scripts/ci/readme-numbers.json"), "utf8")) as {
    files: string[];
    bindings: Array<{ values: Array<{ source: string }> }>;
  };
  const files = new Set(["scripts/ci/readme-numbers.json", ...manifest.files, ...manifest.bindings.flatMap((b) => b.values.map((v) => v.source))]);
  for (const rel of files) {
    const dest = join(tmp, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(ROOT, rel), dest);
  }
  return tmp;
}

describe("README number provenance", () => {
  it("passes on the committed docs", () => {
    expect(checkNumbers(ROOT)).toEqual([]);
  });

  it("fails when one bound README figure is edited", () => {
    const tmp = tempDocsRoot();
    const path = join(tmp, "README.md");
    writeFileSync(path, readFileSync(path, "utf8").replace("325 of 336", "326 of 336"));
    const problems = checkNumbers(tmp);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toMatch(/engine\.signalsPassed|unbound number 326|bound text not found/);
  });

  it("fails on a new unbound number", () => {
    const tmp = tempDocsRoot();
    const path = join(tmp, "README.md");
    writeFileSync(path, `${readFileSync(path, "utf8")}\nScenes: 7.\n`);
    expect(checkNumbers(tmp).join("\n")).toContain("unbound number 7");
  });

  it("ignores code fences, inline code and link targets", () => {
    const text = [
      "```",
      "42 in a fence",
      "```",
      "`7` inline and [x](https://example.test/10)",
      "",
    ].join("\n");
    expect(proseLines(text).join("\n")).not.toMatch(/42|7|9|10/);
  });
});
