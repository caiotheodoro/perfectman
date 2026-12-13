use crate::error::{InvalidationReason, KernelError, KernelResult};
use crate::json::{arr, b, i, obj, s, Json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorldRole {
    Workload,
    Inference,
    Fixture,
}

impl WorldRole {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Workload => "workload",
            Self::Inference => "inference",
            Self::Fixture => "fixture",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum WorldState {
    Declared,
    InventoryVerified,
    Created,
    Booted,
    Ready,
    RowOpen,
    RowClosing,
    RowClosed,
    Stopping,
    Destroyed,
    QuarantinedForSeal,
    Sealed,
    FailedTerminal,
}

impl WorldState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Declared => "declared",
            Self::InventoryVerified => "inventory-verified",
            Self::Created => "created",
            Self::Booted => "booted",
            Self::Ready => "ready",
            Self::RowOpen => "row-open",
            Self::RowClosing => "row-closing",
            Self::RowClosed => "row-closed",
            Self::Stopping => "stopping",
            Self::Destroyed => "destroyed",
            Self::QuarantinedForSeal => "quarantined-for-seal",
            Self::Sealed => "sealed",
            Self::FailedTerminal => "failed-terminal",
        }
    }

    fn can_transition_to(self, next: Self) -> bool {
        use WorldState::*;
        matches!(
            (self, next),
            (Declared, InventoryVerified)
                | (InventoryVerified, Created)
                | (Created, Booted)
                | (Booted, Ready)
                | (Ready, RowOpen)
                | (RowOpen, RowClosing)
                | (RowClosing, RowClosed)
                | (RowClosed, Stopping)
                | (Ready, Stopping)
                | (Stopping, Destroyed)
                | (Destroyed, QuarantinedForSeal)
                | (FailedTerminal, QuarantinedForSeal)
                | (QuarantinedForSeal, Sealed)
        ) || (next == FailedTerminal
            && matches!(
                self,
                Declared
                    | InventoryVerified
                    | Created
                    | Booted
                    | Ready
                    | RowOpen
                    | RowClosing
                    | RowClosed
                    | Stopping
                    | Destroyed
            ))
    }
}

#[derive(Debug, Clone)]
pub struct World {
    pub world_id: String,
    pub epoch_id: String,
    pub role: WorldRole,
    pub backend: String,
    pub state: WorldState,
    pub image_path: String,
    pub image_sha256: String,
    pub input_bundle_digests: Vec<String>,
}

impl World {
    pub fn spec_json(&self) -> Json {
        obj([
            ("schemaVersion", i(1)),
            ("kind", s("perfectman-world-spec-v1")),
            ("worldId", s(&self.world_id)),
            ("epochId", s(&self.epoch_id)),
            ("role", s(self.role.as_str())),
            ("backend", s(&self.backend)),
            (
                "image",
                obj([
                    ("path", s(&self.image_path)),
                    ("sha256", s(&self.image_sha256)),
                ]),
            ),
            (
                "resourceLimits",
                obj([
                    ("vcpus", i(1)),
                    ("memoryMiB", i(64)),
                    ("hardCpuCapMicroseconds", i(0)),
                    ("maxInFlightCalls", i(1)),
                ]),
            ),
            ("networkMode", s("none")),
            ("outputAccess", s("none")),
            ("controlChannel", s("fixture-channel")),
            (
                "inputBundleDigests",
                arr(self.input_bundle_digests.iter().map(s)),
            ),
            ("snapshotMode", s("disabled")),
            ("hardwareIsolation", b(false)),
            ("isolationClass", s("none-synthetic-fixture")),
            (
                "scientificAdmissibility",
                s("machinery-only-never-measurement"),
            ),
        ])
    }

    pub fn transition(&mut self, next: WorldState) -> KernelResult<WorldState> {
        if matches!(
            self.state,
            WorldState::RowClosed
                | WorldState::Destroyed
                | WorldState::Sealed
                | WorldState::FailedTerminal
        ) && matches!(next, WorldState::RowOpen)
        {
            return Err(KernelError::new(
                InvalidationReason::WorldReuseAttempt,
                "world-reuse",
                "closed, destroyed, failed, or sealed world cannot be reused for a row",
            ));
        }
        if !self.state.can_transition_to(next) {
            return Err(KernelError::new(
                InvalidationReason::WorldExitUnexpected,
                "illegal-world-transition",
                format!(
                    "illegal world transition {} -> {}",
                    self.state.as_str(),
                    next.as_str()
                ),
            ));
        }
        let prior = self.state;
        self.state = next;
        Ok(prior)
    }

    pub fn event_json(&self, sequence: u64, at: &str, from: WorldState, to: WorldState) -> Json {
        obj([
            ("schemaVersion", i(1)),
            ("kind", s("perfectman-world-event-v1")),
            ("eventSeq", i(sequence as i64)),
            ("epochId", s(&self.epoch_id)),
            ("worldId", s(&self.world_id)),
            ("role", s(self.role.as_str())),
            ("backend", s(&self.backend)),
            ("fromState", s(from.as_str())),
            ("toState", s(to.as_str())),
            ("observedAt", s(at)),
            ("timestampAuthority", s("self_asserted_not_external")),
            ("orderingAuthority", s("host-local-event-sequence")),
            ("hardwareIsolation", b(false)),
            ("isolationClass", s("none-synthetic-fixture")),
            (
                "scientificAdmissibility",
                s("machinery-only-never-measurement"),
            ),
        ])
    }
}

pub trait WorldBackend {
    fn backend_name(&self) -> &'static str;
    fn hardware_isolation(&self) -> bool;
    fn create_world(
        &mut self,
        epoch_id: &str,
        role: WorldRole,
        ordinal: u64,
        image_path: &str,
        image_sha256: &str,
    ) -> KernelResult<World>;
}

#[derive(Debug, Default)]
pub struct FixtureBackend {
    pub created_count: u64,
}

impl WorldBackend for FixtureBackend {
    fn backend_name(&self) -> &'static str {
        "fixture"
    }

    fn hardware_isolation(&self) -> bool {
        false
    }

    fn create_world(
        &mut self,
        epoch_id: &str,
        role: WorldRole,
        ordinal: u64,
        image_path: &str,
        image_sha256: &str,
    ) -> KernelResult<World> {
        self.created_count += 1;
        Ok(World {
            world_id: format!("fixture-world-{ordinal}-{}", role.as_str()),
            epoch_id: epoch_id.to_owned(),
            role,
            backend: "fixture".to_owned(),
            state: WorldState::Declared,
            image_path: image_path.to_owned(),
            image_sha256: image_sha256.to_owned(),
            input_bundle_digests: Vec::new(),
        })
    }
}

#[derive(Debug, Default)]
pub struct FirecrackerBackendStub;

impl WorldBackend for FirecrackerBackendStub {
    fn backend_name(&self) -> &'static str {
        "firecracker"
    }

    fn hardware_isolation(&self) -> bool {
        false
    }

    fn create_world(
        &mut self,
        _epoch_id: &str,
        _role: WorldRole,
        _ordinal: u64,
        _image_path: &str,
        _image_sha256: &str,
    ) -> KernelResult<World> {
        Err(KernelError::new(
            InvalidationReason::BackendIsolationUnavailable,
            "firecracker-fail-closed-stub",
            "Firecracker world execution is not implemented or authorized in this machinery gate",
        ))
    }
}
