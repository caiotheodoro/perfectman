import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NODE_FETCH_HEADERS_TIMEOUT_MS, longWaitFetch, resolveFetch } from "../sdk-transport.js";

/**
 * Node's built-in fetch fails a request whose headers take more than 300 s, whatever `timeoutMs` says. The decision-gate live run lost
 * three completions that way (experiments/decision-gate/DECISIONS.md, 2026-12-03). The 300 s wait itself is not repeated here; these
 * tests pin the two things the repair rests on: which fetch a timeout selects, and that the wait handed to that fetch is the one
 * its dispatcher enforces.
 */
describe("the fetch a request timeout selects", () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const delayMs = Number(new URL(req.url ?? "/", "http://x").searchParams.get("delay") ?? "0");
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ delayMs }));
      }, delayMs);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("an injected fetch is used as given, at any timeout", async () => {
    const injected = (async () => new Response("{}")) as typeof fetch;
    expect(await resolveFetch({ fetch: injected }, 10_000)).toBe(injected);
    expect(await resolveFetch({ fetch: injected }, 900_000)).toBe(injected);
  });

  it("at or under 300 s the built-in fetch is used unchanged; above it, a different fetch is", async () => {
    expect(await resolveFetch(undefined, 10_000)).toBe(globalThis.fetch);
    expect(await resolveFetch(undefined, NODE_FETCH_HEADERS_TIMEOUT_MS)).toBe(globalThis.fetch);
    const long = await resolveFetch(undefined, 900_000);
    expect(long).not.toBe(globalThis.fetch);
    expect(long).toBe(await longWaitFetch(900_000));
  });

  it("the long-wait fetch completes a request and returns a readable response", async () => {
    const long = await resolveFetch(undefined, 900_000);
    const response = await long(`${url}?delay=0`, { method: "POST", body: "{}" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ delayMs: 0 });
  });

  it("the wait handed to the long-wait fetch is the headers timeout its dispatcher enforces", async () => {
    // Headers arrive after 4 s. A fetch built to wait 500 ms must fail on the headers timeout; one built to wait 30 s must not.
    const short = await longWaitFetch(500);
    const failure = await short(`${url}?delay=4000`).then(
      () => undefined,
      (error: unknown) => error as Error & { cause?: { code?: string } },
    );
    expect(failure?.cause?.code).toBe("UND_ERR_HEADERS_TIMEOUT");

    const patient = await longWaitFetch(30_000);
    const response = await patient(`${url}?delay=4000`);
    expect(await response.json()).toEqual({ delayMs: 4000 });
  }, 20_000);
});
