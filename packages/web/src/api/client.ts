/**
 * Thin fetch wrappers over the run server.
 *
 * Paths go through `apiUrl`, which is a no-op unless the interface is deployed
 * apart from the server it talks to. See `origin.ts`.
 */
import type {
  ApiError,
  CompileResponse,
  DraftStoryRequest,
  DraftStoryResponse,
  RunInputs,
  RunListEntry,
  RunStatus,
  StartRunRequest,
  StartRunResponse,
  UploadedFile,
  DirectorReplay,
} from "@perfectman/shared";
import { apiUrl } from "./origin.js";

type AccessKeyRequester = () => string | null | Promise<string | null>;

let accessKey: string | null = null;
let accessKeyRequester: AccessKeyRequester = defaultAccessKeyRequester;
let sessionEstablished = false;
let sessionPromise: Promise<void> | null = null;

/** Install the key in memory only. It is never appended to a URL or written to storage by this module. */
export function setAccessKey(key: string | null): void {
  accessKey = key && key.length > 0 ? key : null;
  sessionEstablished = false;
}

export function clearAccessKey(): void {
  setAccessKey(null);
}

/** Test and application-integration seam for replacing the browser prompt with real UI. */
export function setAccessKeyRequester(requester: AccessKeyRequester | null): void {
  accessKeyRequester = requester ?? defaultAccessKeyRequester;
}

/**
 * Fetch with the public-edge boundary applied. Bearer keys stay in headers;
 * the session cookie established for EventSource is included by credentials.
 */
export async function fetchApi(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (accessKey && !headers.has("authorization")) headers.set("authorization", `Bearer ${accessKey}`);
  const res = await fetch(apiUrl(path), { ...init, headers, credentials: "include" });
  if (res.status === 401 && retry) {
    sessionEstablished = false;
    await establishApiSession();
    return fetchApi(path, init, false);
  }
  return res;
}

/**
 * Mint the HttpOnly session cookie EventSource needs. Loopback development can
 * mint it without a key; a non-loopback deployment answers 401, at which point
 * the requester supplies the bearer key for this one exchange.
 */
export async function establishApiSession(): Promise<void> {
  if (sessionEstablished) return;
  sessionPromise ??= establishSession().finally(() => {
    sessionPromise = null;
  });
  return sessionPromise;
}

async function establishSession(): Promise<void> {
  const first = await postSession(accessKey);
  if (first.ok) {
    sessionEstablished = true;
    return;
  }
  if (first.status !== 401) throw await errorFromResponse(first, "/api/session");

  const requested = await accessKeyRequester();
  if (!requested) {
    throw new ApiRequestError(
      "The run server requires an access key.",
      401,
      "Enter the operator-provided server access key. It is sent as an Authorization header, never in the URL.",
    );
  }
  accessKey = requested;
  const second = await postSession(accessKey);
  if (second.status === 401) {
    accessKey = null;
    throw new ApiRequestError("The run server refused the access key.", 401);
  }
  if (!second.ok) throw await errorFromResponse(second, "/api/session");
  sessionEstablished = true;
}

async function postSession(key: string | null): Promise<Response> {
  const headers: Record<string, string> = {};
  if (key) headers["authorization"] = `Bearer ${key}`;
  return fetch(apiUrl("/api/session"), { method: "POST", headers, credentials: "include" });
}

function defaultAccessKeyRequester(): string | null {
  if (typeof window === "undefined" || typeof window.prompt !== "function") return null;
  return window.prompt(
    "This run server requires its operator-provided access key. The key is sent in an Authorization header, not in the URL.",
  );
}

async function errorFromResponse(res: Response, path: string): Promise<ApiRequestError> {
  let body: ApiError | null = null;
  try {
    body = await res.json() as ApiError;
  } catch {
    body = null;
  }
  return new ApiRequestError(
    body?.error?.message ?? `${res.status} ${res.statusText}`,
    res.status,
    body?.error?.hint ?? `The session request to ${path} failed.`,
  );
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetchApi(path, init ?? {});
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!res.ok) {
    const message = (body as ApiError | null)?.error?.message ?? `${res.status} ${res.statusText}`;
    const hint = (body as ApiError | null)?.error?.hint;
    throw new ApiRequestError(message, res.status, hint);
  }
  // A static host with no run server behind it answers every path with its
  // own index page: status 200, body HTML. That is not an answer, and handing
  // back null would crash whoever reads it.
  if (body === null && text.trim() !== "") {
    throw new ApiRequestError(
      `The server answered ${path} with something that is not JSON.`,
      res.status,
      "The interface is probably deployed apart from the run server: build it with VITE_API_BASE set to the server's URL.",
    );
  }
  return body as T;
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly hint?: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export function compile(inputs: RunInputs, llm?: StartRunRequest["llm"]): Promise<CompileResponse> {
  return json<CompileResponse>("/api/compile", {
    method: "POST",
    body: JSON.stringify({ inputs, llm }),
  });
}

/** Ask the model behind the pasted key to write a room from an idea. The key is used for this call only. */
export function draftStory(request: DraftStoryRequest): Promise<DraftStoryResponse> {
  return json<DraftStoryResponse>("/api/draft", { method: "POST", body: JSON.stringify(request) });
}

export function startRun(request: StartRunRequest): Promise<StartRunResponse> {
  return json<StartRunResponse>("/api/runs", { method: "POST", body: JSON.stringify(request) });
}

export function stopRun(runId: string): Promise<unknown> {
  return json(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
}

export function currentStatus(): Promise<RunStatus> {
  return json<RunStatus>("/api/runs/current");
}

export function listPresets(): Promise<{
  casts: Array<{ id: string; title: string; blurb: string; cast?: string; files: UploadedFile[] }>;
  scenes: Array<{ id: string; title: string; blurb: string; cast?: string; files: UploadedFile[] }>;
}> {
  return json("/api/presets");
}

export function listRuns(): Promise<{ runs: RunListEntry[] }> {
  return json<{ runs: RunListEntry[] }>("/api/runs");
}

/** The stored replay of a finished run: every pulse's states and thinking, not the live viewer fold. */
export function fetchReplay(runId: string): Promise<DirectorReplay> {
  return json<DirectorReplay>(`/api/runs/${encodeURIComponent(runId)}/replay`);
}
