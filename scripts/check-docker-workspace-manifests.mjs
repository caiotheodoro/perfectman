#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";

const all = readdirSync("packages", { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `packages/${d.name}/package.json`).sort();
const runtimeClosure = ["packages/shared/package.json", "packages/engine/package.json", "packages/server/package.json"];
const pin = "corepack prepare pnpm@10.34.9 --activate";
let bad = false;

function stages(text) {
  const lines = text.split("\n");
  const out = [];
  let cur = null;
  for (const line of lines) {
    const m = /^FROM\s+\S+\s+AS\s+(\w+)/i.exec(line);
    if (m) { cur = { name: m[1].toLowerCase(), text: "" }; out.push(cur); }
    if (cur) cur.text += line + "\n";
  }
  return out;
}

function copyLine(p) { return `COPY ${p} ${p.replace("/package.json", "/")}`; }
function copyFromLine(p) { return `packages/${p.split("/")[1]}/package.json`; }

for (const file of ["Dockerfile", "docker/app/Dockerfile"]) {
  const text = readFileSync(file, "utf8");
  const ss = stages(text);
  const build = ss.find((s) => s.name === "build");
  const runtime = ss.find((s) => s.name === "runtime");
  if (!build || !runtime) { console.error(`${file}: expected named build and runtime stages`); bad = true; continue; }
  for (const [stageName, stage] of [["build", build], ["runtime", runtime]]) {
    if (!stage.text.includes(pin) || /npm install -g pnpm@(?:10|latest)/.test(stage.text)) {
      console.error(`${file}: ${stageName} stage does not pin exactly pnpm@10.34.9 through corepack`);
      bad = true;
    }
  }
  const buildMissing = all.filter((p) => !build.text.includes(copyLine(p)));
  if (buildMissing.length) { console.error(`${file}: build stage missing workspace manifest copies: ${buildMissing.join(", ")}`); bad = true; }
  // Runtime needs the production workspace dependency closure of @perfectman/server only.
  // Requiring every workspace here would force dev-only packages into the final image;
  // accepting fewer than the closure would produce an incomplete production install.
  const runtimeMissing = runtimeClosure.filter((p) => !runtime.text.includes(copyFromLine(p)));
  if (runtimeMissing.length) { console.error(`${file}: runtime stage missing production closure manifests: ${runtimeMissing.join(", ")}`); bad = true; }
  const forbidden = ["packages/eval/package.json", "packages/hotel/package.json", "packages/kb/package.json", "packages/web/package.json"].filter((p) => runtime.text.includes(copyFromLine(p)));
  if (forbidden.length) { console.error(`${file}: runtime stage copies non-runtime workspace manifests: ${forbidden.join(", ")}`); bad = true; }
}
if (bad) process.exit(1);
console.log(`workspace manifest copies cover ${all.length} packages in build stages and the server production closure in runtime stages; pnpm is exactly pinned`);
