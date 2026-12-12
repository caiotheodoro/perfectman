import { MeasurementActionIntentStep } from "./action-intent-step.core.js";

/** Measurement-only LLM surface registry: no legacy environment fallback. */
export const measurementLlmSurfaceRegistry = {
  action_intent: new MeasurementActionIntentStep(),
} as const;

export type MeasurementLLMSurfaceRegistry = typeof measurementLlmSurfaceRegistry;
