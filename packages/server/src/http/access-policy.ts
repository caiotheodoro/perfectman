/**
 * The public-edge access boundary.
 *
 * The server is deliberately convenient on loopback in development and
 * deliberately fail-closed everywhere else: with no access key configured, a
 * non-loopback API request is refused rather than anonymously starting machine
 * work or exposing run artifacts. Browser secrets travel only in an
 * `Authorization` header; a session cookie exists because `EventSource` cannot
 * set headers. Neither credential is ever placed in a URL.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export type AccessPolicyOptions = {
  /** Shared operator key. Missing means loopback-only unless loopback is open nowhere. */
  accessKey?: string;
  /** Exact cross-origin browser origins, scheme included. Same-origin never needs listing. */
  allowedOrigins?: string[];
  /** The deliberate development path. Production wiring sets this false. */
  allowLoopback?: boolean;
  sessionTtlMs?: number;
  secureCookies?: boolean;
};

export type AccessDecision =
  | { ok: true; principal: "loopback" | "bearer" | "session" }
  | { ok: false; status: 401 | 403; message: string; authenticate: boolean };

export type CorsDecision =
  | { ok: true; origin?: string }
  | { ok: false; origin: string };

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MIN_ACCESS_KEY_LENGTH = 16;
export const SESSION_COOKIE = "perfectman_session";

/** Development origins are exact strings, not loopback patterns or wildcards. */
const DEV_ORIGINS = ["http://localhost:5317", "http://127.0.0.1:5317"] as const;

export function accessPolicyFromEnv(env: NodeJS.ProcessEnv = process.env): AccessPolicy {
  const production = env["NODE_ENV"] === "production";
  const accessKey = emptyToUndefined(env["PERFECTMAN_ACCESS_KEY"]);
  if (accessKey && accessKey.length < MIN_ACCESS_KEY_LENGTH) {
    throw new Error("PERFECTMAN_ACCESS_KEY must be at least 16 characters");
  }
  return new AccessPolicy({
    ...(accessKey ? { accessKey } : {}),
    allowedOrigins: parseOrigins(env["PERFECTMAN_ALLOWED_ORIGINS"], production ? [] : DEV_ORIGINS),
    allowLoopback: parseBoolean(env["PERFECTMAN_ALLOW_LOOPBACK"], !production),
    secureCookies: parseBoolean(env["PERFECTMAN_SECURE_COOKIES"], production),
  });
}

export class AccessPolicy {
  private readonly configuredAccessKey?: string;
  readonly allowedOrigins: readonly string[];
  readonly allowLoopback: boolean;
  readonly sessionTtlMs: number;
  readonly secureCookies: boolean;
  private readonly sessions = new Map<string, number>();

  constructor(options: AccessPolicyOptions = {}) {
    if (options.accessKey !== undefined && options.accessKey.length < MIN_ACCESS_KEY_LENGTH) {
      throw new Error("accessKey must be at least 16 characters");
    }
    if (options.accessKey !== undefined) this.configuredAccessKey = options.accessKey;
    this.allowedOrigins = options.allowedOrigins ?? [];
    this.allowLoopback = options.allowLoopback ?? true;
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.secureCookies = options.secureCookies ?? false;
  }

  hasAccessKey(): boolean {
    return this.configuredAccessKey !== undefined;
  }

  corsDecision(req: IncomingMessage): CorsDecision {
    const origin = headerValue(req.headers["origin"]);
    if (!origin) return { ok: true };
    if (this.allowedOrigins.includes(origin) || isSameOrigin(req, origin)) return { ok: true, origin };
    return { ok: false, origin };
  }

  corsHeaders(req: IncomingMessage): Record<string, string> {
    const decision = this.corsDecision(req);
    const headers: Record<string, string> = {
      Vary: "Origin",
      "Access-Control-Allow-Headers": "content-type, authorization",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Max-Age": "600",
    };
    if (decision.ok && decision.origin) {
      headers["Access-Control-Allow-Origin"] = decision.origin;
      headers["Access-Control-Allow-Credentials"] = "true";
    }
    return headers;
  }

  authorize(req: IncomingMessage): AccessDecision {
    if (this.allowLoopback && isLoopbackRequest(req)) return { ok: true, principal: "loopback" };

    const bearer = bearerToken(req);
    if (bearer !== null && this.configuredAccessKey && secretEqual(bearer, this.configuredAccessKey)) {
      return { ok: true, principal: "bearer" };
    }

    const session = this.sessionToken(req);
    // The cookie exists only because EventSource cannot set headers. Restrict
    // it to safe read methods so a cross-site form cannot use it as a CSRF
    // credential for machine-costing mutations; those require the bearer key.
    if (session && this.validSession(session) && ["GET", "HEAD"].includes(req.method ?? "GET")) {
      return { ok: true, principal: "session" };
    }

    if (!this.configuredAccessKey) {
      return {
        ok: false,
        status: 403,
        message: "This server has no access key configured; non-loopback API access is refused",
        authenticate: false,
      };
    }
    return {
      ok: false,
      status: 401,
      message: "Authentication is required",
      authenticate: true,
    };
  }

  /** A session is minted only after the request independently passes the boundary. */
  mintSession(req: IncomingMessage): { token: string; cookie: string } {
    this.sweepSessions();
    const token = randomBytes(32).toString("base64url");
    this.sessions.set(token, Date.now() + this.sessionTtlMs);
    const crossSite = this.isCrossSiteBrowserRequest(req);
    const parts = [
      `${SESSION_COOKIE}=${token}`,
      "HttpOnly",
      "Path=/",
      `Max-Age=${Math.floor(this.sessionTtlMs / 1000)}`,
      `SameSite=${crossSite ? "None" : "Lax"}`,
    ];
    // SameSite=None is only meaningful with Secure. Local loopback development is
    // exempt because it does not depend on the cookie in the first place.
    if (this.secureCookies || crossSite) parts.push("Secure");
    return { token, cookie: parts.join("; ") };
  }

  validSession(token: string): boolean {
    this.sweepSessions();
    const expiry = this.sessions.get(token);
    return expiry !== undefined && expiry > Date.now();
  }

  sessionToken(req: IncomingMessage): string | null {
    const cookie = headerValue(req.headers["cookie"]);
    if (!cookie) return null;
    for (const part of cookie.split(";")) {
      const [name, ...rest] = part.trim().split("=");
      if (name === SESSION_COOKIE) return rest.join("=") || null;
    }
    return null;
  }

  private isCrossSiteBrowserRequest(req: IncomingMessage): boolean {
    const origin = headerValue(req.headers["origin"]);
    return Boolean(origin && !isSameOrigin(req, origin));
  }

  private sweepSessions(): void {
    const now = Date.now();
    for (const [token, expiry] of this.sessions) {
      if (expiry <= now) this.sessions.delete(token);
    }
  }
}

export function isLoopbackRequest(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? "";
  return address === "::1" || address === "127.0.0.1" || address.startsWith("::ffff:127.");
}

function isSameOrigin(req: IncomingMessage, origin: string): boolean {
  try {
    const parsed = new URL(origin);
    const hostMatches = parsed.host.toLowerCase() === headerValue(req.headers.host)?.toLowerCase();
    const forwarded = headerValue(req.headers["x-forwarded-proto"])?.split(",")[0]?.trim().toLowerCase();
    const scheme = forwarded || ((req.socket as { encrypted?: boolean }).encrypted ? "https" : "http");
    return hostMatches && parsed.protocol === `${scheme}:`;
  } catch {
    return false;
  }
}

function bearerToken(req: IncomingMessage): string | null {
  const value = headerValue(req.headers.authorization);
  if (!value) return null;
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match?.[1] ?? null;
}

function secretEqual(given: string, expected: string): boolean {
  // Hash first so comparison length does not depend on the candidate's length.
  const a = createHash("sha256").update(given, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseOrigins(raw: string | undefined, fallback: readonly string[]): string[] {
  if (!raw) return [...fallback];
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      // Normalizing through URL catches missing schemes early. Reject paths,
      // credentials and query strings rather than silently widening what the
      // operator wrote: this list is meant to contain serialized origins only.
      const parsed = new URL(origin);
      const serialized = origin.endsWith("/") ? origin.slice(0, -1) : origin;
      if (parsed.origin !== serialized) throw new Error(`Invalid exact origin in PERFECTMAN_ALLOWED_ORIGINS: ${origin}`);
      return parsed.origin;
    });
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === "") return fallback;
  if (["1", "true", "yes"].includes(raw.toLowerCase())) return true;
  if (["0", "false", "no"].includes(raw.toLowerCase())) return false;
  throw new Error(`Expected a boolean environment value, got ${JSON.stringify(raw)}`);
}

function emptyToUndefined(value: string | undefined): string | undefined {
  return value && value.length > 0 ? value : undefined;
}
