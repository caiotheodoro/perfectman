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
| local mock/eval inspection | no restriction in the gate; remediation/inspection only |
| `published` | `publication` |
| `human_deployment` | `deployment` |
| non-local `provider_egress` | `provider_egress` |

Sufficiency is checked **per derived input**. One source with `deployment` consent never covers another source whose own scope is `research_local`, `publication`, missing, unknown, withdrawn, or lacks `provider_egress`. Publication likewise cannot use an input documented only for `research_local`, and deployment-only consent is not publication or provider-egress consent. Sources of kind `none`, and sources explicitly marked `consentScope: none` plus `consentStatus: not_applicable` with no additional uses (for example a program-generated input with no data subject), are the only consent-metadata exemptions. Because that exemption is still self-declared metadata, it is not evidence that the source truly is non-human-derived. Omission is fail-closed: every other source must carry both consent metadata and terminal status (`documented` or `not_applicable`).

## Self-declared Markdown is not evidence

Markdown/frontmatter provenance is self-declared metadata supplied inside the same untrusted artifact it describes. It is useful as a schema checklist and as input to a fail-closed gate, but it is **not provenance evidence** and not authorization. No technical provenance oracle exists in this repository: there is no envelope existence check, immutable hash binding, signature, reviewer attestation, or separate trusted approval root.

Accordingly, `real_person_derived` material fails closed for `published`, `human_deployment`, and non-local `provider_egress` even if a self-declared ledger says deployment consent is documented. A future implementation must add a separate trusted/reviewer-attested authorization representation before making any real-person-derived publication or deployment claim. Synthetic or licensed fictional personas may pass the structural use gate, but that still means only “self-declared metadata satisfied the schema and scope rule”, never “the underlying authorship claim was independently verified”.

## Wired boundaries and their assumptions

- publish/deployable uses fail closed on missing provenance;
- published artifacts require synthetic or licensed fictional provenance, explicit publication permission, and sufficient terminal consent for every derived input;
- human deployment requires explicit permission, known synthetic/licensed provenance, and deployment-sufficient terminal consent for every derived input;
- non-local provider egress requires explicit machine-leaving permission and the same per-input closure; only exact loopback hosts count as local, while RFC1918 and `host.docker.internal` are network egress;
- local mock/eval use may inspect quarantined material only for remediation.

Loopback classification is a boundary heuristic, not custody proof. `localhost` is trusted as a name without DNS resolution or service-custody verification, and a loopback service can itself proxy prompts off-machine. Operators requiring a stronger guarantee must verify the local model service independently; this gate does not prove that inference never leaves the machine.

Human presence is also an integration assumption. The runtime gate infers it from actor ids beginning `h:`, event payloads explicitly marked `untrusted: true`, or body handles whose person refs begin `h:`. Production ingestion currently uses those conventions, but the gate itself does not enforce them as a type-level invariant. Any future adapter that normalizes human actors to another id shape must preserve one of those signals or the human-deployment gate will not know a human is present.

The AI-disclosure instruction added in this slice is isolated to hotel prompts with drama negotiated on. Non-hotel prompts and hotel drama-off prompts remain the byte-pinned experimental baselines guarded by `drama-off.golden.json`; no behavioral or causal claim is made from that prompt line.

Current wiring is deliberately narrow: the runtime enforcement point is the `action_intent` surface before provider invocation. There is no production publication/export path in this repository today, so the `published` rule is a shared predicate and testable contract rather than a wired publisher control. Any future export, card, article, or additional prompt surface must call the appropriate mode before use; this branch does not claim coverage beyond the wired surface.
