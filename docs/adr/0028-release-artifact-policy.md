# ADR-0028: Release Artifact and Measurement Runtime Pinning Policy

**Status**: Accepted (2026-12-10) — release containers, their build toolchain, and future live-measurement Python environments use explicit immutable pins; mutable aliases are conveniences, never evidence.

## Context

The repository already pins its JavaScript package manager in `package.json`, but the container Dockerfiles drifted to two different pnpm versions and one floating `pnpm@10` install. The Node base images were mutable major tags, so the same Dockerfile text did not denote the same bytes over time. Separately, the completed live experiments truthfully record that the prebuilt `llama-cpp-python` CPU wheel index was not recorded. That missing historical fact cannot be reconstructed honestly, but future measurement runs still need a hash-locked environment.

## Decision

1. Container base images are pinned by an exact Node version and immutable digest. A bare `node:22*` tag is not a release pin.
2. Every container installs pnpm with Corepack at exactly the version in the root `package.json` `packageManager` field. The container-smoke workflow compares those strings and fails on a floating npm-installed pnpm or a mutable Node base reference.
3. Release automation actions are pinned by commit SHA, with the human-readable major tag retained only as a comment. The release job prints the pushed image digest; immutable digests and semver tags are the release evidence. A `latest` tag, when present, is a mutable convenience alias and is never a reproduction input.
4. Future live-measurement Python environments use `experiments/measurement-runtime/requirements-build.lock` followed by `requirements-live.lock` with `--require-hashes`; `llama-cpp-python` is pinned as a source distribution because PyPI publishes no 0.3.38 wheel. The historical `experiments/decision-gate/requirements-live.txt` remains unchanged evidence that the old wheel index is unknown.
5. A container release is not claimed reproducible from a tag alone. Reproduction evidence names the exact source commit, Dockerfile, base-image digest, package-manager version, and pushed image digest.
6. Pre-v1 release and changelog discipline is the forward-looking policy in `docs/release-policy.md`: private packages remain `0.0.0`, tags are container-release signals rather than stable API promises, release notes are append-only, and historical tags are not retroactively certified.

## Rationale

Mutable base tags and floating package-manager installs make two builds from the same commit differ without any repository change. Hash-locked Python requirements prevent future live rows from inheriting the same provenance gap as the completed experiments, while preserving the historical record rather than rewriting it.

## Rejected Alternatives

- **Retroactively invent the old wheel index** — rejected; the index was not recorded, and fabricating it would falsify historical evidence.
- **Use `latest` or major-version image tags as reproducibility pins** — rejected; those tags are mutable aliases.
- **Drop the mutable release alias** — rejected for now as a consumer-facing release-policy change beyond the operations repair; the policy instead prevents that alias from being treated as evidence.

## Consequences

- Container base updates are deliberate diffs that update both the version and digest.
- The container-smoke workflow is part of the release boundary: if it is too flaky or costly to maintain, the correct response is to remove or repair the workflow honestly, not to weaken the pins.
- Future measurement-runtime changes must refresh hashes from the package index and state the target interpreter/platform; no future run may claim continuity with the historical unrecorded wheel index. Because `llama-cpp-python` is source-built, the OS image and C/C++ compiler version remain outside the Python lock and must be recorded in the run evidence envelope rather than silently assumed.

## Cross-links

- [ADR-0027](0027-production-dependency-audit.md) — production dependency audit policy.
- `experiments/decision-gate/requirements-live.txt` — historical incomplete environment record, intentionally unchanged.
- `experiments/measurement-runtime/requirements-build.lock` and `requirements-live.lock` — forward-looking hash-locked measurement environment.
- [docs/release-policy.md](../release-policy.md) — pre-v1 release evidence and changelog rules.
- `.github/workflows/container-smoke.yml` — executable container toolchain and root-image smoke check.
