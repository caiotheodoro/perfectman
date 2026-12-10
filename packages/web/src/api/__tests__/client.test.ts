/**
 * A static host that has no run server behind it answers every path with its
 * own index page — status 200, body HTML. That must be an error with a hint,
 * not a null that crashes the first component to read it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError, clearAccessKey, listPresets, setAccessKeyRequester } from "../client.js";

function answer(body: string, type: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": type } });
}

describe("json requests", () => {
  afterEach(() => {
    clearAccessKey();
    setAccessKeyRequester(null);
    vi.unstubAllGlobals();
  });

  it("rejects an OK answer that is not JSON, and says what to check", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer("<!doctype html><html></html>", "text/html")));
    await expect(listPresets()).rejects.toMatchObject({
      name: "ApiRequestError",
      hint: expect.stringContaining("VITE_API_BASE"),
    });
  });

  it("passes a JSON answer through", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer('{"casts":[],"scenes":[]}', "application/json")));
    await expect(listPresets()).resolves.toEqual({ casts: [], scenes: [] });
  });

  it("still reports a server error by status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer('{"error":{"message":"down"}}', "application/json", 503)));
    await expect(listPresets()).rejects.toBeInstanceOf(ApiRequestError);
  });

  it("answers 401 by establishing a session, keeping the key in headers and out of URLs", async () => {
    const key = "browser-test-access-key";
    setAccessKeyRequester(() => key);
    const fetcher = vi.fn()
      // The original read, then the anonymous session probe.
      .mockResolvedValueOnce(answer('{"error":{"message":"Authentication is required"}}', "application/json", 401))
      .mockResolvedValueOnce(answer('{"error":{"message":"Authentication is required"}}', "application/json", 401))
      // The authenticated session exchange, then the retried read.
      .mockResolvedValueOnce(answer('{"ok":true}', "application/json"))
      .mockResolvedValueOnce(answer('{"casts":[],"scenes":[]}', "application/json"));
    vi.stubGlobal("fetch", fetcher);

    await expect(listPresets()).resolves.toEqual({ casts: [], scenes: [] });

    expect(fetcher).toHaveBeenCalledTimes(4);
    const urls = fetcher.mock.calls.map(([input]) => String(input));
    expect(urls.every((url) => !url.includes(key))).toBe(true);
    expect(urls.filter((url) => url.endsWith("/api/session"))).toHaveLength(2);

    const sessionInit = fetcher.mock.calls[2]?.[1] as RequestInit;
    expect((sessionInit.headers as Record<string, string>)["authorization"]).toBe(`Bearer ${key}`);
    expect(sessionInit.credentials).toBe("include");
    const retriedInit = fetcher.mock.calls[3]?.[1] as RequestInit;
    expect(new Headers(retriedInit.headers).get("authorization")).toBe(`Bearer ${key}`);
    expect(retriedInit.credentials).toBe("include");
  });

  it("does not retry forever when the server refuses the access key", async () => {
    setAccessKeyRequester(() => "refused-key");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer('{"error":{"message":"Authentication is required"}}', "application/json", 401)));
    await expect(listPresets()).rejects.toMatchObject({ status: 401, message: "The run server refused the access key." });
  });
});
