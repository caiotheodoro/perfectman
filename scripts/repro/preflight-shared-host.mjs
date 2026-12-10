#!/usr/bin/env node
/**
 * Shared-host preflight for local CPU measurement setup. This script only
 * reports; it never kills, prunes, deletes, or mutates another process.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, freemem, platform, arch, totalmem } from "node:os";
import { statfsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertScratchStaging, assertTcpPortFree } from "./live.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function command(args, options = {}) {
  const result = spawnSync(args[0], args.slice(1), { encoding: "utf8", ...options });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error?.message };
}

export async function preflightSharedHost({ python, ports = [18821, 18881], scratch, root = ROOT }) {
  const problems = [];
  if (platform() !== "linux") problems.push(`platform is ${platform()}, expected linux`);
  if (arch() !== "x64") problems.push(`architecture is ${arch()}, expected x64/x86_64`);
  if ((cpus() ?? []).length < 4) problems.push("fewer than 4 logical CPUs are visible");
  if (freemem() < 6 * 1024 ** 3) problems.push("less than 6 GiB memory is available");
  if (totalmem() < 12 * 1024 ** 3) problems.push("less than 12 GiB total memory is visible");
  try {
    if (statfsSync(root).avail * statfsSync(root).bsize < 8 * 1024 ** 3) problems.push("less than 8 GiB filesystem space is available");
  } catch {
    problems.push("filesystem free-space probe failed");
  }

  const py = command([python, "--version"]);
  if (py.status !== 0 || !/^Python 3\.11\./.test(py.stdout.trim())) problems.push(`python is not an executable Python 3.11: ${py.stdout.trim() || py.stderr.trim() || py.error || "unavailable"}`);
  const compiler = command(["cc", "--version"]);
  if (compiler.status !== 0) problems.push("C compiler cc is unavailable");
  const cmake = command(["cmake", "--version"]);
  if (cmake.status !== 0) problems.push("cmake is unavailable");
  try {
    assertScratchStaging(scratch, root);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }

  const portResults = [];
  for (const port of ports) {
    try {
      await assertTcpPortFree(port);
      portResults.push({ port, free: true });
    } catch {
      portResults.push({ port, free: false });
      problems.push(`required loopback port ${port} is occupied`);
    }
  }

  const ps = command(["ps", "-eo", "pid=,args="]);
  const suspicious = [];
  if (ps.status === 0) {
    for (const line of ps.stdout.split("\n")) {
      const match = /^\s*(\d+)\s+(\S+)/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const executable = match[2];
      // Only classify actual node/python process images. A parent shell whose
      // argv merely contains the invocation string is not itself a competing
      // experiment process, and this report never acts on either kind.
      if (!/(^|\/)(node|python[0-9.]*)$/.test(executable)) continue;
      if (/serve_llama_v2\.py|run-replication(?:-pilot)?\.mjs/.test(line) && !line.includes("preflight-shared-host")) {
        if (pid !== process.pid) suspicious.push({ pid, commandClass: line.includes("serve_llama_v2.py") ? "measurement-server" : "replication-runner" });
      }
    }
  } else {
    problems.push("process table probe failed; shared-host exclusivity cannot be established");
  }
  if (suspicious.length > 0) problems.push(`possible concurrent experiment process(es) present: ${suspicious.map((x) => `${x.commandClass} pid ${x.pid}`).join(", ")}; stop rather than killing anything`);

  return {
    schemaVersion: 1,
    kind: "perfectman-shared-host-preflight-v1",
    generatedAt: new Date().toISOString(),
    host: { platform: platform(), arch: arch(), logicalCpus: (cpus() ?? []).length, totalMemoryBytes: totalmem(), freeMemoryBytes: freemem() },
    python: py.stdout.trim(),
    compilerPresent: compiler.status === 0,
    cmakePresent: cmake.status === 0,
    ports: portResults,
    scratch,
    noKillPolicy: "report-only; unknown or competing processes are never killed, pruned, or deleted",
    concurrentExperimentProcesses: suspicious,
    ok: problems.length === 0,
    problems,
  };
}

async function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) throw new Error(`unexpected positional argument ${argv[i]}`);
    args[argv[i]] = argv[++i];
  }
  const python = args["--python"];
  const scratch = args["--scratch"] ? resolve(args["--scratch"]) : null;
  if (!python || !scratch) throw new Error("usage: preflight-shared-host.mjs --python <python> --scratch <out-dir> [--ports 18821,18881] [--out report.json]");
  const ports = (args["--ports"] ?? "18821,18881").split(",").map((x) => Number(x)).filter((x) => Number.isInteger(x));
  const report = await preflightSharedHost({ python, ports, scratch });
  if (args["--out"]) {
    const target = resolve(args["--out"]);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(report, null, 1) + "\n");
  }
  console.log(`shared-host preflight ${report.ok ? "PASS" : "FAIL"}: ${report.problems.length} problem(s)`);
  for (const problem of report.problems) console.error(`  ${problem}`);
  if (!report.ok) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  });
}
