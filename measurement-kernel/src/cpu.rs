use crate::error::{InvalidationReason, KernelError, KernelResult};

/// Exact v1 deterministic fixture cost charged to workload CPU for one valid
/// `scenario-event` witness frame.
pub const FIXTURE_SCENARIO_EVENT_WORKLOAD_COST_MICROS: u64 = 25;
/// Exact v1 deterministic fixture base cost for a model call. The nth accepted
/// model call in a row costs `FIXTURE_MODEL_CALL_BASE_COST_MICROS + n`.
pub const FIXTURE_MODEL_CALL_BASE_COST_MICROS: u64 = 1_000;
/// Exact v1 synthetic host-mediation overhead charged per host-mediated counter
/// observation in addition to the observed resource delta.
pub const FIXTURE_HOST_MEDIATION_OVERHEAD_MICROS: u64 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CpuSemanticClass {
    ScientificRowStartInferenceBudget,
    HostProtectionCap,
    OperationalWorkloadCost,
}

impl CpuSemanticClass {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ScientificRowStartInferenceBudget => "scientific-row-start-inference-budget",
            Self::HostProtectionCap => "host-protection-cap",
            Self::OperationalWorkloadCost => "operational-workload-cost",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CpuMeterOrigin {
    HostCgroupV2,
    HostProcess,
    GuestSelfReport,
    FixtureSynthetic,
}

impl CpuMeterOrigin {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::HostCgroupV2 => "host-cgroup-v2",
            Self::HostProcess => "host-process",
            Self::GuestSelfReport => "guest-self-report",
            Self::FixtureSynthetic => "fixture-synthetic",
        }
    }
}

/// Integer-microsecond CPU ledger. Scientific inference budget, independent
/// host-protection enforcement, and workload operational cost are deliberately
/// separate counters. Wall-clock time is never accepted as a fallback.
#[derive(Debug, Clone)]
pub struct CpuLedger {
    meter_origin: CpuMeterOrigin,
    inference_counter: Option<u64>,
    workload_counter: Option<u64>,
    accepted_inference_micros: u64,
    workload_micros: u64,
    host_protection_micros: u64,
    scientific_budget_micros: Option<u64>,
    host_protection_cap_micros: Option<u64>,
    unavailable: bool,
}

impl CpuLedger {
    pub fn fixture(
        scientific_budget_micros: Option<u64>,
        host_protection_cap_micros: Option<u64>,
    ) -> Self {
        Self {
            meter_origin: CpuMeterOrigin::FixtureSynthetic,
            inference_counter: Some(0),
            workload_counter: Some(0),
            accepted_inference_micros: 0,
            workload_micros: 0,
            host_protection_micros: 0,
            scientific_budget_micros,
            host_protection_cap_micros,
            unavailable: false,
        }
    }

    pub fn set_unavailable(&mut self) {
        self.unavailable = true;
    }

    fn unavailable_error() -> KernelError {
        KernelError::new(
            InvalidationReason::CpuCounterUnavailable,
            "counter-unavailable",
            "CPU counter became unavailable; wall-clock fallback is prohibited",
        )
    }

    fn overflow_error() -> KernelError {
        KernelError::new(
            InvalidationReason::CpuCounterUnavailable,
            "counter-overflow",
            "exact integer-microsecond CPU accounting would overflow; refusing silent saturation",
        )
    }

    fn observe(counter: &mut Option<u64>, observed: u64, unavailable: bool) -> KernelResult<u64> {
        if unavailable {
            return Err(Self::unavailable_error());
        }
        let prior = match counter {
            Some(value) => *value,
            None => return Err(Self::unavailable_error()),
        };
        let delta = observed.checked_sub(prior).ok_or_else(|| {
            KernelError::new(
                InvalidationReason::CpuCounterRegressed,
                "counter-regressed",
                "CPU counter regressed; exact accounting is impossible",
            )
        })?;
        *counter = Some(observed);
        Ok(delta)
    }

    fn charge_host_protection_event(&mut self, resource_delta: u64) -> KernelResult<()> {
        // Host protection is a separate operational safety account, not the
        // scientific inference quantity under another name. In the fixture cost
        // model every host-mediated observation/event carries one microsecond
        // of synthetic mediation overhead in addition to the observed resource
        // delta. Equality is terminal; there is no wall-clock substitute.
        self.host_protection_micros = self
            .host_protection_micros
            .checked_add(resource_delta)
            .and_then(|value| value.checked_add(FIXTURE_HOST_MEDIATION_OVERHEAD_MICROS))
            .ok_or_else(Self::overflow_error)?;
        if let Some(cap) = self.host_protection_cap_micros {
            if self.host_protection_micros >= cap {
                return Err(KernelError::new(
                    InvalidationReason::HostProtectionCpuCapReached,
                    "hard-cap-exceeded",
                    "independent host-protection CPU cap reached; row/epoch is invalid",
                ));
            }
        }
        Ok(())
    }

    /// Feed an externally observed fixture inference counter. Attack scripts
    /// use this path to present genuinely lower readings; the ledger never
    /// "corrects" or clamps them.
    pub fn observe_fixture_inference_counter(&mut self, observed: u64) -> KernelResult<u64> {
        let delta = Self::observe(&mut self.inference_counter, observed, self.unavailable)?;
        self.accepted_inference_micros = self
            .accepted_inference_micros
            .checked_add(delta)
            .ok_or_else(Self::overflow_error)?;
        self.charge_host_protection_event(delta)?;
        Ok(delta)
    }

    /// Feed an externally observed fixture workload counter. Workload CPU is
    /// operational cost metadata and is never mixed into inference budget.
    pub fn observe_fixture_workload_counter(&mut self, observed: u64) -> KernelResult<u64> {
        let delta = Self::observe(&mut self.workload_counter, observed, self.unavailable)?;
        self.workload_micros = self
            .workload_micros
            .checked_add(delta)
            .ok_or_else(Self::overflow_error)?;
        self.charge_host_protection_event(delta)?;
        Ok(delta)
    }

    pub fn record_fixture_inference_call(
        &mut self,
        synthetic_cost_micros: u64,
    ) -> KernelResult<()> {
        let prior = self.inference_counter.ok_or_else(Self::unavailable_error)?;
        let next = prior
            .checked_add(synthetic_cost_micros)
            .ok_or_else(Self::overflow_error)?;
        self.observe_fixture_inference_counter(next)?;
        Ok(())
    }

    pub fn record_fixture_workload_cost(&mut self, synthetic_cost_micros: u64) -> KernelResult<()> {
        let prior = self.workload_counter.ok_or_else(Self::unavailable_error)?;
        let next = prior
            .checked_add(synthetic_cost_micros)
            .ok_or_else(Self::overflow_error)?;
        self.observe_fixture_workload_counter(next)?;
        Ok(())
    }

    /// Row-start enforcement of the cumulative scientific inference budget.
    /// "Row-start" names the enforcement point, not a per-row baseline: CPU
    /// accepted inside an earlier row remains inside the same epoch/model
    /// scientific accounting, and an already open row may overrun before the
    /// next row is refused. Equality is exhaustion because no further row may
    /// start once the threshold has been reached.
    pub fn check_row_start_budget(&self) -> KernelResult<()> {
        if let Some(budget) = self.scientific_budget_micros {
            if self.accepted_inference_micros >= budget {
                return Err(KernelError::new(
                    InvalidationReason::ScientificCpuCapExhaustedIncomplete,
                    "row-start-budget-exhausted",
                    "cumulative scientific inference budget reached before design completion",
                ));
            }
        }
        Ok(())
    }

    pub fn inference_counter(&self) -> Option<u64> {
        self.inference_counter
    }

    pub fn workload_counter(&self) -> Option<u64> {
        self.workload_counter
    }

    pub fn accepted_inference_micros(&self) -> u64 {
        self.accepted_inference_micros
    }

    pub fn workload_micros(&self) -> u64 {
        self.workload_micros
    }

    pub fn host_protection_micros(&self) -> u64 {
        self.host_protection_micros
    }

    pub fn meter_origin(&self) -> CpuMeterOrigin {
        self.meter_origin
    }
}
