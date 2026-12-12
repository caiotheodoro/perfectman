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

The kernel validates strict duplicate-key-rejecting JSON, exact closed object shapes, controlled artifact inventories with exactly one required workload image, inference image, and fixture input entry, synthetic world lifecycle transitions, row capability commitments and HMAC-scoped witness frames, host transcription order, append-only output custody, typed terminal invalidation, final sealing, and integer-microsecond CPU accounting. Controlled measurement inputs and output verification reads use no-follow opens. The inventory input root anchor must itself be a real directory, never a symlink; parent components of declared entries beneath that root are inspected without following symlinks and nested parent symlinks fail closed. Ancestors above the operator-supplied root and undeclared sibling files are not claimed as controlled input namespace. Exact output artifact inventory includes files and directories, with directories represented as zero-byte entries hashed as empty bytes. The final seal additionally carries a schema-visible `outputRoot` anchor binding the root entry type and exact local mode (`0700` in v1); chmod-only root mutation after sealing is typed as output-custody violation, while child artifact behavior remains unchanged. The scientific budget is cumulative inference CPU checked only at row-start enforcement points; operational workload CPU and the hard host-protection cap are separate accounts. In the explicit fixture cost model, each host-mediated counter observation charges the observed resource delta plus one synthetic microsecond of host mediation overhead to the host-protection account; scientific inference accounting does not include that overhead, and workload CPU never enters scientific inference accounting. Equality of the independent host-protection account is terminal. All timestamps are self-asserted operational metadata and are never used for linkage or ordering. Wall-clock time is never a CPU fallback.

Witness wire JSON must already be canonical before semantic validation. A whitespace, key-order, or other noncanonical byte mutation is a schema/canonical-wire rejection, not an exact replay. Exact replay identity is raw length-prefixed wire-byte identity; canonical parsed equality is deliberately insufficient. Every contract integer that crosses the JSON boundary is capped at the exact JavaScript safe integer maximum `9007199254740991` unless a narrower contract cap applies.

The JSON Schema contracts validate abstract parsed values; the v1 transport profile additionally defines the accepted wire lexical form. Transport integers must be lexical integers (`1` accepted; decimal/exponent forms such as `1.0` or `1e0` rejected before schema validation), object keys must be unique, and noncanonical byte representations are not repaired into valid inputs. This is an explicit canonical-wire rule, not a hidden extension of JSON Schema `type:"integer"`: standards validators correctly treat the abstract numeric value `1.0` as integer even though it is not a valid v1 wire encoding. Timestamp patterns are also standards-visible rather than Rust-local: the exact regex accepts only four-digit nonzero Gregorian years, correct month/day including leap years, hours `00`-`23`, minutes/seconds `00`-`59`, exactly three millisecond digits, and the fixed `Z` suffix. Leap-second notation is outside the v1 canonical transport profile.

The v1 `.schema.json` files explicitly declare JSON Schema draft-07 and use only standard validation constructs implemented in `src/schema.rs`: exact types, constants/enums, bounds, lengths, patterns needed by v1, required/properties/additionalProperties, exact array items, `contains`, `uniqueItems`, standard boolean `not`, `allOf`, exactly-one `oneOf`, and standard `if`/`then` conditional application. Operation and witness-payload variants are expressed with those ordinary composition keywords; there are no custom `x-discriminatedObject` or `x-discriminatedPayload` validation extensions. Unknown/missing discriminators and nested foreign keys fail closed. This remains a documented kernel-supported subset, not general-purpose JSON Schema, but every validation keyword present in the v1 schema files has the same validation meaning to Rust and to a standards-conforming consumer.

Final-seal verification recomputes transcript, input, schema-bundle, artifact, output-root, and capability anchors and validates the internal coherence of the sealed self-asserted machine-readable capability report plus local output invariants. It does **not** reprobe physical host state, `/dev/kvm`, Firecracker binaries, cgroup state, tenancy, or the actual backend at verification time. The closed v1 backend ontology admits exactly one usable backend: `fixture` with `available:true`, `usable:true`, `hardwareIsolation:false`, `isolationClass:none-synthetic-fixture`, `scientificAdmissibility:machinery-only-never-measurement`, and empty blockers. The v1 `firecracker` entry must remain unusable, non-isolating, scientifically inadmissible, and fail-closed with its stub/authorization blockers; its availability bit must exactly agree with its self-asserted binary/KVM observations; binary presence must agree with path/digest evidence, KVM existence with mode/read-write evidence, and the binary/KVM blocker set must be unique and coherent with those observations. The embedded capability `reportDigest` must equal the recomputed digest semantics. No `valid-complete` or hardware-isolation seal context is admitted in v1; a future real backend requires a versioned contract change. A fixture seal cannot be edited into hardware isolation, scientific admissibility, or a real-world valid seal type and still verify.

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
12. independent wire-peer fixture evidence; the fixture remains self-mediated. The v1 contracts are recursively closed standard JSON Schema composition within the documented kernel-supported validation-keyword subset, but the kernel is still not a general-purpose JSON Schema engine.

The Firecracker backend in this crate is a fail-closed stub and never emulates success.
