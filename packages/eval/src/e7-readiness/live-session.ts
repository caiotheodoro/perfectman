import type { E7FetchRecorder } from "./ledgers.js";
import { E7HttpLedgerCoordinator } from "./ledgers.js";
import { spawnPinnedE7Server, validatePinnedE7Props, type E7ServerHandle } from "./live-server.js";

/**
 * Integrated live-transport session machinery. It deliberately does not run a
 * measurement row. It exists so a future throwaway transport smoke or frozen
 * runner cannot use the pinned server while leaving startup, per-row /props,
 * inference, or final /props traffic outside one run-level HTTP ledger. Every
 * fetch in this session is created by the same coordinator; the base fetch is
 * explicit and there is no unrecorded global fallback.
 */
export class E7LiveTransportSession {
  private constructor(
    readonly coordinator: E7HttpLedgerCoordinator,
    readonly server: E7ServerHandle,
    readonly baseUrl: string,
    readonly repoRoot: string,
  ) {}

  static async start(args: {
    repoRoot: string;
    port: number;
    ggufPath: string;
    ggufSha256: string;
    modelId: string;
    logPath: string;
    python?: string;
    timeoutMs?: number;
    /** Explicit transport implementation; pass globalThis.fetch deliberately if loopback fetch is intended. */
    baseFetch: typeof fetch;
  }): Promise<E7LiveTransportSession> {
    const coordinator = new E7HttpLedgerCoordinator(args.baseFetch);
    const startup = coordinator.recorder({ rowKey: "run-startup" });
    const server = await spawnPinnedE7Server({
      repoRoot: args.repoRoot,
      port: args.port,
      ggufPath: args.ggufPath,
      ggufSha256: args.ggufSha256,
      modelId: args.modelId,
      logPath: args.logPath,
      ...(args.python ? { python: args.python } : {}),
      ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      controlFetch: startup.fetch,
    });
    return new E7LiveTransportSession(coordinator, server, `http://127.0.0.1:${args.port}`, args.repoRoot);
  }

  /** Create the row recorder and perform the mandatory immediately-before-row /props through that same row ledger. */
  async beginRow(args: { rowKey: string; consultKey?: string }): Promise<{ recorder: E7FetchRecorder; props: unknown }> {
    const recorder = this.coordinator.recorder({ rowKey: args.rowKey, ...(args.consultKey ? { consultKey: args.consultKey } : {}) });
    const response = await recorder.fetch(`${this.baseUrl}/props`);
    if (!response.ok) throw new Error(`pre-row /props failed with HTTP ${response.status}`);
    const props = await response.json();
    validatePinnedE7Props(props, this.repoRoot);
    return { recorder, props };
  }

  /** Mandatory after-final-row /props, also inside the same run-level sequence. */
  async finishAfterFinalRow(): Promise<unknown> {
    const recorder = this.coordinator.recorder({ rowKey: "run-final" });
    const response = await recorder.fetch(`${this.baseUrl}/props`);
    if (!response.ok) throw new Error(`final /props failed with HTTP ${response.status}`);
    const props = await response.json();
    validatePinnedE7Props(props, this.repoRoot);
    return props;
  }

  async stop(): Promise<void> {
    await this.server.stop();
  }
}
