/**
 * Small fixed-window limiter for authentication failures. It is deliberately
 * not a general API quota: the access boundary is what authorizes machine-cost
 * work, while this only keeps online brute-force retries slow and bounded in
 * memory on the one long-lived server process.
 */
export type RateLimitResult =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfterSeconds: number };

export class FixedWindowRateLimiter {
  private readonly hits = new Map<string, { windowStart: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Rate limit must be a positive integer");
  }

  consume(key: string): RateLimitResult {
    const now = this.now();
    this.sweep(now);
    const current = this.hits.get(key);
    if (!current || now - current.windowStart >= this.windowMs) {
      this.hits.set(key, { windowStart: now, count: 1 });
      return { allowed: true, remaining: this.limit - 1 };
    }
    current.count += 1;
    if (current.count > this.limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((current.windowStart + this.windowMs - now) / 1000)),
      };
    }
    return { allowed: true, remaining: this.limit - current.count };
  }

  private sweep(now: number): void {
    // The map is ordinarily tiny. Sweeping on use keeps a hostile client from
    // retaining one entry per source key forever if the address space is large.
    for (const [key, hit] of this.hits) {
      if (now - hit.windowStart >= this.windowMs) this.hits.delete(key);
    }
  }
}
