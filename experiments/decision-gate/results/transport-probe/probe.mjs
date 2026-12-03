// One request whose headers take 310 s, sent with timeoutMs 900000 through the repository's transport, and once through the built-in fetch.
// Run both servers first: python3 slow.py 18791 & python3 slow.py 18792 &   (after pnpm -r build)
const { generateOpenAiCompatibleIntent } = await import(new URL("../../../../packages/server/dist/llm/sdk-transport.js", import.meta.url).href);
const cfg = { providerType: "openai-compatible", modelName: "slow", baseUrl: "http://127.0.0.1:18791/v1", maxInputTokens: 100, maxOutputTokens: 10, temperature: 0, timeoutMs: 900_000, retryCount: 0 };
const prompt = { system: "s", user: "u", inputTokensEstimate: 2, purpose: "action_intent", version: "v", templateVersion: "t" };
const t = Date.now();
const repaired = generateOpenAiCompatibleIntent(cfg, prompt, t).then((r) => `repaired transport: content ${r.content} after ${((Date.now() - t) / 1000).toFixed(1)} s`, (e) => `repaired transport: ${e.name} ${e.message} after ${((Date.now() - t) / 1000).toFixed(1)} s`);
const c = new AbortController(); setTimeout(() => c.abort(), 900_000).unref();
const builtin = fetch("http://127.0.0.1:18792/v1/chat/completions", { method: "POST", body: "{}", signal: c.signal }).then((r) => `built-in fetch: status ${r.status} after ${((Date.now() - t) / 1000).toFixed(1)} s`, (e) => `built-in fetch: ${e.name} ${e.message} ${e.cause?.code} after ${((Date.now() - t) / 1000).toFixed(1)} s`);
console.log(await repaired); console.log(await builtin); process.exit(0);
