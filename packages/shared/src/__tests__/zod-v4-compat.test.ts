import { describe, expect, it } from "vitest";
import { PersonaConfigSchema } from "../agent/agent.schema.js";
import { CommittedEventSchema } from "../event/event.schema.js";
import { JudgeProviderTypeSchema } from "../judge/judge-config.schema.js";
import { ModelIntentPacketSchema } from "../intent/intent-packet.schema.js";

function issueSummary(error: { issues: unknown[] }): Array<Record<string, unknown>> {
  return error.issues.map((rawIssue) => {
    const issue = rawIssue as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of ["code", "path", "message", "expected", "values"] as const) {
      if (issue[key] !== undefined) out[key] = issue[key];
    }
    return out;
  });
}

describe("zod 4 schema compatibility pins", () => {
  it("keeps the packet input contract: omitted arrays default, unknown packet keys are stripped, and output remains composed from model fields", () => {
    const parsed = ModelIntentPacketSchema.parse({
      intentType: "send_message",
      privateMotiveSummary: "I want to answer before the room moves on.",
      operatorOnlyUnknownKey: "not part of the model packet",
    });

    expect(parsed.personTargets).toEqual([]);
    expect(parsed.emotionDrivers).toEqual([]);
    expect(parsed.motivationDrivers).toEqual([]);
    expect(parsed.memoryWrites).toEqual([]);
    expect("operatorOnlyUnknownKey" in parsed).toBe(false);
  });

  it("keeps record keys string-keyed after the v4 two-argument record migration", () => {
    expect(PersonaConfigSchema.shape.socialSensitivities.safeParse({ 1: 2, pulse: 3 }).success).toBe(true);
  });

  it("pins the finite-number behavior difference: infinities are malformed input in zod 4", () => {
    for (const value of [Infinity, -Infinity]) {
      expect(PersonaConfigSchema.shape.baselineValence.safeParse(value).success).toBe(false);
    }
    expect(PersonaConfigSchema.shape.baselineValence.safeParse(0).success).toBe(true);
  });

  it("pins the safe-integer boundary difference for integer schema fields", () => {
    expect(CommittedEventSchema.shape.createdAt.safeParse(Number.MAX_SAFE_INTEGER).success).toBe(true);
    expect(CommittedEventSchema.shape.createdAt.safeParse(Number.MAX_SAFE_INTEGER + 1).success).toBe(false);
  });

  it("snapshots malformed required-input diagnostics under zod 4", () => {
    const result = ModelIntentPacketSchema.safeParse({ intentType: "send_message" });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(issueSummary(result.error)).toMatchInlineSnapshot(`
      [
        {
          "code": "invalid_type",
          "expected": "string",
          "message": "Invalid input: expected string, received undefined",
          "path": [
            "privateMotiveSummary",
          ],
        },
      ]
    `);
  });

  it("snapshots malformed enum diagnostics while preserving the offending config value", () => {
    const result = JudgeProviderTypeSchema.safeParse("deepseek");
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(issueSummary(result.error)).toMatchInlineSnapshot(`
      [
        {
          "code": "invalid_value",
          "message": "Invalid option: expected one of \"openai-compatible\"|\"rule\"|\"mock\", received \"deepseek\"",
          "path": [],
          "values": [
            "openai-compatible",
            "rule",
            "mock",
          ],
        },
      ]
    `);
  });
});
