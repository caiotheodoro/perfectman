/**
 * Schema-explicit external-freeze proof input for the experiment-5 live gate.
 *
 * This artifact is only a custody/proof input. Local validation proves that a
 * distinct artifact exists and names the exact external evidence it is meant
 * to bind; it does not prove that the maintainer review, pushed annotated tag,
 * issue comment, ancestry relation, or timestamp ordering actually happened.
 */
import { basename, dirname } from "node:path";
import { readControlledUtf8 } from "./evidence-kernel.mjs";
import { isCanonicalIsoTimestamp, parseStrictJson } from "../../measurement-runtime/strict-json.mjs";

export const EXTERNAL_FREEZE_PROOF_KIND = "perfectman-exp5-external-freeze-proof-input";
export const EXTERNAL_FREEZE_PROOF_ARTIFACT_CLASS = "custody_input_not_self_asserted_external_truth";
export const EXTERNAL_FREEZE_PROOF_LIMITATION = "schema-and-custody-input-only-external-truth-not-established";
export const EXTERNAL_FREEZE_PROOF_SUPPLIER = "maintainer-controlled-out-of-band-channel";
export const EXTERNAL_FREEZE_PROOF_TAG = "prereg-exp5";
export const EXTERNAL_FREEZE_PROOF_REPOSITORY = "caiotheodoro/perfectman";
export const EXTERNAL_FREEZE_PROOF_OWNER_DECISION_PATH = "experiments/decision-gate/DECISIONS.md";

const TOP_KEYS = Object.freeze(["schemaVersion", "kind", "artifactClass", "proofSubject", "custody"]);
const SUBJECT_KEYS = Object.freeze([
  "repository",
  "protocolTag",
  "freezeCommitSha1",
  "annotatedTagObjectSha1",
  "issueCommentUrl",
  "issueCommentObservedAt",
  "issueCommentContainsFreezeCommitSha1",
  "ownerAuthorizationDecisionPath",
]);
const CUSTODY_KEYS = Object.freeze(["suppliedBy", "localVerificationLimitation"]);

const sameKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
const hex40 = (value) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);

/** Validate schema and custody semantics only; this never validates external truth. */
export function validateExternalFreezeProofInput(proof) {
  const problems = [];
  if (!sameKeys(proof, TOP_KEYS)) problems.push("external freeze proof input does not have the exact closed top-level schema");
  if (proof?.schemaVersion !== 1) problems.push("external freeze proof input schemaVersion is not exactly 1");
  if (proof?.kind !== EXTERNAL_FREEZE_PROOF_KIND) problems.push("external freeze proof input kind mismatch");
  if (proof?.artifactClass !== EXTERNAL_FREEZE_PROOF_ARTIFACT_CLASS) problems.push("external freeze proof input is not marked as custody input rather than external truth");
  const subject = proof?.proofSubject;
  if (!sameKeys(subject, SUBJECT_KEYS)) problems.push("external freeze proof subject does not have the exact closed schema");
  if (subject?.repository !== EXTERNAL_FREEZE_PROOF_REPOSITORY) problems.push("external freeze proof subject repository mismatch");
  if (subject?.protocolTag !== EXTERNAL_FREEZE_PROOF_TAG) problems.push("external freeze proof subject does not bind the prereg-exp5 annotated tag");
  if (!hex40(subject?.freezeCommitSha1)) problems.push("external freeze proof subject freeze commit is not a full lowercase SHA-1 commit id");
  if (!hex40(subject?.annotatedTagObjectSha1)) problems.push("external freeze proof subject annotated tag object is not a full lowercase SHA-1 object id");
  if (typeof subject?.issueCommentUrl !== "string" || !/^https:\/\/github\.com\/caiotheodoro\/perfectman\/issues\/282#issuecomment-\d+$/.test(subject.issueCommentUrl)) {
    problems.push("external freeze proof subject does not bind an issue-282 comment URL");
  }
  if (!isCanonicalIsoTimestamp(subject?.issueCommentObservedAt)) problems.push("external freeze proof issue-comment observation timestamp is not the exact canonical UTC ISO shape");
  if (subject?.issueCommentContainsFreezeCommitSha1 !== true) problems.push("external freeze proof subject does not require the issue comment to contain the freeze commit hash");
  if (subject?.ownerAuthorizationDecisionPath !== EXTERNAL_FREEZE_PROOF_OWNER_DECISION_PATH) problems.push("external freeze proof subject does not bind the owner decision path");
  const custody = proof?.custody;
  if (!sameKeys(custody, CUSTODY_KEYS)) problems.push("external freeze proof custody block does not have the exact closed schema");
  if (custody?.suppliedBy !== EXTERNAL_FREEZE_PROOF_SUPPLIER) problems.push("external freeze proof custody supplier declaration mismatch");
  if (custody?.localVerificationLimitation !== EXTERNAL_FREEZE_PROOF_LIMITATION) problems.push("external freeze proof input lacks the exact not-external-truth limitation");
  return problems;
}

export function readExternalFreezeProofInput(path) {
  const parsed = parseStrictJson(readControlledUtf8(dirname(path), basename(path), { rejectHardLinks: true }), { label: "external freeze proof input" });
  const problems = validateExternalFreezeProofInput(parsed);
  if (problems.length > 0) throw new Error(`external freeze proof input is malformed or schema-invalid: ${problems.length} structural problem(s)`);
  return parsed;
}
