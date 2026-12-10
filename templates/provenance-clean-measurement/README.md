# Provenance-clean measurement persona template

This directory is a **substrate template**, not an experiment, result, quickstart, deployment pattern, publication package, or behavioral claim. It exists so a future measurement lane can start from explicit fictional measurement shells instead of silently inheriting the canonical persona registry.

`measurement-scenario.json` is a data-only `RoleplayScenario` with an embedded `personaBundle`. The bundle carries both sides the eval runner needs:

- `persona`: the complete engine calibration object;
- `pack`: the prompt/persona pack, including a v1 provenance ledger.

The two shells are deliberately minimal. That sparsity is a limitation for social realism and a feature for mechanism plumbing: the template is meant to prove persona resolution, prompt plumbing, provenance gating, and artifact linkage before any registered experiment design is frozen.

## Boundary

- No live model outcome was produced for this template.
- Passing the static check means only that the template parses, compiles through the eval scenario config path without I/O inside that compile step, resolves exact persona ids, and satisfies the repository's structural `research_local` provenance predicate.
- The provenance ledger is self-declared metadata. It is not independent authorship verification, reviewer attestation, consent evidence, publication clearance, human-deployment clearance, or permission for non-local provider egress.
- The shells do not reuse the canonical pre-round-17 personas as runtime inputs. Engine calibration constants are explicit template data rather than inherited through a hidden registry lookup.
- Do not measure real people with this shape. Do not put real-user text, private person data, or manipulation targets into a descendant scenario.

## Static validation

From a built checkout:

```bash
node scripts/ci/check-measurement-template.mjs
```

The checker reads the template and negative fixtures, applies each negative fixture's declared mutation, and requires the expected failure:

- unknown cast persona id → exact resolution fails closed;
- missing provenance ledger → `research_local` fails closed;
- unresolved human-derived source → `research_local` fails closed.

The negative fixtures are controls. A green check means they fail for the expected reason; it does not mean any measurement was run.
