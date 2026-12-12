# perfectman measurement kernel

This crate is **machinery only**. It implements host-side custody primitives and a synthetic fixture epoch harness for the architecture requested by issue #303. It does not perform inference, does not create measurement rows, and does not establish scientific admissibility.

The `fixture` backend is explicitly non-isolating:

- `hardwareIsolation: false`
- `isolationClass: none-synthetic-fixture`
- `scientificAdmissibility: machinery-only-never-measurement`

A passing fixture run is a machinery control only. It is not evidence, not a pilot, not a measurement, and not proof of host, hardware, hypervisor, network, operator, or artifact honesty.

## CLI

```text
pmk-fixture-epoch \
  --schema-dir measurement-kernel/schema/v1 \
  --inventory measurement-kernel/fixtures/m1/inventory.json \
  --script measurement-kernel/fixtures/m1/good-epoch.json \
  --out /tmp/pmk-fixture-epoch-out \
  --backend fixture \
  --expect pass
```

`--expect attack:<typed-reason>` succeeds only when the exact typed terminal invalidation is observed. The output root must not already exist.

## Boundary

The kernel validates strict duplicate-key-rejecting JSON, exact closed object shapes, controlled artifact inventories with exactly one required workload image, inference image, and fixture input entry, synthetic world lifecycle transitions, row capability commitments and HMAC-scoped witness frames, host transcription order, append-only output custody, typed terminal invalidation, final sealing, and integer-microsecond CPU accounting. Controlled measurement inputs and output verification reads use no-follow opens; exact output artifact inventory includes files and directories, with directories represented as zero-byte entries hashed as empty bytes. The scientific budget is cumulative inference CPU checked only at row-start enforcement points; operational workload CPU and the independent hard host-protection cap are separate counters. All timestamps are self-asserted operational metadata and are never used for linkage or ordering. Wall-clock time is never a CPU fallback.

The Firecracker backend is a fail-closed stub. No mutable dynamic `dist` loading exists in this crate.

## M1 fixture simplifications and impossible items

The v1 fixture deliberately carries synthetic `model-call-request` witness frames on the `workload-events` stream. This tests host ordering, capability scope, authentication, maximum-call enforcement, and reconciliation; it is not yet the final separate workload-control/model-mediation stream topology.

The following M1 items remain impossible or unproven without the dedicated host, KVM/Firecracker backend program, images, and governance authorization:

1. real hardware-isolated workload or inference world execution;
2. Firecracker boot, agent, vsock, image, snapshot-disabled enforcement, or network-posture verification;
3. dedicated-host eligibility, physical tenancy, host honesty, hypervisor honesty, or controlled network proof;
4. host cgroup-v2 inference-world CPU measurement and scientific cap calibration under final semantics;
5. external timestamping, owner authorization, tag/issue-comment custody, or external freeze proof;
6. upstream model/image authenticity or benignness beyond local byte consistency;
7. any scientific measurement, pilot, inference call, or admissibility claim;
8. proof that append-only custody survives a privileged host rewrite before external custody;
9. proof that a compromised guest's semantic statements are true; capability/HMAC only scopes and detects transport misuse;
10. workload semantic fidelity to the eventual frozen experiment design;
11. exact input-namespace closure proving that no undeclared sibling input exists beside the declared fixture artifacts;
12. full recursive cross-language JSON Schema parity for every nested object; the Rust validators are stricter than several nested schema positions, and the schema subset is deliberately small.

The Firecracker backend in this crate is a fail-closed stub and never emulates success.
