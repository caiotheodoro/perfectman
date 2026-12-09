/** Comparator arm composition for the prefreeze related-work head-to-head. */
import { execFileSync } from "node:child_process";
import { DECISION_VARIANTS, HOLD_ARMS, armOrder, holdRow, hashedSeed } from "../decision-gate/hold/arms-hold.mjs";
import { yokedRandom } from "../decision-gate/replication/arms-replication.mjs";

export { armOrder, holdRow, hashedSeed, yokedRandom };

const actWrap = DECISION_VARIANTS["always-act"].wrap();
const holdWrap = DECISION_VARIANTS["never-act"].wrap();

/** mask[pulse] = [speakerMayAct, holderMayAct]; agents = [speakerId, holderId]. */
export function maskArm(mask, agents) {
  if (!Array.isArray(mask) || !Array.isArray(agents) || agents.length !== 2) throw new Error("maskArm needs mask rows and two agents");
  return (s) => [s, {
    stepWrap: (r, snap) => {
      const index = agents.indexOf(snap.agentState.agentId);
      return mask[snap.pulseIndex]?.[index] ? actWrap(r) : holdWrap(r);
    },
  }];
}

const SPEECH = new Set(["message_sent", "reply_sent"]);
/** Visible speech as the selector may see it: actor id and public content only. */
export function visibleMessages(events = []) {
  return events
    .filter((e) => SPEECH.has(e.type))
    .map((e) => ({ name: e.actorId, text: String(e.payload?.content ?? "") }))
    .filter((m) => m.text.length > 0);
}

/** One sidecar call per pulse, made by the first agent stepped in that pulse; both agents read the same pick. */
export function selectorArm({ python, sidecar, request, timeoutMs, exec = execFileSync, onFallback }) {
  if (!python || !sidecar || !request) throw new Error("selectorArm needs python, sidecar and request");
  const fallbacks = [];
  const arm = (s) => {
    const picks = new Map();
    return [s, {
      stepWrap: (r, snap) => {
        if (!picks.has(snap.pulseIndex)) {
          const input = JSON.stringify({
            ...request,
            seed: s.seed + snap.pulseIndex,
            history: visibleMessages(snap.recentEventsWindow),
          });
          let picked = null;
          try {
            const out = exec(python, [sidecar], { input, encoding: "utf8", timeout: timeoutMs });
            const parsed = JSON.parse(String(out).trim().split("\n").filter(Boolean).at(-1) ?? "null");
            picked = typeof parsed?.picked === "string" ? parsed.picked : null;
          } catch {
            picked = null;
          }
          picks.set(snap.pulseIndex, picked);
          if (!request.participants.some((p) => p.name === picked)) {
            const rec = { pulseIndex: snap.pulseIndex, picked };
            fallbacks.push(rec);
            onFallback?.(rec);
          }
        }
        return picks.get(snap.pulseIndex) === snap.agentState.agentId ? actWrap(r) : holdWrap(r);
      },
    }];
  };
  arm.fallbacks = fallbacks;
  return arm;
}

export const H2H_ARM_NAMES = [
  "engine",
  "yoked-random",
  "sotopia-round-robin",
  "sotopia-random",
  "autogen-selector",
  "always-act",
  "never-act",
];

export function h2hOrder(arms, sceneId, rep) {
  const order = armOrder(arms.filter((a) => a !== "yoked-random"), sceneId, rep);
  if (!arms.includes("yoked-random")) return order;
  const at = order.indexOf("engine");
  return [...order.slice(0, at + 1), "yoked-random", ...order.slice(at + 1)];
}

export const H2H_STATIC_ARMS = {
  engine: HOLD_ARMS.engine,
  "always-act": HOLD_ARMS["always-act"],
  "never-act": HOLD_ARMS["never-act"],
};
