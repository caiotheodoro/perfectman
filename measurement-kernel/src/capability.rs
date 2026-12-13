use crate::json::{arr, b, canonical_json, i, obj, s, Json};
use crate::sha256::sha256_hex;
use std::fs;
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

pub const CAPABILITY_REPORT_KIND: &str = "perfectman-capability-report-v1";

fn read_first_line(path: &str) -> Option<String> {
    fs::read_to_string(path)
        .ok()?
        .lines()
        .next()
        .map(str::to_owned)
}

fn mem_total_bytes() -> u64 {
    fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|text| {
            text.lines()
                .find(|line| line.starts_with("MemTotal:"))
                .and_then(|line| line.split_whitespace().nth(1)?.parse::<u64>().ok())
        })
        .unwrap_or(0)
        .saturating_mul(1024)
}

fn logical_cpus() -> u64 {
    fs::read_to_string("/proc/cpuinfo")
        .map(|text| {
            text.lines()
                .filter(|line| line.starts_with("processor"))
                .count() as u64
        })
        .unwrap_or(0)
}

fn kvm_observation() -> Json {
    let path = Path::new("/dev/kvm");
    let meta = fs::metadata(path).ok();
    let exists = meta.is_some();
    let mode = meta.as_ref().map(|m| {
        #[cfg(unix)]
        {
            u64::from(m.mode() & 0o7777)
        }
        #[cfg(not(unix))]
        {
            0
        }
    });
    obj([
        ("path", s("/dev/kvm")),
        ("exists", b(exists)),
        (
            "mode",
            mode.map(|value| i(value as i64)).unwrap_or(Json::Null),
        ),
        (
            "readWriteAccessObserved",
            b(exists
                && fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(path)
                    .is_ok()),
        ),
    ])
}

fn binary_observation(name: &str) -> Json {
    let path = std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|dir| dir.join(name))
            .find(|candidate| candidate.is_file())
    });
    match path {
        Some(path) => obj([
            ("present", b(true)),
            ("path", s(path.to_string_lossy().to_string())),
            (
                "sha256",
                s(crate::sha256::sha256_file(&path)
                    .map(|v| v.0)
                    .unwrap_or_default()),
            ),
        ]),
        None => obj([
            ("present", b(false)),
            ("path", Json::Null),
            ("sha256", Json::Null),
        ]),
    }
}

pub fn generate_capability_report(created_at: &str) -> Json {
    let firecracker = binary_observation("firecracker");
    let firecracker_present = firecracker
        .get("present")
        .and_then(Json::as_bool)
        .unwrap_or(false);
    let kvm = kvm_observation();
    let kvm_access = kvm
        .get("readWriteAccessObserved")
        .and_then(Json::as_bool)
        .unwrap_or(false);
    let cgroup_cpu_stat = Path::new("/sys/fs/cgroup/cpu.stat").is_file();
    let mut firecracker_blockers = vec![
        s("backend-not-implemented-fail-closed-stub"),
        s("dedicated-host-and-governance-authorization-absent"),
    ];
    if !firecracker_present {
        firecracker_blockers.push(s("firecracker-binary-absent"));
    }
    if !kvm_access {
        firecracker_blockers.push(s("dev-kvm-unusable"));
    }

    let backends = arr([
        obj([
            ("backend", s("fixture")),
            ("available", b(true)),
            ("usable", b(true)),
            ("hardwareIsolation", b(false)),
            ("isolationClass", s("none-synthetic-fixture")),
            (
                "scientificAdmissibility",
                s("machinery-only-never-measurement"),
            ),
            ("blockers", arr(Vec::new())),
        ]),
        obj([
            ("backend", s("firecracker")),
            ("available", b(firecracker_present && kvm_access)),
            ("usable", b(false)),
            ("hardwareIsolation", b(false)),
            (
                "isolationClass",
                s("hardware-assisted-guest-boundary-unproven-host"),
            ),
            (
                "scientificAdmissibility",
                s("unavailable-not-scientifically-admissible"),
            ),
            ("blockers", arr(firecracker_blockers)),
            ("kvm", kvm),
            ("binary", firecracker),
        ]),
    ]);

    let report_without_digest = obj([
        ("schemaVersion", i(1)),
        ("kind", s(CAPABILITY_REPORT_KIND)),
        ("generatedAt", s(created_at)),
        ("timestampAuthority", s("self_asserted_not_external")),
        (
            "host",
            obj([
                ("os", s(std::env::consts::OS)),
                ("arch", s(std::env::consts::ARCH)),
                (
                    "kernelRelease",
                    read_first_line("/proc/sys/kernel/osrelease")
                        .map(s)
                        .unwrap_or(Json::Null),
                ),
                ("logicalCpuCount", i(logical_cpus() as i64)),
                ("memoryBytes", i(mem_total_bytes() as i64)),
                (
                    "virtualizationHint",
                    read_first_line("/sys/hypervisor/type")
                        .or_else(|| {
                            Some("unknown-or-virtualized-operational-observation".to_owned())
                        })
                        .map(s)
                        .unwrap_or(Json::Null),
                ),
                ("cloudVmHint", Json::Null),
                ("observationClass", s("operational-observation-not-proof")),
            ]),
        ),
        ("backends", backends),
        (
            "cpuMeters",
            obj([
                (
                    "cgroupV2",
                    obj([
                        ("available", b(cgroup_cpu_stat)),
                        ("usable", b(false)),
                        ("unit", s("microseconds")),
                        ("monotonicityProbe", s("not-established-in-fixture")),
                        ("blockers", arr([s("fixture-backend-only")])),
                    ]),
                ),
                (
                    "processCpu",
                    obj([
                        ("available", b(Path::new("/proc/self/stat").is_file())),
                        ("usable", b(false)),
                        ("unit", s("microseconds")),
                        ("blockers", arr([s("not-inference-world-cgroup-semantics")])),
                    ]),
                ),
                (
                    "guestSelfReport",
                    obj([
                        ("available", b(false)),
                        ("usable", b(false)),
                        ("diagnosticOnly", b(true)),
                        ("blockers", arr([s("no-guest-backend")])),
                    ]),
                ),
                (
                    "fixtureSynthetic",
                    obj([
                        ("available", b(true)),
                        ("usable", b(true)),
                        ("unit", s("microseconds")),
                        (
                            "scientificAdmissibility",
                            s("machinery-only-never-measurement"),
                        ),
                    ]),
                ),
            ]),
        ),
        (
            "filesystem",
            obj([
                ("exclusiveCreate", b(true)),
                ("noFollowOpen", b(true)),
                ("appendMode", b(true)),
                ("hardLinkCountObservation", b(true)),
                ("fsync", b(true)),
                ("controlledDirectoryValidation", b(true)),
            ]),
        ),
        (
            "network",
            obj([
                ("controlledPostureProven", b(false)),
                (
                    "observations",
                    arr([s("shared-host-network-posture-not-assessed")]),
                ),
                ("claims", arr(Vec::new())),
            ]),
        ),
        (
            "time",
            obj([
                ("externalTimestamping", b(false)),
                ("timestampLinkageUsed", b(false)),
            ]),
        ),
        ("hostHonestyProven", b(false)),
        ("hypervisorHonestyProven", b(false)),
        ("physicalTenancyProven", b(false)),
        ("operatorAuthorizationProven", b(false)),
    ]);
    let digest = sha256_hex(canonical_json(&report_without_digest).as_bytes());
    let mut object = report_without_digest
        .as_object()
        .cloned()
        .unwrap_or_default();
    object.insert("reportDigest".to_owned(), s(digest));
    Json::Object(object)
}

pub fn capability_digest(report: &Json) -> Option<String> {
    let object = report.as_object()?;
    let mut clone = object.clone();
    clone.remove("reportDigest");
    Some(sha256_hex(canonical_json(&Json::Object(clone)).as_bytes()))
}
