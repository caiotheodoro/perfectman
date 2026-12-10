# Persona provenance and use gates

Round-17 decision entry: 2026-12-06. Round-18 corrective entry: consent sufficiency, self-declared metadata, and boundary assumptions.

The canonical TypeScript persona packs were rewritten as synthetic composites. They keep only high-level dramatic functions (provocateur, observer, connector, strategist, enthusiast) and receive a `PersonaProvenance` v1 ledger embedded in each pack. The ledger declares `synthetic_composite`, marks identifiers/incidents/relationship graphs/style as fictionalized, forbids human deployment, and supersedes the pre-round-17 profiles. This is not a claim that git history disappeared; it is the current deployment boundary.

The historical rename chain (`goulart→vasco`, `caio→tomas`, `mariana→lara`, `leo→renan`, `bruno→dario`, `rex→kiko`, `ian→omar`, `jota→silas`) is treated as real-person-derived/quarantined unless a future evidence envelope demonstrates documented consent. Rename-only material is never sufficient provenance. The old briefs that described interviews, peer testimonials, chat evidence, or actual communication patterns are superseded design documents, not approved instructions.

## Consent scope lattice

Schema and gates are implemented in `packages/shared/src/persona/persona-provenance.types.ts`. Version 1 uses an explicit lattice rather than pretending the high-risk uses linearly imply one another:

```text
                  {publication, deployment, provider_egress}
                  /            |            \
   {publication,deployment}  {publication,provider_egress}  {deployment,provider_egress}
                  \            |            /
             publication    deployment    provider_egress
                  \            |            /
                            research_local
                                  |
                                none
```

`publication`, `deployment`, and `provider_egress` are pairwise incomparable: one never implies another. Every high-risk grant also covers the lower `research_local` rung. Because the legacy `consentScope` field is a single shorthand, a source that genuinely has more than one high-risk grant must say so explicitly in `consentUses` on that same source (for example `consentScope: deployment` plus `consentUses: [publication, provider_egress]`). This is deliberately verbose: breadth of consent must be visible in the ledger rather than inferred.

The use requirements are:

| use | consent required on every non-exempt source |
|---|---|
| explicit local mock/eval inspection | no restriction in the gate; remediation/inspection only, never real-model inference |
| `research_local` real local model inference | `research_local` |
| `published` | `publication` |
| `human_deployment` | `deployment` |
| non-local `provider_egress` | `provider_egress` |

Sufficiency is checked **per derived input**. One source with `deployment` consent never covers another source whose own scope is `research_local`, `publication`, missing, unknown, withdrawn, or lacks `provider_egress`. Publication likewise cannot use an input documented only for `research_local`, and deployment-only consent is not publication or provider-egress consent. Sources of kind `none`, and non-human-derived sources explicitly marked `consentScope: none` plus `consentStatus: not_applicable` with no additional uses (for example a program-generated input with no data subject), are the only consent-metadata exemptions. `interview`, `peer_description`, and `chat_history` are human-derived by construction: schema validation rejects `consentStatus: not_applicable` for them, and the use gate fails closed even if an unvalidated object is passed directly. Because every exemption is still self-declared metadata, it is not evidence that the source truly is non-human-derived. Omission is fail-closed: every other source must carry both consent metadata and terminal status (`documented` or, only where applicable, `not_applicable`).

## Self-declared Markdown is not evidence

Markdown/frontmatter provenance is self-declared metadata supplied inside the same untrusted artifact it describes. It is useful as a schema checklist and as input to a fail-closed gate, but it is **not provenance evidence** and not authorization. No technical provenance oracle exists in this repository: there is no envelope existence check, immutable hash binding, signature, reviewer attestation, or separate trusted approval root.

Accordingly, `real_person_derived` material fails closed for `published`, `human_deployment`, and non-local `provider_egress` even if a self-declared ledger says deployment consent is documented. A future implementation must add a separate trusted/reviewer-attested authorization representation before making any real-person-derived publication or deployment claim. Synthetic or licensed fictional personas may pass the structural use gate, but that still means only “self-declared metadata satisfied the schema and scope rule”, never “the underlying authorship claim was independently verified”.

## Generated-room provenance

`roomFiles` compiles user-supplied draft fields plus a fixed role scaffold into persona Markdown. The program cannot verify who wrote those fields, whether they describe a real person, or whether consent exists, so the generated ledger is `originKind: "unknown"` rather than synthetic. `status: "active"` means only that this is the current ledger; it is not authorization. Its author-notes source has unknown consent and no consent scope or uses, while the fixed scaffold is marked as program-generated non-human input. The transformation method is `none` and all transformation booleans are false because the generator did not remove identifiers, fictionalize incidents or relationships, or paraphrase a real style.

The schema has no unknown sensitivity value, so generated-room ledgers mark every sensitivity boolean true as a conservative potential-sensitivity marking. That marking does **not** prove that sensitive content exists. All use permissions are false and the decision reference list is empty unless a real dated decision exists. The ledger timestamps are generated when the room files are compiled. Deterministic mock/compile inspection may proceed with a compiler warning; real local inference, publication, human deployment, and non-local provider egress fail closed through the use gate.


## Explicit measurement persona substrate

The eval scenario runner now separates persona resolution from the canonical registry. A measurement `RoleplayScenario` may embed a data-only `personaBundle` carrying exact engine calibration objects and prompt packs, or a caller may inject a `ScenarioPersonaResolver`. Resolution is exact in both cases: the requested id, the engine persona id, the pack id, and the provenance ledger id must agree. An unknown id is a setup error before seeding or pulse execution; it is not rebound to the first canonical persona.

That fail-closed identity rule is necessary but not sufficient for provenance clearance. Real non-mock local inference still has to satisfy `personaProvenanceUseProblem(..., "research_local")` for every persona, publication/deployment/egress keep their separate stricter modes, and self-declared synthetic metadata is not independent authorship or consent evidence. The legacy behavior bench names `canonicalPersonaResolver()` explicitly so its compatibility substrate is visible at the call site rather than hidden as a fallback.

`templates/provenance-clean-measurement/` is the static template for this substrate. Its ledgered shells are deliberately minimal model-generated fictional input with no declared human-derived sources. `scripts/ci/check-measurement-template.mjs` verifies byte pins recorded under `measurementTemplates` in the repository manifest, compiles the positive template through the no-I/O eval config path, and requires unknown-persona, missing-provenance, and unresolved-human-source negative fixtures to fail for their expected reasons. The template is not a measurement result and must not be cited as consent, reviewer, deployment, publication, or behavioral evidence.

## Registered non-measurement quickstart subset

`examples/simulations/live-quickstart/` registers two synthetic-original personas (`mara`, `pio`) whose ledgers declare only non-human-derived authoring sources with `consentScope: none` and `consentStatus: not_applicable`. Their bodies were written for that subset rather than copied from the quarantined pre-round-17 prompt bodies. The subset manifest pins the exact persona/config/documentation/server-script bytes, requires run-time capture of the checkout commit and worktree state, and names the exact Qwen2.5 GGUF repository, revision, file size, sha256, runtime, and sampling values. It is a replication smoke path only: no live model was run to register it, and it is not a measurement cell, publication clearance, human-deployment clearance, or deployment-safety claim.

A provenance gate refusal is not model behavior. A no-op motive beginning `Persona provenance blocked` is engine-authored fallback output, so measurement-shaped readers exclude it from provider-answer/provider-silence accounting and treat any row containing it as invalid setup evidence rather than model evidence.

## Repository example provenance manifest

Round-78 decision entry: 2026-12-09. `provenance/persona-scenario-manifest.json` is the machine-readable inventory for shipped persona, scenario, and JSON example artifacts covered by the provenance audit. It pins exact file bytes with SHA-256, records a conservative use boundary for each artifact, and is enforced by `pnpm check:provenance` / `scripts/ci/check-provenance-manifest.mjs` inside `test:gate`. A covered artifact added or edited without a matching manifest entry and hash fails that gate.

The manifest does not make self-declared provenance true. It distinguishes the round-78 clean-room drafting examples and the registered live quickstart from legacy material whose consent or authorship remains unresolved. Legacy preset personas remain restricted synthetic composites; preset scenarios without embedded provenance are quarantined for deterministic mock/compile/remediation inspection only. The old drafting-skill examples had no provenance ledgers, so their creative content was replaced wholesale rather than retroactively relabeled: the current drafting-skill `kiss-scene` and `kill-scene` example bodies are newly written synthetic originals, carry embedded persona ledgers, permit only local research use, and do not claim publication, human-deployment, or provider-egress clearance.

Scenario Markdown still has no embedded provenance schema. The manifest is therefore a repository-level boundary, not a substitute for per-persona runtime gates: every referenced persona must independently satisfy the mode being attempted. Its no-real-user/real-person boundary accordingly records aggregate `runtimeEnforced: false` with persona-only partial runtime scope rather than claiming runtime enforcement over scenario premises, hidden objectives, prior events, or beats. `localMock` in the manifest means deterministic mock/compile/remediation inspection only, never real-model inference.

## Raw experiment-call evidence boundary

`provenance/experiment-evidence-boundary.json` is a narrow inventory of raw experiment `*calls*.jsonl` artifacts under `experiments/decision-gate`. It does not duplicate their hashes: `pnpm check:experiment-evidence` discovers the exact artifact set, reads the already-existing `SHA256SUMS` pin for each artifact, hashes only the artifact bytes, and fails on a missing, extra, renamed, duplicated, unsorted, unpinned, or byte-mismatched entry. The checker never parses prompt or completion records.

The boundary permits local audit and frozen reanalysis only. It records no model input, no provider egress, no wholesale redistribution, and no new unregistered measurement use. `reviewerAttestedAuthorization` is explicitly `absent`; this file is a machine-checked tripwire and inventory, not consent evidence, lineage resolution, publication clearance, or runtime enforcement against a script that ignores it.

## Wired boundaries and their assumptions

- publish/deployable uses fail closed on missing provenance;
- published artifacts require synthetic or licensed fictional provenance, explicit publication permission, and sufficient terminal consent for every derived input;
- human deployment requires explicit permission, known synthetic/licensed provenance, and deployment-sufficient terminal consent for every derived input;
- non-local provider egress requires explicit machine-leaving permission and the same per-input closure; only exact loopback hosts count as local, while RFC1918 and `host.docker.internal` are network egress. The actor failover chain re-evaluates authorization at the chain-attempt boundary and again synchronously at the network seam before every fetch, including governor waits/retries, transport retries, breaker-forced attempts, blip retries, and health pings, so a loopback first link cannot launder a hosted failover;
- real non-mock loopback inference is `research_local`, not unrestricted local use. Missing provenance, unknown/withdrawn/unresolved source consent, or insufficient research-local scope fails closed. Only deterministic mock/eval inspection is exempt;
- the cinematic narrator is not treated as non-persona traffic: its prompt carries premise, cast identity material, and opening lines. Hosted narrator model use/failover is therefore disabled until a scene-level multi-persona provenance envelope exists. Loopback narrator use must satisfy `research_local` for every registered cast profile;
- chain health pings are not hidden bypasses: they pass through the same authorization hook as an explicit `health_ping` purpose. That probe carries only the constant string `ping` and no persona or scene bytes, so the wired policy authorizes it as operational traffic rather than persona use;
- local mock/eval use may inspect quarantined material only for remediation.

Loopback classification is a boundary heuristic, not custody proof. `localhost` is trusted as a name without DNS resolution or service-custody verification, and a loopback service can itself proxy prompts off-machine. Operators requiring a stronger guarantee must verify the local model service independently; this gate does not prove that inference never leaves the machine.

Human presence is no longer inferred only from prompt-facing perception. In hotel/space mode the engine emits a top-level `humanOccupancy` runtime fact from the full room occupant list before salience filtering, aggregation, compression, or prompt trimming. That fact is control data, is not rendered by prompt builders, and is copied unchanged into `AgentRuntimeInput`; a quiet distant human therefore still activates the human-deployment gate. Event payloads and body handles remain supplemental compatibility signals for non-space adapters and direct interaction outside the room occupancy model. Absence of the fact outside space mode is not proof that no human is present.

The AI-disclosure instruction added in this slice is isolated in the prompt builders to hotel prompts with drama negotiated on. `drama-off.golden.json` still pins those pre-chain builder bytes, including drama-off and non-hotel renders. That golden is **not** evidence of final provider-visible byte preservation: when chain hardening is enabled (the default), the hotel appends the versioned `house-rules-v2-truthful-ai-disclosure` baseline to hotel prompts after building them, for drama-off as well as drama-on. That is a deliberate ethical correction away from the prior false “real person” framing, not an accidental regression and not a claim that final drama-off bytes are byte-identical. Links configured with `harden: false`, non-hotel providers, and the narrator's non-hardened chain do not receive that appended block. The replay manifest records the house-rules version and a per-link `hardened` boolean so mixed chains do not look uniformly hardened. No behavioral or causal claim is made from either prompt line.

Current wiring is deliberately narrow: the runtime enforcement points are the `action_intent` surface before provider invocation, the actor chain's per-link authorization at attempt/network boundaries, and the narrator chain policy described above. Authorization is re-read immediately before network use, but production persona registries are compiled for a run and are not a live consent-revocation propagation system: a ledger withdrawn before loading/gating fails closed, while mid-run revocation propagation is not claimed. There is no production publication/export path in this repository today, so the `published` rule is a shared predicate and testable contract rather than a wired publisher control. Any future export, card, article, or additional prompt surface must call the appropriate mode before use; this branch does not claim coverage beyond those wired surfaces.

## Identity-guard scope

The output-side identity guard is a deterministic regex/heuristic guard over a small set of explicit first-person deceptive forms and a small set of plain truthful-disclosure shapes. It does not own natural-language meaning, reported speech, implication, multilingual paraphrase in general, or semantic intent. Cases added in tests are regression coverage for obvious explicit strings only; they are not behavioral honesty evidence and not proof that every deceptive or truthful phrasing is classified correctly.
