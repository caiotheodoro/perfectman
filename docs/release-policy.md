# Release policy

Status: forward-looking operations policy, added with ADR-0028 on 2026-12-10. It does not retroactively certify the existing `v0.1.0` tag or any currently deployed service.

## Scope

The workspace packages are private and versioned `0.0.0`. A git tag matching `v*` is a container-release signal only; it is not an npm publication, a stable API promise, external adoption evidence, or proof that a hosted deployment was updated.

## Pre-v1 compatibility

Before a `v1.0.0` tag, compatibility is best-effort and there is no semantic-versioning guarantee. Release notes must still call out breaking operational changes, migration burden, evidence-boundary changes, and any measurement claims that were withdrawn or narrowed.

## Required release evidence

A new release tag must name, in its release note or linked changelog entry:

1. the exact source commit;
2. the pull request review/merge decision that landed the release state;
3. the PR-gate result for that commit, or an explicit deviation;
4. the container-smoke result, or the exact reason the smoke could not run;
5. the pushed image digest printed by the Docker release job;
6. the base-image digests and pnpm version used by the Dockerfile; and
7. changes since the previous tag, including breaking changes and known limitations.

The immutable image digest and exact source commit are reproduction inputs. The mutable `latest` tag is only a convenience alias and must not be cited as evidence.

## Changelog rule

Release notes are append-only once the tag is public. A correction is a new dated erratum or patch release, never a silent rewrite that makes the prior release appear to have evidence it did not have. If a tag is withdrawn, the withdrawal notice remains beside the original entry.

## Historical boundary

The existing historical tag predates this policy. Its workflow run is evidence only of what that run actually did; it is not a current container build, deployment closure, or reproducibility proof.
