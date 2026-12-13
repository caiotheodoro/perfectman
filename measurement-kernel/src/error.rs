use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum InvalidationReason {
    SchemaViolation,
    DuplicateJsonKey,
    VersionMismatch,
    ForeignField,
    MissingField,
    TypeMismatch,
    InventoryMismatch,
    InventoryPathAttack,
    InventoryNonregularEntry,
    InventoryHardlinkCustody,
    ImageMutation,
    CapabilityUnavailable,
    CapabilityReplay,
    CapabilityScopeViolation,
    CapabilityAfterClose,
    WitnessReplay,
    WitnessGap,
    WitnessOutOfOrder,
    WitnessAuthFailure,
    WitnessOverMaxCalls,
    WitnessCountMismatch,
    OutputCustodyViolation,
    OutputWriteError,
    OutputReplaced,
    OutputTruncated,
    OutputAfterSeal,
    CpuCounterUnavailable,
    CpuCounterRegressed,
    ScientificCpuCapExhaustedIncomplete,
    HostProtectionCpuCapReached,
    WorldBootFailure,
    WorldExitUnexpected,
    WorldReuseAttempt,
    BackendIsolationUnavailable,
    FixtureMisrepresentedAsIsolation,
    SealMismatch,
    SealPremature,
    OperatorAbort,
}

impl InvalidationReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SchemaViolation => "schema-violation",
            Self::DuplicateJsonKey => "duplicate-json-key",
            Self::VersionMismatch => "version-mismatch",
            Self::ForeignField => "foreign-field",
            Self::MissingField => "missing-field",
            Self::TypeMismatch => "type-mismatch",
            Self::InventoryMismatch => "inventory-mismatch",
            Self::InventoryPathAttack => "inventory-path-attack",
            Self::InventoryNonregularEntry => "inventory-nonregular-entry",
            Self::InventoryHardlinkCustody => "inventory-hardlink-custody",
            Self::ImageMutation => "image-mutation",
            Self::CapabilityUnavailable => "capability-unavailable",
            Self::CapabilityReplay => "capability-replay",
            Self::CapabilityScopeViolation => "capability-scope-violation",
            Self::CapabilityAfterClose => "capability-after-close",
            Self::WitnessReplay => "witness-replay",
            Self::WitnessGap => "witness-gap",
            Self::WitnessOutOfOrder => "witness-out-of-order",
            Self::WitnessAuthFailure => "witness-auth-failure",
            Self::WitnessOverMaxCalls => "witness-over-max-calls",
            Self::WitnessCountMismatch => "witness-count-mismatch",
            Self::OutputCustodyViolation => "output-custody-violation",
            Self::OutputWriteError => "output-write-error",
            Self::OutputReplaced => "output-replaced",
            Self::OutputTruncated => "output-truncated",
            Self::OutputAfterSeal => "output-after-seal",
            Self::CpuCounterUnavailable => "cpu-counter-unavailable",
            Self::CpuCounterRegressed => "cpu-counter-regressed",
            Self::ScientificCpuCapExhaustedIncomplete => "scientific-cpu-cap-exhausted-incomplete",
            Self::HostProtectionCpuCapReached => "host-protection-cpu-cap-reached",
            Self::WorldBootFailure => "world-boot-failure",
            Self::WorldExitUnexpected => "world-exit-unexpected",
            Self::WorldReuseAttempt => "world-reuse-attempt",
            Self::BackendIsolationUnavailable => "backend-isolation-unavailable",
            Self::FixtureMisrepresentedAsIsolation => "fixture-misrepresented-as-isolation",
            Self::SealMismatch => "seal-mismatch",
            Self::SealPremature => "seal-premature",
            Self::OperatorAbort => "operator-abort",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "schema-violation" => Self::SchemaViolation,
            "duplicate-json-key" => Self::DuplicateJsonKey,
            "version-mismatch" => Self::VersionMismatch,
            "foreign-field" => Self::ForeignField,
            "missing-field" => Self::MissingField,
            "type-mismatch" => Self::TypeMismatch,
            "inventory-mismatch" => Self::InventoryMismatch,
            "inventory-path-attack" => Self::InventoryPathAttack,
            "inventory-nonregular-entry" => Self::InventoryNonregularEntry,
            "inventory-hardlink-custody" => Self::InventoryHardlinkCustody,
            "image-mutation" => Self::ImageMutation,
            "capability-unavailable" => Self::CapabilityUnavailable,
            "capability-replay" => Self::CapabilityReplay,
            "capability-scope-violation" => Self::CapabilityScopeViolation,
            "capability-after-close" => Self::CapabilityAfterClose,
            "witness-replay" => Self::WitnessReplay,
            "witness-gap" => Self::WitnessGap,
            "witness-out-of-order" => Self::WitnessOutOfOrder,
            "witness-auth-failure" => Self::WitnessAuthFailure,
            "witness-over-max-calls" => Self::WitnessOverMaxCalls,
            "witness-count-mismatch" => Self::WitnessCountMismatch,
            "output-custody-violation" => Self::OutputCustodyViolation,
            "output-write-error" => Self::OutputWriteError,
            "output-replaced" => Self::OutputReplaced,
            "output-truncated" => Self::OutputTruncated,
            "output-after-seal" => Self::OutputAfterSeal,
            "cpu-counter-unavailable" => Self::CpuCounterUnavailable,
            "cpu-counter-regressed" => Self::CpuCounterRegressed,
            "scientific-cpu-cap-exhausted-incomplete" => Self::ScientificCpuCapExhaustedIncomplete,
            "host-protection-cpu-cap-reached" => Self::HostProtectionCpuCapReached,
            "world-boot-failure" => Self::WorldBootFailure,
            "world-exit-unexpected" => Self::WorldExitUnexpected,
            "world-reuse-attempt" => Self::WorldReuseAttempt,
            "backend-isolation-unavailable" => Self::BackendIsolationUnavailable,
            "fixture-misrepresented-as-isolation" => Self::FixtureMisrepresentedAsIsolation,
            "seal-mismatch" => Self::SealMismatch,
            "seal-premature" => Self::SealPremature,
            "operator-abort" => Self::OperatorAbort,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KernelError {
    pub reason: InvalidationReason,
    pub detail_class: String,
    pub message: String,
}

impl KernelError {
    pub fn new(
        reason: InvalidationReason,
        detail_class: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            reason,
            detail_class: detail_class.into(),
            message: message.into(),
        }
    }
}

impl fmt::Display for KernelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}:{}:{}",
            self.reason.as_str(),
            self.detail_class,
            self.message
        )
    }
}

impl std::error::Error for KernelError {}

pub type KernelResult<T> = Result<T, KernelError>;

pub fn schema_error(detail_class: impl Into<String>, message: impl Into<String>) -> KernelError {
    KernelError::new(InvalidationReason::SchemaViolation, detail_class, message)
}
