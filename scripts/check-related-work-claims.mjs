#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";
const files = ["README.md", "docs/related-work.md"].filter(existsSync);
const banned = [/first ever/i, /unprecedented/i, /proven human[- ]like/i, /validated personas/i, /state-of-the-art/i];
let bad = false;
for (const f of files) for (const [i, line] of readFileSync(f, "utf8").split("\n").entries()) {
  for (const re of banned) if (re.test(line)) { console.error(`${f}:${i + 1}: unqualified claim phrase ${re}`); bad = true; }
}
if (!existsSync("docs/research/related-work/claim-matrix.json")) { console.error("missing claim matrix"); bad = true; }
if (bad) process.exit(1);
console.log("related-work claim lint passed");
