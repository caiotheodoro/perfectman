#!/usr/bin/env node
/** Summarize the pre-freeze timing/output pilots in pilot/. Writes pilot/summary.json. */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const P = join(dirname(fileURLToPath(import.meta.url)), "pilot");
const rows = (name) => (existsSync(join(P, name)) ? readFileSync(join(P, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const calls = (name) => (existsSync(join(P, name)) ? readFileSync(join(P, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sum = (xs, f) => xs.reduce((a, x) => a + (f(x) ?? 0), 0);
function part(model, rowFile, callFile, note) {
  const rs = rows(rowFile);
  const cs = calls(callFile);
  let parseable = 0;
  let speechWithContent = 0;
  let speechWithoutContent = 0;
  for (const c of cs) {
    try {
      const o = JSON.parse(c.completion);
      parseable++;
      if (["send_message", "reply", "reply_to_message"].includes(o.intentType)) {
        if (typeof o.visibleContent === "string" && o.visibleContent.trim()) speechWithContent++;
        else speechWithoutContent++;
      }
    } catch {
      // counted below as parseable minus completions
    }
  }
  return {
    model,
    note,
    rows: rs.length,
    row: rs[0] ? { holderSpeech: rs[0].holderSpeech, speakerSpeech: rs[0].speakerSpeech, fallbacks: rs[0].fallbacks, holdPass: rs[0].holdPass } : null,
    completions: cs.length,
    parseable,
    speechWithContent,
    speechWithoutContent,
    promptTokens: sum(cs, (c) => c.usage?.prompt_tokens),
    completionTokens: sum(cs, (c) => c.usage?.completion_tokens),
    serverWallSeconds: sum(cs, (c) => c.wall_s),
    modelCpuSeconds: sum(cs, (c) => c.cpu_s),
  };
}
const doc = {
  cell: "hold_anxiety_renan_lara",
  arm: "always-act",
  replicate: 99,
  threadsPerServer: 2,
  outcomeUse: "cost and output viability only; the cell is excluded from the experiment-4 sampling frame",
  parts: [
    part("qwen2.5-0.5b-instruct-q4_k_m", "rows-qwen05.jsonl", "calls-qwen05.jsonl", "complete pilot row; rejected as scientifically inadequate because no parsed action carried visible content"),
    part("qwen2.5-1.5b-instruct-q4_k_m", "rows-qwen15.jsonl", "calls-qwen15.jsonl", "complete pilot row; registered model"),
    part("llama-3.2-1b-instruct-q4_k_m", "rows-llama1b.jsonl", "calls-llama1b.jsonl", "complete pilot row; registered model"),
    part("smollm2-1.7b-instruct-q4_k_m", "rows-smollm17.jsonl", "calls-smollm17-partial.jsonl", "stopped after one completion while comparing candidates; not a complete row and not a registered model"),
  ],
};
writeFileSync(join(P, "summary.json"), JSON.stringify(doc, null, 1) + "\n");
console.log(JSON.stringify(doc, null, 1));
