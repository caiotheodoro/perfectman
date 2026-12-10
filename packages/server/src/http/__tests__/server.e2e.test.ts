/**
 * The HTTP surface, driven the way the browser drives it: real sockets, real
 * SSE, mock provider so it finishes in milliseconds.
 */
import { readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LiveEvent } from "@perfectman/shared";
import { createWebServer } from "../server.js";
import { AccessPolicy } from "../access-policy.js";

const FIXTURES = join(__dirname, "../../authoring/__tests__/fixtures");
type ApiErrorBody = { error: { message: string } };
type CompileApiBody = {
  ok: boolean;
  summary: {
    agents: Array<{ id: string }>;
    channels: unknown[];
    languages: Record<string, { language: string }>;
  };
  diagnostics: Array<{ level: string }>;
};
type RunStartBody = { runId: string; streamUrl: string };
type ReplayBody = { pulses: unknown[]; agentIds: string[] };
type RunListBody = { runs: Array<{ runId: string }> };
type CurrentRunBody = { state: string };


async function markdownInputs() {
  const persona = await readFile(join(FIXTURES, "iris.persona.md"), "utf8");
  const scenario = await readFile(join(FIXTURES, "dinner.scenario.md"), "utf8");
  return {
    kind: "markdown" as const,
    personas: [
      { filename: "iris.persona.md", text: persona },
      {
        filename: "dario.persona.md",
        text: persona
          .replace(/personaId: iris/g, "personaId: dario")
          .replace(/displayName: Íris/g, "displayName: Dario"),
      },
    ],
    scenario: { filename: "dinner.scenario.md", text: scenario },
  };
}

/** Reads an SSE stream to completion, returning the parsed events. */
async function readSse(url: string, until: (events: LiveEvent[]) => boolean): Promise<LiveEvent[]> {
  const response = await fetch(url);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("no stream body");
  const decoder = new TextDecoder();
  const events: LiveEvent[] = [];
  let buffer = "";

  while (!until(events)) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      for (const line of frame.split("\n")) {
        if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)) as LiveEvent);
      }
    }
  }
  await reader.cancel().catch(() => undefined);
  return events;
}

describe("web server", () => {
  const runsRoot = join(tmpdir(), `perfectman-http-${Date.now()}`);
  let base: string;
  let web: ReturnType<typeof createWebServer>;

  beforeAll(async () => {
    web = createWebServer({ runsRoot });
    const port = await web.listen(0);
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await web.close();
    await rm(runsRoot, { recursive: true, force: true });
  });

  it("answers a health check", async () => {
    const response = await fetch(`${base}/api/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("404s a stale stream URL instead of subscribing to a different run", async () => {
    const response = await fetch(`${base}/api/runs/not-current/stream`);
    expect(response.status).toBe(404);
    expect(web.controller.currentHub().clientCount).toBe(0);
  });

  it("drafts a room from an idea through whichever model the key belongs to, and says why when it cannot", async () => {
    const reply = { title: "Cabin", situation: "Snowed in.", people: [{ name: "Mick", goal: "Hide it." }, { name: "Darla", goal: "Find out." }] };
    let seenAuth = "";
    const upstream = createServer((req, res) => {
      seenAuth = String(req.headers.authorization);
      res.writeHead(seenAuth.endsWith("good") ? 200 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
    });
    await new Promise<void>((done) => upstream.listen(0, done));
    const port = (upstream.address() as { port: number }).port;
    const draft = (apiKey: string) => fetch(`${base}/api/draft`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idea: "two people hide a body in a cabin", llm: { providerType: "openai-compatible", baseUrl: `http://127.0.0.1:${port}/v1`, modelName: "m", apiKey } }),
    });
    try {
      const ok = await draft("good");
      expect(ok.status).toBe(200);
      expect((await ok.json() as { draft: unknown }).draft).toMatchObject({ title: "Cabin", people: [{ name: "Mick", role: "connector" }, { name: "Darla", role: "skeptic" }] });
      expect(seenAuth).toBe("Bearer good");
      const bad = await draft("bad");
      expect(bad.status).toBe(502);
      expect((await bad.json() as ApiErrorBody).error.message).toMatch(/refused the key/);
    } finally {
      await new Promise((done) => upstream.close(done));
    }
  });

  it("compiles markdown without starting anything", async () => {
    const response = await fetch(`${base}/api/compile`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inputs: await markdownInputs() }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as CompileApiBody;

    expect(body.ok).toBe(true);
    expect(body.summary.agents.map((a: { id: string }) => a.id).sort()).toEqual([
      "dario",
      "iris",
      "marcela",
    ]);
    expect(body.summary.channels).toHaveLength(2);
    // The preview shows the detected language with its provenance.
    expect(body.summary.languages["iris.persona.md"]).toMatchObject({ language: "pt-BR" });
    // Nothing was started.
    const status = await (await fetch(`${base}/api/runs/current`)).json() as CurrentRunBody;
    expect(status.state).toBe("idle");
  });

  it("reports compile errors as diagnostics, not a crash", async () => {
    const response = await fetch(`${base}/api/compile`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inputs: {
          kind: "markdown",
          personas: [],
          scenario: { filename: "broken.md", text: "---\nname: x\n---\n" },
        },
      }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as CompileApiBody;
    expect(body.ok).toBe(false);
    expect(body.diagnostics.some((d: { level: string }) => d.level === "error")).toBe(true);
  });

  it("runs a simulation end to end and streams it", async () => {
    const start = await fetch(`${base}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inputs: await markdownInputs(),
        llm: { providerType: "mock", modelName: "mock" },
        limits: { maxPulses: 5 },
      }),
    });
    expect(start.status).toBe(201);
    const { runId, streamUrl } = await start.json() as RunStartBody;
    expect(runId).toMatch(/^run_/);

    const events = await readSse(`${base}${streamUrl}`, (e) => e.some((x) => x.type === "stopped"));

    const hello = events.find((e) => e.type === "hello");
    expect(hello).toBeDefined();
    expect(events.filter((e) => e.type === "pulse").length).toBeGreaterThan(0);
    expect(events.some((e) => e.type === "stopped")).toBe(true);

    // The hub, rather than an early final-status update, determines when a
    // late stream may end. Read all the way to EOF without cancelling at stopped.
    await web.controller.completion();
    const late = await readSse(`${base}${streamUrl}`, () => false);
    expect(late.at(-1)?.type).toBe("stopped");

    // The replay the stopped frame points at actually resolves.
    const replay = await (await fetch(`${base}/api/runs/${runId}/replay`)).json() as ReplayBody;
    expect(replay.pulses).toHaveLength(5);
    expect(replay.agentIds.sort()).toEqual(["dario", "iris", "marcela"]);

    const runs = await (await fetch(`${base}/api/runs`)).json() as RunListBody;
    expect(runs.runs.some((r: { runId: string }) => r.runId === runId)).toBe(true);
  }, 60_000);

  it("refuses a second run while one is active, with the current status", async () => {
    const body = JSON.stringify({
      inputs: await markdownInputs(),
      llm: { providerType: "mock", modelName: "mock" },
      limits: { maxPulses: 100 },
    });
    const first = await fetch(`${base}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(first.status).toBe(201);
    const { runId } = await first.json() as Pick<RunStartBody, "runId">;

    const second = await fetch(`${base}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(second.status).toBe(409);
    expect((await second.json() as ApiErrorBody).error.message).toMatch(/already active/);

    const stop = await fetch(`${base}/api/runs/${runId}/stop`, { method: "POST" });
    expect(stop.status).toBe(202);
    await web.controller.completion();
  }, 60_000);

  it("404s an unknown run's replay rather than returning empty JSON", async () => {
    const response = await fetch(`${base}/api/runs/nope/replay`);
    expect(response.status).toBe(404);
  });

  it("422s inputs that do not compile, without starting a run", async () => {
    const response = await fetch(`${base}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inputs: { kind: "markdown", personas: [], scenario: { filename: "b.md", text: "---\n---\n" } },
        llm: { providerType: "mock" },
      }),
    });
    expect(response.status).toBe(422);
    expect(web.controller.getStatus().state).not.toBe("running");
  });

  it("404s an unknown API endpoint", async () => {
    const response = await fetch(`${base}/api/nonsense`);
    expect(response.status).toBe(404);
  });
});

async function guardedServer(policy: AccessPolicy): Promise<{
  base: string;
  runsRoot: string;
  web: ReturnType<typeof createWebServer>;
}> {
  const runsRoot = join(tmpdir(), `perfectman-guarded-http-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const web = createWebServer({ runsRoot, accessPolicy: policy });
  const port = await web.listen(0);
  return { base: `http://127.0.0.1:${port}`, runsRoot, web };
}

async function closeGuarded(guarded: Awaited<ReturnType<typeof guardedServer>>): Promise<void> {
  guarded.web.server.closeAllConnections();
  await guarded.web.close();
  await rm(guarded.runsRoot, { recursive: true, force: true });
}

async function artifactText(root: string): Promise<string> {
  const parts: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) parts.push(await readFile(path, "utf8"));
    }
  }
  await walk(root).catch(() => undefined);
  return parts.join("\n");
}

describe("web server public-edge boundary", () => {
  const accessKey = "server-test-access-key";
  const origin = "https://interface.example";
  const bearer = { authorization: `Bearer ${accessKey}` };
  const policy = () => new AccessPolicy({
    accessKey,
    allowedOrigins: [origin],
    allowLoopback: false,
    secureCookies: true,
  });

  it("uses exact origins rather than a wildcard, including on preflight", async () => {
    const guarded = await guardedServer(policy());
    try {
      const good = await fetch(`${guarded.base}/api/runs/current`, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "GET",
          "access-control-request-headers": "authorization,content-type",
        },
      });
      expect(good.status).toBe(204);
      expect(good.headers.get("access-control-allow-origin")).toBe(origin);
      expect(good.headers.get("access-control-allow-origin")).not.toBe("*");
      expect(good.headers.get("access-control-allow-credentials")).toBe("true");
      expect(good.headers.get("access-control-allow-headers")).toContain("authorization");

      const bad = await fetch(`${guarded.base}/api/runs/current`, {
        method: "OPTIONS",
        headers: { origin: "https://evil.example", "access-control-request-method": "GET" },
      });
      expect(bad.status).toBe(403);
      expect(bad.headers.get("access-control-allow-origin")).toBeNull();

      const badSimple = await fetch(`${guarded.base}/api/health`, { headers: { origin: "https://evil.example" } });
      expect(badSimple.status).toBe(403);
    } finally {
      await closeGuarded(guarded);
    }
  });

  it("refuses anonymous and wrongly authenticated API access, then rate-limits repeated failures", async () => {
    const guarded = await guardedServer(policy());
    try {
      const anonymous = await fetch(`${guarded.base}/api/runs/current`);
      expect(anonymous.status).toBe(401);
      expect(anonymous.headers.get("www-authenticate")).toContain("Bearer");

      let last = 0;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const response = await fetch(`${guarded.base}/api/runs/current`, {
          headers: { authorization: "Bearer wrong-key" },
        });
        last = response.status;
      }
      expect(last).toBe(429);
    } finally {
      await closeGuarded(guarded);
    }
  });

  it("fails closed off loopback when no access key is configured", async () => {
    const guarded = await guardedServer(new AccessPolicy({ allowLoopback: false }));
    try {
      const response = await fetch(`${guarded.base}/api/runs/current`);
      expect(response.status).toBe(403);
      expect((await response.json() as ApiErrorBody).error.message).toMatch(/no access key configured/);
    } finally {
      await closeGuarded(guarded);
    }
  });

  it("mints an HttpOnly session without putting the key in a URL, and accepts it for reads", async () => {
    const guarded = await guardedServer(policy());
    try {
      const session = await fetch(`${guarded.base}/api/session`, {
        method: "POST",
        headers: { ...bearer, origin },
      });
      expect(session.status).toBe(200);
      const cookie = session.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Secure");
      expect(cookie).toContain("SameSite=None");
      expect(cookie).not.toContain(accessKey);
      expect(session.url).not.toContain(accessKey);

      const cookieHeader = cookie.split(";")[0] ?? "";
      const current = await fetch(`${guarded.base}/api/runs/current`, { headers: { cookie: cookieHeader, origin } });
      expect(current.status).toBe(200);
      // EventSource relies on this same cookie path: an authenticated but stale
      // stream reaches route logic (404) instead of being stopped at the boundary.
      const stream = await fetch(`${guarded.base}/api/runs/not-current/stream`, { headers: { cookie: cookieHeader, origin } });
      expect(stream.status).toBe(404);
      // The cookie is an EventSource/read credential, not a CSRF-usable mutation
      // credential. Machine-costing POSTs still require the bearer key.
      const mutation = await fetch(`${guarded.base}/api/runs/not-current/stop`, {
        method: "POST",
        headers: { cookie: cookieHeader, origin },
      });
      expect(mutation.status).toBe(401);
    } finally {
      await closeGuarded(guarded);
    }
  });

  it("authorizes run start, stream, stop, replay and manifest without leaking either secret", async () => {
    const guarded = await guardedServer(policy());
    const providerKey = "provider-test-secret-never-artifacted";
    const abort = new AbortController();
    try {
      const start = await fetch(`${guarded.base}/api/runs`, {
        method: "POST",
        headers: { ...bearer, "content-type": "application/json", origin },
        body: JSON.stringify({
          inputs: await markdownInputs(),
          llm: { providerType: "mock", modelName: "mock", apiKey: providerKey },
          limits: { maxPulses: 1 },
        }),
      });
      expect(start.status).toBe(201);
      const { runId, streamUrl } = await start.json() as RunStartBody;
      expect(streamUrl).not.toContain(accessKey);
      expect(streamUrl).not.toContain(providerKey);

      const stream = await fetch(`${guarded.base}${streamUrl}`, { headers: bearer, signal: abort.signal });
      expect(stream.status).toBe(200);
      abort.abort();
      await guarded.web.controller.completion();

      const stop = await fetch(`${guarded.base}/api/runs/${runId}/stop`, { method: "POST", headers: bearer });
      expect(stop.status).toBe(202);
      const replay = await fetch(`${guarded.base}/api/runs/${runId}/replay`, { headers: bearer });
      expect(replay.status).toBe(200);
      const manifest = await fetch(`${guarded.base}/api/runs/${runId}/manifest`, { headers: bearer });
      expect(manifest.status).toBe(200);

      const artifacts = await artifactText(guarded.runsRoot);
      expect(artifacts).not.toContain(accessKey);
      expect(artifacts).not.toContain(providerKey);
    } finally {
      abort.abort();
      await closeGuarded(guarded);
    }
  }, 60_000);
});
