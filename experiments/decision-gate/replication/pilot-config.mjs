/** Registered experiment-5 operational pilot configuration. Machinery only. */
import {
  MEASUREMENT_HOST_SHAPE,
  PILOT_ARTIFACT_CLASS,
  PILOT_EXPERIMENT_ID,
  PILOT_HARD_HOST_CPU_CAP_SECONDS,
  PILOT_MAX_IN_ROW_OVERRUN_SECONDS,
  PILOT_MODEL_ORDER,
  PILOT_PER_CALL_TIMEOUT_MS,
  PILOT_REPLICATE,
  PILOT_ROWS_PER_MODEL,
  PILOT_SCIENTIFIC_CPU_BUDGET_SECONDS,
  PILOT_STRUCTURAL_CALL_CAP_PER_MODEL,
  PILOT_STRUCTURAL_ROW_CAP_PER_MODEL,
} from "./pilot-operational.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";

export function registeredPilotMeasurementConfig(modelKey, scientificCpuBudget = PILOT_SCIENTIFIC_CPU_BUDGET_SECONDS, hardHostCpuCap = PILOT_HARD_HOST_CPU_CAP_SECONDS) {
  return {
    artifactClass: PILOT_ARTIFACT_CLASS,
    design: {
      experimentId: PILOT_EXPERIMENT_ID,
      pilotCell: REGISTERED_FRAME.pilotCellExcluded,
      arms: REGISTERED_PLAN.arms,
      replicate: PILOT_REPLICATE,
      rowsPerModel: PILOT_ROWS_PER_MODEL,
      models: PILOT_MODEL_ORDER,
      oneModelAtATime: true,
      confirmatoryFrameExcluded: true,
    },
    caps: {
      structuralRowsPerModel: PILOT_STRUCTURAL_ROW_CAP_PER_MODEL,
      structuralAcceptedProviderCallsPerModel: PILOT_STRUCTURAL_CALL_CAP_PER_MODEL,
      scientificCpuBudgetSecondsPerModel: scientificCpuBudget,
      hardHostCpuCapSecondsPerModel: hardHostCpuCap,
      perCallTimeoutMs: PILOT_PER_CALL_TIMEOUT_MS,
      maxInRowOverrunSecondsAtOneThread: PILOT_MAX_IN_ROW_OVERRUN_SECONDS,
    },
    host: { ...MEASUREMENT_HOST_SHAPE },
    modelKey,
    outcomeDataRead: false,
    analysis: "prohibited",
  };
}
