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

The kernel validates strict duplicate-key-rejecting JSON, exact closed object shapes, controlled artifact inventories with exactly one required workload image, inference image, and fixture input entry, synthetic world lifecycle transitions, row capability commitments and HMAC-scoped witness frames, host transcription order, append-only output custody, typed terminal invalidation, final sealing, and integer-microsecond CPU accounting. Controlled measurement inputs and output verification reads use no-follow opens; exact output artifact inventory includes files and directories, with directories represented as zero-byte entries hashed as empty bytes. The scientific budget is cumulative inference CPU checked only at row-start enforcement points; operational workload CPU and the hard host-protection cap are separate accounts. In the explicit fixture cost model, each host-mediated counter observation charges the observed resource delta plus one synthetic microsecond of host mediation overhead to the host-protection account; scientific inference accounting does not include that overhead, and workload CPU never enters scientific inference accounting. Equality of the independent host-protection account is terminal. All timestamps are self-asserted operational metadata and are never used for linkage or ordering. Wall-clock time is never a CPU fallback.

Witness wire JSON must already be canonical before semantic validation. A whitespace, key-order, or other noncanonical byte mutation is a schema/canonical-wire rejection, not an exact replay. Exact replay identity is raw length-prefixed wire-byte identity; canonical parsed equality is deliberately insufficient. Every contract integer that crosses the JSON boundary is capped at the exact JavaScript safe integer maximum `9007199254740991` unless a narrower contract cap applies.

The v1 schema language is the deliberately small kernel-supported subset in `src/schema.rs`. Exact kind-dependent witness payloads are machine-enforced through the versioned `x-discriminatedPayload` contract on the frame, and exact operation variants through `x-discriminatedObject`; unknown discriminators or nested foreign keys fail closed. This is parity for the contracts implemented in this crate, not a claim of general-purpose JSON Schema support.

Final-seal verification recomputes transcript, input, schema-bundle, artifact, and capability anchors and reapplies the generation-time backend-context invariants: the seal's machine-readable isolation bit, admissibility enum, seal type class, and invalidation presence must agree with the sealed capability report. A fixture seal cannot be edited into hardware isolation, scientific admissibility, or a real-world valid seal type and still verify.

The Firecracker backend is a fail-closed stub. No mutable dynamic `dist` loading exists in this crate.

## M1 fixture simplifications and impossible items

The v1 fixture deliberately carries synthetic `model-call-request` witness frames on the `workload-events` stream. This tests host ordering, capability scope, authentication, maximum-call enforcement, and reconciliation; it is not yet the final separate workload-control/model-mediation stream topology.

The fixture remains self-mediated rather than an independent wire peer: the harness constructs witness frames with the row secret and then validates them. A controlled `dynamic-frame` test operation can rewrite selected scope/client/witness fields after epoch-id derivation and validly re-sign the resulting fixture frame; this exercises count-lie, client-id replay, and scope-substitution semantics without changing production validation. It is still not independent peer evidence, because both sides share the same fixture harness, deterministic non-security entropy, and host trust domain.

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
12. independent wire-peer fixture evidence or general-purpose JSON Schema validation; the implemented v1 contracts are recursively closed in the kernel-supported schema language, including discriminated witness payload/operation contracts, but that language is deliberately small and the fixture remains self-mediated.

The Firecracker backend in this crate is a fail-closed stub and never emulates success.
