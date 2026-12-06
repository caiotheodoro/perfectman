#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
const expected = readdirSync("packages", { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `packages/${d.name}/package.json`).sort();
let bad = false;
for (const file of ["Dockerfile", "docker/app/Dockerfile"]) {
  const text = readFileSync(file, "utf8");
  const missing = expected.filter((p) => !text.includes(`COPY ${p} ${p.replace("/package.json", "/")}`));
  if (missing.length) { console.error(`${file} missing workspace manifest copies: ${missing.join(", ")}`); bad = true; }
}
if (bad) process.exit(1);
console.log(`workspace manifest copies cover ${expected.length} packages in both Dockerfiles`);
