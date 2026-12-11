#!/usr/bin/env node
/**
 * Experiment-5 replication checker and local freeze-closure writer.
 * Machinery only: no outcome inference, no model execution, no external proof.
 * Local hashes never prove sanctioned execution, owner authorization, a pushed
 * tag, or the issue-comment freeze boundary.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashedSeed } from "../hold/arms-hold.mjs";
import { replicationOrder } from "./arms-replication.mjs";
import { frameDocument } from "./select-cells.mjs";
import { powerDocument, serializePowerDocument } from "./power-replication.mjs";
import { analyzeReplication, designComplete, parseRowsJsonl } from "./analyze-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import { validateLiveEvidence } from "../../measurement-runtime/envelope.mjs";
import {
  normalizeRepoRelativePath,
  readControlledRegularFile,
  readControlledUtf8,
  sha256ControlledRegularFile,
  sortUtf8,
  validateControlledDirectoryPath,
  walkEvidenceTree,
  writeExclusiveControlledFile,
} from "./evidence-kernel.mjs";
import { validateSealedPilotQuarantine } from "./pilot-evidence-validation.mjs";
import { parseStrictJson, parseStrictJsonl } from "../../measurement-runtime/strict-json.mjs";
import { isDirectExecution } from "./direct-entry.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, "results");
const REPO_ROOT = join(HERE, "../../..");
const problems = [];
const notes = [];
const check = (condition, message) => { if (!condition) problems.push(message); };
const jsonText = (value) => JSON.stringify(value, null, 1) + "\n";
const replicationRel = (rel) => `experiments/decision-gate/replication/${rel}`;

function structuralProblem(message) {
  return Object.assign(new Error(message), { structural: true });
}

/** Split an exact line-oriented manifest without silently erasing blank records. */
function manifestTextLines(text) {
  if (!text.endsWith("\n")) return text.length === 0 ? [] : text.split("\n");
  const body = text.slice(0, -1);
  return body.length === 0 ? [""] : body.split("\n");
}

function loadClosureSpec(repoRoot = REPO_ROOT) {
  const parsed = parseStrictJson(readControlledUtf8(repoRoot, "experiments/decision-gate/replication/freeze-closure-spec.json"), { label: "freeze closure specification" });
  if (parsed.schemaVersion !== 1 || parsed.kind !== "perfectman-exp5-freeze-closure-specification") throw structuralProblem("freeze closure specification has the wrong schema/kind");
  if (!Array.isArray(parsed.explicitFiles) || !Array.isArray(parsed.recursiveRoots) || !Array.isArray(parsed.excludedExactNames)) throw structuralProblem("freeze closure specification lacks exact inventories");
  for (const rel of [...parsed.explicitFiles, ...parsed.recursiveRoots]) normalizeRepoRelativePath(rel);
  return parsed;
}

/**
 * Complete deterministic dependency closure over the declared surface. The
 * sole tree walker is walkEvidenceTree; symlinks and non-regular entries are
 * violations, never omissions. Empty directories violate because they cannot
 * contribute hashable bytes.
 */
export function freezeDependencyClosure({ protocolFile = null, validate = true, repoRoot = REPO_ROOT } = {}) {
  const spec = loadClosureSpec(repoRoot);
  const explicit = [...spec.explicitFiles];
  if (protocolFile) explicit.push(replicationRel(protocolFile));
  const files = [];
  const seen = new Set();
  const add = (rel) => {
    const normalized = normalizeRepoRelativePath(rel);
    if (seen.has(normalized)) {
      validationProblems.push(`freeze dependency closure duplicate path: ${normalized}`);
      return;
    }
    seen.add(normalized);
    files.push(normalized);
  };
  const validationProblems = [];
  const explicitSeen = new Set();
  for (const rel of explicit) {
    const normalized = normalizeRepoRelativePath(rel);
    if (explicitSeen.has(normalized)) validationProblems.push(`freeze dependency closure duplicate path: ${normalized}`);
    explicitSeen.add(normalized);
  }
  for (const rel of explicit) {
    try {
      readControlledRegularFile(repoRoot, rel, { rejectHardLinks: true });
      add(rel);
    } catch {
      validationProblems.push(`explicit dependency absent, unreadable, hard-linked, or non-regular: ${rel}`);
    }
  }
  const recursiveSeen = new Set();
  for (const rootRel of spec.recursiveRoots) {
    const normalizedRoot = normalizeRepoRelativePath(rootRel);
    if (recursiveSeen.has(normalizedRoot)) validationProblems.push(`freeze dependency closure duplicate recursive root: ${normalizedRoot}`);
    recursiveSeen.add(normalizedRoot);
    let controlledRoot = null;
    try {
      controlledRoot = validateControlledDirectoryPath(repoRoot, rootRel);
    } catch {
      validationProblems.push(`dependency ${rootRel}: recursive root is outside the controlled root or has a non-directory/symlinked parent component`);
      continue;
    }
    const inventory = walkEvidenceTree(controlledRoot, { excludeNames: spec.excludedExactNames });
    for (const violation of inventory.violations) validationProblems.push(`dependency ${violation.path}: ${violation.type} (${violation.violationClass})`);
    if (inventory.violations.some((v) => v.violationClass === "root-absent" || v.violationClass === "root-not-real-directory")) continue;
    if (inventory.files.length === 0) validationProblems.push(`dependency ${rootRel}: empty directory`);
    for (const file of inventory.files) {
      const rel = `${rootRel}/${file}`;
      try {
        // Opening through the controlled path is part of closure validation:
        // unreadable files, symlinked ancestry, hard-link custody ambiguity,
        // and non-regular substitutions all fail closed rather than being
        // admitted merely because the walker classified a directory entry.
        readControlledRegularFile(repoRoot, rel, { rejectHardLinks: true });
        add(rel);
      } catch {
        validationProblems.push(`dependency ${rel}: unreadable, hard-linked, non-regular, or behind symlinked ancestry`);
      }
    }
    for (const dir of inventory.directories) {
      const prefix = `${dir}/`;
      if (!inventory.files.some((file) => file.startsWith(prefix))) validationProblems.push(`dependency ${dir}: empty directory`);
    }
  }
  const sorted = sortUtf8(files);
  if (validate && validationProblems.length > 0) throw structuralProblem(`freeze dependency closure incomplete or type-invalid: ${validationProblems.length} structural problem(s): ${validationProblems.slice(0, 5).join("; ")}`);
  return { files: sorted, spec, problems: validationProblems };
}

function frozenLines(files) {
  return files.map((rel) => `${sha256ControlledRegularFile(REPO_ROOT, rel)}  ${rel}`);
}

function deterministicInputsValid(repoRoot = REPO_ROOT) {
  const errs = [];
  const read = (rel, label) => {
    try {
      return readControlledUtf8(repoRoot, normalizeRepoRelativePath(rel));
    } catch {
      throw structuralProblem(`${label}: absent or not a controlled regular file`);
    }
  };
  try {
    if (read("experiments/decision-gate/replication/results/frame.json", "frame") !== jsonText(frameDocument())) errs.push("results/frame.json does not byte-match select-cells.mjs output");
    if (read("experiments/decision-gate/replication/results/power.json", "power") !== serializePowerDocument(powerDocument())) errs.push("results/power.json does not byte-match power-replication.mjs output");
  } catch (error) {
    errs.push(error.message);
  }
  return errs;
}

function pilotEvidenceValid(replicationDir = HERE, repoRoot = REPO_ROOT) {
  const validated = validateSealedPilotQuarantine(join(replicationDir, "pilot"), { repoRoot });
  return validated.problems;
}

export function validateDraftWriterPreconditions({ replicationDir = HERE, repoRoot = REPO_ROOT } = {}) {
  const errs = [...deterministicInputsValid(repoRoot), ...pilotEvidenceValid(replicationDir, repoRoot)];
  let draft;
  try {
    draft = readControlledUtf8(replicationDir, "DRAFT-PRE-REGISTRATION.md", { rejectHardLinks: false });
  } catch (error) {
    errs.push(error.message);
    return errs;
  }
  if (!draft.includes("DRAFT — unfrozen — not evidence — not authorization")) errs.push("DRAFT-PRE-REGISTRATION.md lacks its exact unfrozen/non-authorization banner");
  if (draft.includes("ARTIFACT-MISSING")) errs.push("DRAFT-PRE-REGISTRATION.md still contains unresolved artifact-missing placeholders");
  return errs;
}

export function validateFinalWriterPreconditions({ replicationDir = HERE, repoRoot = REPO_ROOT } = {}) {
  const errs = [...deterministicInputsValid(repoRoot), ...pilotEvidenceValid(replicationDir, repoRoot)];
  let finalText;
  try {
    finalText = readControlledUtf8(replicationDir, "PRE-REGISTRATION.md", { rejectHardLinks: false });
  } catch (error) {
    errs.push(error.message);
    return errs;
  }
  if (/unfrozen|DRAFT|not authorization/i.test(finalText)) errs.push("PRE-REGISTRATION.md still carries an unfrozen/draft/non-authorization marker");
  if (finalText.includes("ARTIFACT-MISSING")) errs.push("PRE-REGISTRATION.md still contains unresolved artifact-missing placeholders");
  return errs;
}

function writeFreezeArtifact(kind) {
  const isFinal = kind === "final";
  const protocolFile = isFinal ? "PRE-REGISTRATION.md" : "DRAFT-PRE-REGISTRATION.md";
  const output = isFinal ? "FROZEN.sha256" : "FROZEN.draft.sha256";
  const prevalidation = isFinal ? validateFinalWriterPreconditions() : validateDraftWriterPreconditions();
  if (prevalidation.length > 0) throw structuralErrorList("freeze writer validation failed before hashing", prevalidation);
  const closure = freezeDependencyClosure({ protocolFile, validate: true });
  const lines = frozenLines(closure.files);
  writeExclusiveControlledFile(HERE, output, lines.join("\n") + "\n");
  console.error(`${output} written with ${lines.length} dependency-closure entries; this local file is not execution provenance, a pushed tag, issue-comment proof, or external freeze proof`);
}

function structuralErrorList(prefix, errors) {
  return structuralProblem(`${prefix}: ${errors.length} structural problem(s): ${errors.slice(0, 8).join("; ")}`);
}

function runWriterCli() {
  if (!process.argv.includes("--dry-run-frozen") && !process.argv.includes("--write-frozen-draft") && !process.argv.includes("--write-frozen")) return false;
  try {
    if (process.argv.includes("--write-frozen")) writeFreezeArtifact("final");
    else if (process.argv.includes("--write-frozen-draft")) writeFreezeArtifact("draft");
    else {
      // Dry-run validates the exact complete closure first. It never filters
      // missing inputs into a convenient subset and never creates bytes.
      const closure = freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", validate: true });
      const lines = frozenLines(closure.files);
      process.stdout.write(lines.join("\n") + "\n");
      console.error(`dry-run freeze dependency closure validated ${lines.length} complete files; no artifact was written and this is not freeze proof`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  process.exit(0);
}

export function verifyFreezeManifestText(text, { repoRoot = REPO_ROOT, decisionsText = "" } = {}) {
  const out = { problems: [], notes: [] };
  if (!text.endsWith("\n") || text.endsWith("\n\n")) out.problems.push("freeze manifest final newline format mismatch");
  const lines = manifestTextLines(text);
  const paths = [];
  for (const [index, line] of lines.entries()) {
    const match = /^([0-9a-f]{64})  ([A-Za-z0-9_.\-/]+)$/.exec(line);
    if (!match) {
      out.problems.push(`malformed freeze manifest line ${index + 1}`);
      continue;
    }
    const [, pinned, rel] = match;
    paths.push(rel);
    let actual = null;
    try {
      actual = sha256ControlledRegularFile(repoRoot, rel);
    } catch {
      out.problems.push(`frozen input missing or non-regular: ${rel}`);
      continue;
    }
    if (actual !== pinned && !decisionsText.includes(rel)) out.problems.push(`frozen input byte mismatch without a dated decision naming it: ${rel}`);
    if (actual !== pinned && decisionsText.includes(rel)) out.notes.push(`frozen input deviation named in decisions: ${rel}`);
  }
  if (JSON.stringify(paths) !== JSON.stringify(sortUtf8(paths))) out.problems.push("freeze manifest paths are not deterministic UTF-8-byte order");
  if (new Set(paths).size !== paths.length) out.problems.push("freeze manifest contains duplicate paths");
  return out;
}

/**
 * Exact pre-execution local freeze verification. Unlike the report checker,
 * this admits no dated-deviation note: the manifest must have exact line
 * format, exact deterministic closure membership, and exact current hashes.
 * Passing still means only local byte closure, never external freeze proof.
 */
export function verifyExactLocalFreezeClosure({ replicationDir = HERE, repoRoot = REPO_ROOT, protocolFile = "PRE-REGISTRATION.md", manifestFile = "FROZEN.sha256" } = {}) {
  const problems = [];
  let text;
  try {
    text = readControlledUtf8(replicationDir, manifestFile, { rejectHardLinks: true });
  } catch {
    return { ok: false, problems: [`${manifestFile} is absent, unreadable, hard-linked, or not a controlled regular file`], files: [] };
  }
  const basic = verifyFreezeManifestText(text, { repoRoot, decisionsText: "" });
  problems.push(...basic.problems.map((problem) => `${manifestFile}: ${problem}`));
  const entries = [];
  for (const line of manifestTextLines(text)) {
    const match = /^([0-9a-f]{64})  ([A-Za-z0-9_.\-/]+)$/.exec(line);
    if (match) entries.push({ sha256: match[1], path: match[2] });
  }
  let closure = null;
  try {
    closure = freezeDependencyClosure({ protocolFile, validate: true, repoRoot });
  } catch (error) {
    problems.push(`local freeze dependency closure cannot be reconstructed completely: ${error instanceof Error ? error.message : "validation failure"}`);
  }
  if (closure) {
    const manifestPaths = entries.map((entry) => entry.path);
    if (JSON.stringify(manifestPaths) !== JSON.stringify(closure.files)) {
      problems.push(`${manifestFile}: membership differs from the exact reconstructed dependency closure`);
    }
    const closureSet = new Set(closure.files);
    for (const entry of entries) {
      if (!closureSet.has(entry.path)) continue;
      try {
        const actual = sha256ControlledRegularFile(repoRoot, entry.path, { rejectHardLinks: true });
        if (actual !== entry.sha256) problems.push(`${manifestFile}: hash verification failed for ${entry.path}`);
      } catch {
        problems.push(`${manifestFile}: hash input unavailable or custody-invalid for ${entry.path}`);
      }
    }
  }
  return { ok: problems.length === 0, problems, files: entries.map((entry) => entry.path) };
}

function verifyFrozen() {
  let text;
  try {
    text = readControlledUtf8(HERE, "FROZEN.sha256", { rejectHardLinks: false });
  } catch {
    notes.push("FROZEN.sha256 absent (expected prefreeze; not required)");
    return;
  }
  let decisions = "";
  try {
    decisions = readControlledUtf8(join(HERE, ".."), "DECISIONS.md", { rejectHardLinks: false });
  } catch {
    problems.push("experiments/decision-gate/DECISIONS.md is unavailable for deviation checks");
  }
  check(text.endsWith("\n") && !text.endsWith("\n\n"), "FROZEN.sha256 final newline format mismatch");
  const lines = manifestTextLines(text);
  const paths = [];
  for (const [index, line] of lines.entries()) {
    const match = /^([0-9a-f]{64})  ([A-Za-z0-9_.\-/]+)$/.exec(line);
    if (!match) {
      problems.push(`malformed FROZEN.sha256 line ${index + 1}`);
      continue;
    }
    const [, pinned, rel] = match;
    paths.push(rel);
    let actual = null;
    try {
      actual = sha256ControlledRegularFile(REPO_ROOT, rel);
    } catch {
      problems.push(`frozen input missing or non-regular: ${rel}`);
      continue;
    }
    if (actual !== pinned && !decisions.includes(rel)) problems.push(`frozen input byte mismatch without a dated decision naming it: ${rel}`);
    if (actual !== pinned && decisions.includes(rel)) notes.push(`frozen input deviation named in decisions: ${rel}`);
  }
  check(JSON.stringify(paths) === JSON.stringify(sortUtf8(paths)), "FROZEN.sha256 paths are not deterministic UTF-8-byte order");
  check(new Set(paths).size === paths.length, "FROZEN.sha256 contains duplicate paths");
}

function resultInventory() {
  const inventory = walkEvidenceTree(RESULTS);
  for (const violation of inventory.violations) problems.push(`results/${violation.path}: ${violation.type} (${violation.violationClass})`);
  for (const dir of inventory.directories) problems.push(`results/${dir}: unexpected directory in exact results boundary`);
  const deterministic = new Set(["frame.json", "power.json"]);
  const evidenceShaped = (file) => file === "SHA256SUMS" || /^(rows|calls|sessions)-.+\.jsonl$/.test(file) || /^analysis-.+\.json$/.test(file) || /^live-envelope-.+\.json$/.test(file) || /^(server|run)-.+\.log$/.test(file) || /^runtime/.test(file);
  for (const file of inventory.files) {
    if (!deterministic.has(file) && !evidenceShaped(file)) problems.push(`results/${file}: unexpected regular file in exact results boundary`);
  }
  return inventory.files;
}

function verifySha256Sums(rowFiles) {
  if (rowFiles.length === 0) {
    notes.push("no rows exist; results/SHA256SUMS is not required prefreeze");
    return;
  }
  let text;
  try {
    text = readControlledUtf8(RESULTS, "SHA256SUMS", { rejectHardLinks: true });
  } catch {
    problems.push("rows exist but results/SHA256SUMS is absent or non-regular");
    return;
  }
  const entries = new Map();
  const lines = manifestTextLines(text);
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  ([A-Za-z0-9_.\-/]+)$/.exec(line);
    if (!match) {
      problems.push("malformed SHA256SUMS line");
      continue;
    }
    entries.set(match[2], match[1]);
  }
  for (const file of rowFiles) {
    let actual = null;
    try {
      actual = sha256ControlledRegularFile(RESULTS, file, { rejectHardLinks: true });
    } catch {
      problems.push(`evidence artifact missing or non-regular for ${file}`);
      continue;
    }
    check(entries.get(file) === actual, `SHA256SUMS pin mismatch or missing for ${file}`);
  }
}

function readJsonlStrict(path, label) {
  try {
    const parseProblems = [];
    const records = parseStrictJsonl(readControlledUtf8(RESULTS, path, { rejectHardLinks: true }), label, parseProblems);
    if (parseProblems.length > 0) {
      problems.push(`${label}: malformed or duplicate-key JSONL`);
      return [];
    }
    return records;
  } catch {
    problems.push(`${label}: malformed or unreadable JSONL`);
    return [];
  }
}

/** Post-completion live-evidence validator. It emits schema/binding problem strings only, never prompts, completions, speech, or outcome values. */
function verifyLiveEvidenceIfRowsExist(rowFiles) {
  for (const file of rowFiles) {
    const model = file.replace(/^rows-/, "").replace(/\.jsonl$/, "");
    const envelopeName = `live-envelope-${model}.json`;
    const callsName = `calls-${model}.jsonl`;
    const sessionsName = `sessions-${model}.jsonl`;
    let envelope = null;
    try {
      envelope = parseStrictJson(readControlledUtf8(RESULTS, envelopeName, { rejectHardLinks: true }), { label: envelopeName });
    } catch {
      problems.push(`rows-${model}.jsonl exists without a controlled exact measurement envelope artifact`);
      continue;
    }
    const rows = readJsonlStrict(file, `rows-${model}.jsonl`);
    const calls = readJsonlStrict(callsName, `calls-${model}.jsonl`);
    const sessions = readJsonlStrict(sessionsName, `sessions-${model}.jsonl`);
    for (const problem of validateLiveEvidence({ envelope, rows, calls, sessions })) problems.push(`${model} live evidence: ${problem}`);
    check(rows.every((row) => row?.measurement?.kind === "perfectman-live-row-binding-v1"), `rows-${model}.jsonl is not exactly v2-measurement-bound`);
    check(rows.every((row) => row?.experimentId !== "exp5-replication-prefreeze-operational-pilot-v1" && row?.scene !== REGISTERED_FRAME.pilotCellExcluded), `rows-${model}.jsonl contains pilot identity or the excluded pilot cell`);
  }
}

function verifyAnalysesIfRowsExist(rowFiles) {
  for (const file of rowFiles) {
    const model = file.replace(/^rows-/, "").replace(/\.jsonl$/, "");
    const analysisName = `analysis-${model}.json`;
    let analysisText = null;
    try {
      analysisText = readControlledUtf8(RESULTS, analysisName, { rejectHardLinks: true });
    } catch {
      continue;
    }
    let rowText = "";
    try {
      rowText = readControlledUtf8(RESULTS, file, { rejectHardLinks: true });
    } catch {
      problems.push(`analysis-${model}.json exists without controlled rows`);
      continue;
    }
    const parsed = parseRowsJsonl(rowText);
    const regenerated = parsed.errors.length > 0
      ? { status: "registered-live-result-unavailable", reason: "strict JSONL parsing failed", parseErrors: parsed.errors.slice(0, 30) }
      : analyzeReplication(parsed.rows);
    check(analysisText === jsonText(regenerated), `analysis-${model}.json does not byte-match regeneration from rows`);
  }
}

function syntheticRow(cell, arm, rep, model = "synthetic-live-model") {
  const scene = cell.id;
  const activeArms = REGISTERED_PLAN.arms.filter((x) => REGISTERED_PLAN.replicates[x]?.includes(rep));
  const order = replicationOrder(activeArms, scene, rep);
  const zero = arm === "never-act";
  const holderCalls = zero ? 0 : (arm === "engine" || arm === "yoked-random" ? 1 : 3);
  const speakerCalls = zero ? 0 : (arm === "engine" || arm === "yoked-random" ? 1 : 3);
  const calls = holderCalls + speakerCalls;
  return {
    arm,
    id: scene,
    scene,
    rep,
    seed: hashedSeed(scene, rep),
    mode: "live",
    model,
    pulses: 3,
    armPosition: order.indexOf(arm),
    armOrder: order,
    startedAt: "2027-01-01T00:00:00.000Z",
    finishedAt: "2027-01-01T00:00:01.000Z",
    agentPulses: 6,
    calls,
    callsByAgent: { [cell.holder]: holderCalls, [cell.speaker]: speakerCalls },
    speech: zero ? 0 : 1,
    speechByAgent: { [cell.holder]: 0, [cell.speaker]: zero ? 0 : 1 },
    providerAnswers: calls,
    providerSilence: 0,
    fallbacks: 0,
    eventTypes: zero ? {} : { message_sent: 1 },
    signalsPassed: zero ? 0 : 2,
    signalsTotal: 2,
    failed: zero ? ["speaker", "holder"] : [],
    holder: cell.holder,
    speaker: cell.speaker,
    holderSpeech: 0,
    speakerSpeech: zero ? 0 : 1,
    holderCalls,
    speakerCalls,
    holdPass: zero ? 0 : 1,
    harnessCpuSeconds: 0.1,
  };
}

function syntheticCompleteRows() {
  const rows = [];
  for (const cell of REGISTERED_FRAME.cells) {
    for (const arm of REGISTERED_PLAN.arms) {
      for (const rep of REGISTERED_PLAN.replicates[arm]) rows.push(syntheticRow(cell, arm, rep));
    }
  }
  return rows;
}

function negativeControls() {
  const complete = syntheticCompleteRows();
  check(designComplete(complete).conformant, "synthetic complete design control is not conformant");
  const missingAnalysis = analyzeReplication(complete.slice(1));
  check(missingAnalysis.status === "registered-live-result-unavailable", "missing-row synthetic control did not return registered-live-result-unavailable");
  check(!("families" in missingAnalysis), "missing-row synthetic control exposed outcome families");
  const duplicateAnalysis = analyzeReplication([...complete, complete[0]]);
  check(duplicateAnalysis.status === "registered-live-result-unavailable", "duplicated-row synthetic control did not return registered-live-result-unavailable");
  check(!("families" in duplicateAnalysis), "duplicated-row synthetic control exposed outcome families");
  const yokedMismatch = complete.map((row) => {
    if (row.arm !== "yoked-random" || row.rep !== 0 || row.scene !== REGISTERED_FRAME.cells[0].id) return row;
    const speakerCalls = row.speakerCalls + 1;
    return { ...row, speakerCalls, calls: row.calls + 1, callsByAgent: { ...row.callsByAgent, [row.speaker]: speakerCalls }, providerAnswers: row.providerAnswers + 1 };
  });
  const yokedAnalysis = analyzeReplication(yokedMismatch);
  check(yokedAnalysis.status === "complete", "synthetic complete control did not analyze as complete");
  check(yokedAnalysis.yokedExact === false, "yoked-count mismatch synthetic control did not set yokedExact false");
}

function runnerStaticControls() {
  const source = readControlledUtf8(HERE, "run-replication.mjs", { rejectHardLinks: false });
  for (const field of ["holderSpeech", "speakerSpeech", "holdPass", "fallbacks", "providerSilence"]) {
    check(!new RegExp(`console\\.(?:error|log)\\([^\\n]*row\\.${field}`).test(source), `run-replication.mjs prints outcome field ${field}`);
  }
  check(!source.includes("analyzeReplication(") && !source.includes("analyze-replication.mjs"), "run-replication.mjs must not invoke or import the analyzer");
  check(source.includes("rows written"), "run-replication.mjs lost its count-only progress line");
  check(source.includes("openMeasurementRow") && source.includes("measurementRequestFields") && source.includes("closeMeasurementRow") && source.includes("measurementRowId") && source.includes("measurement: finalBinding"), "confirmatory runner is not wired to exact v2 row open/request/close measurement binding");
  check(source.includes("reconcileMeasurementJournal"), "confirmatory runner lost fail-closed row/journal reconciliation");
  check(source.includes("structural row cap") && source.includes("structural provider-call cap"), "confirmatory runner lost structural row/call caps");
  check(source.includes("row-start compute threshold") && source.includes("not a hard host cap"), "confirmatory runner lost exact scientific/hard CPU-cap semantics");
  check(source.includes("verifyExactLocalFreezeClosure") && source.includes("readExternalFreezeProofInput") && source.includes("--external-freeze-proof") && source.includes("validateLivePreExecutionBoundary({ replicationDir: HERE"), "confirmatory runner lacks exact local closure plus distinct external-proof pre-execution gates");
  check(source.indexOf("validateLivePreExecutionBoundary({ replicationDir: HERE") >= 0 && source.indexOf("validateLivePreExecutionBoundary({ replicationDir: HERE") < source.indexOf("mkdirSync(dirname(args.out)"), "confirmatory runner does not enforce the freeze/proof boundary before output-directory creation");
  check(source.indexOf("validateLivePreExecutionBoundary({ replicationDir: HERE") >= 0 && source.indexOf("validateLivePreExecutionBoundary({ replicationDir: HERE") < source.indexOf('await load("packages/shared/dist/index.js")'), "confirmatory runner does not enforce the freeze/proof boundary before dynamic runtime loading");

  const pilot = readControlledUtf8(HERE, "run-replication-pilot.mjs", { rejectHardLinks: false });
  const operational = readControlledUtf8(HERE, "pilot-operational.mjs", { rejectHardLinks: false });
  const summarizer = `${readControlledUtf8(HERE, "summarize-pilot-operational.mjs", { rejectHardLinks: false })}\n${readControlledUtf8(HERE, "pilot-operational-summary-core.mjs", { rejectHardLinks: false })}`;
  const kernel = readControlledUtf8(HERE, "evidence-kernel.mjs", { rejectHardLinks: false });
  const prefreeze = readControlledUtf8(HERE, "check-prefreeze.mjs", { rejectHardLinks: false });
  check(pilot.includes("PILOT_EXPERIMENT_ID") && operational.includes("exp5-replication-prefreeze-operational-pilot-v1"), "pilot runner lacks a distinct pilot experiment identity");
  check(pilot.includes("measurementRowId") && pilot.includes("openMeasurementRow") && pilot.includes("measurementRequestFields") && pilot.includes("closeMeasurementRow"), "pilot runner is not wired to exact v2 row open/request/close measurement binding");
  check(pilot.includes("models: [args.modelKey]"), "pilot runner does not invoke withServers for exactly one model at a time");
  check(pilot.includes("replicationOrder(arms, pilot.id, PILOT_REPLICATE)"), "pilot runner does not construct exactly the pilot cell at replicate 0");
  check(pilot.includes("provenanceBlockedHits(artifact)") && pilot.includes("persona-provenance-blocked"), "pilot runner lacks the fail-closed provenance scan before row commit");
  check(pilot.includes("state: \"opened\"") && pilot.includes("state: \"scenario-complete\"") && pilot.includes("state: \"close-accepted\"") && pilot.includes("state: \"row-committed\""), "pilot runner lacks exact row journal states");
  check(operational.includes("PILOT_STRUCTURAL_ROW_CAP_PER_MODEL = 7") && operational.includes("PILOT_STRUCTURAL_CALL_CAP_PER_MODEL = 42"), "pilot structural row/call caps are absent or changed");
  check(!pilot.includes("analyzeReplication(") && !pilot.includes("analyze-replication.mjs") && !pilot.includes("report-replication.mjs"), "pilot runner must not invoke analysis or outcome reporting");
  for (const field of ["holderSpeech", "speakerSpeech", "holdPass", "visibleContent", "privateMotiveSummary", "completion"]) {
    check(!new RegExp(`console\\.(?:error|log)\\([^\\n]*${field}`).test(pilot), `pilot runner prints prohibited outcome/content field ${field}`);
  }
  check(summarizer.includes("prohibitedOutputsAbsent") && summarizer.includes("contentlessSpeechOperational") && summarizer.includes("costExtrapolationInputs"), "pilot operational summarizer lacks its required contentless/cost/boundary schema");
  check(operational.includes("PILOT_PROHIBITED_OUTPUT_NAMES") && summarizer.includes("prohibitedOutputsAbsent: [...PILOT_PROHIBITED_OUTPUT_NAMES]") && !/prohibitedOutputsAbsent:\s*\{/.test(summarizer), "pilot operational summary absence declarations are not the exact non-colliding value-list representation");
  check(pilot.includes("contentlessSpeechCountsFromCommittedEvents(artifact.events)") && operational.includes("contentlessSpeechCountsFromCommittedEvents") && !operational.includes("contentlessSpeechCountsFromCompletions"), "contentless-speech operational metric is not wired to engine-committed events");
  check(kernel.includes("walkEvidenceTree") && kernel.includes("O_NOFOLLOW") && kernel.includes("rejectHardLinks") && kernel.includes("validateControlledDirectoryPath"), "typed evidence kernel lacks its no-follow/descriptor/custody/parent-directory boundary");
  const strictJson = readControlledUtf8(join(HERE, "../../measurement-runtime"), "strict-json.mjs", { rejectHardLinks: false });
  check(strictJson.includes("duplicate object key") && strictJson.includes("isCanonicalIsoTimestamp") && strictJson.includes("YYYY-MM-DDTHH:MM:SS.sssZ"), "strict evidence JSON utility lacks recursive duplicate-key and canonical ISO boundaries");
  check(!/readdirSync\(.*withFileTypes:\s*true/.test(prefreeze), "check-prefreeze.mjs contains a hidden second direct walker");
}

function runChecks() {
  verifyFrozen();
  const files = resultInventory();
  const rowFiles = files.filter((f) => /^rows-.+\.jsonl$/.test(f));
  const evidenceArtifacts = files.filter((f) => /^(rows|calls|sessions)-.+\.jsonl$/.test(f) || /^analysis-.+\.json$/.test(f) || /^live-envelope-.+\.json$/.test(f) || /^(server|run)-.+\.log$/.test(f) || /^runtime/.test(f));
  verifySha256Sums(evidenceArtifacts);
  verifyLiveEvidenceIfRowsExist(rowFiles);
  verifyAnalysesIfRowsExist(rowFiles);
  negativeControls();
  runnerStaticControls();

  if (problems.length > 0) {
    console.error(`[replication-check] FAIL — ${problems.length} structural problem(s):`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  for (const note of notes) console.error(`[replication-check] note: ${note}`);
  console.log("[replication-check] PASS — typed prefreeze plumbing, closure machinery, report boundary, and synthetic negative controls are intact. Machinery only; no local hash is external freeze proof.");
}

if (isDirectExecution(import.meta.url) && !runWriterCli()) runChecks();
