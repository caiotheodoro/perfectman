# Object authority Stage 0 machinery

This is experiment-agnostic machinery for immutable git object byte consistency. It is not a measurement implementation, not a pilot, not a final freeze, and not issue closure evidence.

## Surface

Implementation: `scripts/object-authority/object-authority.mjs`.
Regression fixtures: `scripts/object-authority/object-authority.test.mjs` generate synthetic git repositories at test time.

The module exports and the CLI exposes four operations:

```sh
node scripts/object-authority/object-authority.mjs derive --repo REPO --commit COMMIT [--closure PATH]...
node scripts/object-authority/object-authority.mjs materialize --repo REPO --commit COMMIT --root ROOT [--closure PATH]...
node scripts/object-authority/object-authority.mjs verify-convenience --repo REPO --commit COMMIT [--manifest-path PATH] [--closure PATH]...
node scripts/object-authority/object-authority.mjs compare-publication --repo REPO --freeze COMMIT --publication COMMIT --path PATH...
```

`COMMIT`, `--freeze`, and `--publication` must be nonzero lowercase full object ids. Branch names, `HEAD`, tag refs, short ids, uppercase ids, and malformed ids are rejected before object access. Replacement refs cause rejection. Annotated tags, trees, and blobs are rejected where a commit is required.

## Authority and materialization boundary

The object-derived manifest is the only authority in this machinery. The implementation parses commit and tree object bytes obtained through read-only git object plumbing, with replacement refs disabled and repository/global/system configuration scrubbed. It does not use checkout, the index, hooks, clean/smudge filters, attributes, branch resolution, or `git archive`. A mutable worktree path is never hashed or read as freeze authority.

Closure paths are canonical NFC UTF-8 POSIX relative paths. Dot/dot-dot segments, empty segments, absolute paths, backslashes, control characters, `.git` segments, duplicate canonical paths, and file/directory namespace collisions fail closed. Every explicit closure file or directory prefix must match at least one immutable closure entry or an existing directory prefix in the immutable tree scan; otherwise derivation and materialization fail with `missing-closure-entry`. A typo or omitted path therefore cannot produce a green empty or partial closure. This absence check is distinct from a legitimate existing zero-byte file, which remains valid immutable authority. Within the closure, symlinks, submodules/gitlinks, nonregular entries, malformed modes, missing objects, and wrong object types fail closed.

Materialization creates the target root exclusively with private mode `0700`; an existing root is rejected. It writes only regular blobs with modes `100644` or `100755`, using exclusive no-follow file creation and no archive/attribute transformation. It then rescans the root and rejects symlinks, hard-link aliases, nonregular entries, missing files, extras, unexpected directories, wrong modes, wrong byte counts, and sha256 mismatch. Because archive transport is not used, `export-ignore` cannot omit closure files and `export-subst` cannot alter bytes.

## `FROZEN.sha256` circularity boundary

A convenience manifest is never a trust root. `verify-convenience` reads the convenience manifest as an immutable blob at the exact commit, rejects self-inclusion before comparison, removes that manifest path from the object-derived authority entries, and requires byte equality with the canonical entries serialization. A mutable file named `FROZEN.sha256` in a worktree has no authority. A regenerated mutable manifest, proof, or envelope naming an earlier commit therefore cannot substitute post-freeze mutable bytes for the immutable object bytes.

## Publication comparator

`compare-publication` checks two exact local commit objects, walks immutable commit parent headers to establish whether freeze is a strict ancestor of publication, and compares explicit supplied paths for equal sha256, byte count, and mode. Stage 0 rejects `freezeCommit === publicationCommit` with `publication-commit-equality`: the comparator's conceptual publication object `Q` is the first distinct publication commit descending from outcome-free freeze object `F`, so equality is never emitted as undifferentiated success. It does not use branch currency, ref timestamps, tag timestamps, or later `HEAD` as evidence. Added publication paths are outside this comparator unless explicitly supplied; callers must supply the complete publication byte set they intend to compare.

## Claim boundary

The correct positive wording is conditional and narrow:

> Under the recorded host/operator/external-custody assumptions, the validated artifacts are byte-consistent with the exact commit object and internally reconcile under the frozen contract.

For this Stage 0 surface, even that wording is limited to machine-checkable byte consistency conditional on correct validator execution and honest local object storage. Green fixtures are machinery controls only, not measurement evidence.

The machinery must never claim, merely from local validation:

1. that measurement actually executed exactly as logged;
2. that no mutation-then-restore, race, or privileged interference occurred;
3. that the cloud provider, host kernel, hypervisor, container runtime, CPU, or hardware was honest;
4. that wall-clock times are true;
5. that owner intent or owner authorization existed;
6. that GitHub tags/comments are authentic, public, current, or correctly timed;
7. that issue requirements are socially/procedurally satisfied;
8. that GGUF bytes are authentic upstream Qwen/Llama releases rather than bytes with pinned hashes;
9. that package supply-chain inputs were benign or that runtime binaries correspond correctly to source;
10. that the frozen executable bundle is semantically equivalent to TypeScript source unless a separate reproducibility result proves that narrower claim;
11. that clean-room persona declarations establish independent authorship, consent, or absence of memorization;
12. that git object IDs are collision-proof;
13. that the local validator program itself is correct merely because it emits pass;
14. that any result closes #282, #284, #262, or #263 without owner/external actions;
15. that results generalize beyond the exact frozen models, byte artifacts, prompts, scenes, recasts, sampling settings, host class, and protocol.

Stage 0 does not implement runtime image custody, GGUF custody, experiment identity, output execution custody, a server runner, an analyzer, a pilot, a final freeze, or measurement readiness.
