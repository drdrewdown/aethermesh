import net from "node:net";
import type { MonitoredService, ServiceStatusKind } from "../../shared/types.ts";
import type { StoredService } from "../state.ts";

interface RuntimeServiceState {
  status: ServiceStatusKind;
  httpStatus: number | null;
  latencyMs: number | null;
  latencyHistory: number[];
  availability: number[];
  uptimePct: number | null;
  lastCheckTs: number | null;
  lastError: string | null;
}

const MAX_LATENCY_HISTORY = 20;
const MAX_AVAILABILITY = 24;
const CHECK_CONCURRENCY = 6;

function parseTcpTarget(raw: string): { host: string; port: number } | null {
  const s = raw.trim();
  try {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
      const u = new URL(s);
      const port =
        Number(u.port) ||
        (u.protocol === "https:" ? 443 : u.protocol === "http:" ? 80 : 0);
      if (!u.hostname || !port || port < 1 || port > 65535) return null;
      return { host: u.hostname, port };
    }
  } catch {
    return null;
  }
  const m = /^([a-zA-Z0-9._-]+):(\d{1,5})$/.exec(s);
  if (!m) return null;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: m[1], port };
}

function tcpConnectCheck(
  host: string,
  port: number,
  timeoutMs = 1500,
): Promise<{ ok: boolean; latencyMs: number | null; error: string | null }> {
  return new Promise((resolve) => {
    const start = performance.now();
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean, error: string | null) => {
      if (settled) return;
      settled = true;
      const ms = Math.round((performance.now() - start) * 10) / 10;
      socket.destroy();
      resolve({ ok, latencyMs: ok ? ms : null, error });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true, null));
    socket.once("timeout", () => finish(false, "TCP timeout"));
    socket.once("error", (err) => finish(false, err.message || "TCP error"));
    socket.connect(port, host);
  });
}

async function httpHealthCheck(targetUrl: string): Promise<{
  status: ServiceStatusKind;
  httpStatus: number | null;
  latencyMs: number | null;
  error: string | null;
}> {
  const start = performance.now();
  try {
    const opts = {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(2500),
      ...(targetUrl.toLowerCase().startsWith("https://")
        ? { tls: { rejectUnauthorized: false } }
        : {}),
    } as RequestInit;

    const res = await fetch(targetUrl, opts);
    const ms = Math.round((performance.now() - start) * 10) / 10;
    try {
      await res.body?.cancel();
    } catch {
      // ignore body cancel errors
    }
    if (res.status >= 500) {
      return {
        status: "degraded",
        httpStatus: res.status,
        latencyMs: ms,
        error: `HTTP ${res.status}`,
      };
    }
    return {
      status: "up",
      httpStatus: res.status,
      latencyMs: ms,
      error: null,
    };
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.name === "TimeoutError" || err.name === "AbortError"
          ? "Timeout"
          : err.message
        : String(err);
    return {
      status: "down",
      httpStatus: null,
      latencyMs: null,
      error: msg.slice(0, 120),
    };
  }
}

async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= items.length) break;
      await worker(items[i]);
    }
  });
  await Promise.all(runners);
}

export class ServiceHealthCollector {
  private states = new Map<string, RuntimeServiceState>();
  private inFlight = false;

  async checkAll(
    services: StoredService[],
  ): Promise<Array<{ service: StoredService; transition: "down" | "recovered" }>> {
    this.prune(new Set(services.map((s) => s.id)));
    if (this.inFlight) return [];
    const active = services.filter((s) => s.enabled);
    if (active.length === 0) return [];

    this.inFlight = true;
    const transitions: Array<{ service: StoredService; transition: "down" | "recovered" }> = [];
    try {
      await runPool(active, CHECK_CONCURRENCY, async (svc) => {
        const target = (svc.healthUrl || svc.url).trim();
        const prev = this.states.get(svc.id);
        const now = Date.now();

        let status: ServiceStatusKind;
        let httpStatus: number | null = null;
        let latencyMs: number | null = null;
        let error: string | null = null;

        if (svc.checkMode === "tcp" || target.startsWith("tcp://")) {
          const parsed = parseTcpTarget(target);
          if (!parsed) {
            status = "down";
            error = "Invalid host:port";
          } else {
            const res = await tcpConnectCheck(parsed.host, parsed.port);
            status = res.ok ? "up" : "down";
            latencyMs = res.latencyMs;
            error = res.error;
          }
        } else {
          const res = await httpHealthCheck(target);
          status = res.status;
          httpStatus = res.httpStatus;
          latencyMs = res.latencyMs;
          error = res.error;
        }

        const latencyHistory = [...(prev?.latencyHistory ?? [])];
        if (latencyMs !== null && Number.isFinite(latencyMs)) {
          latencyHistory.push(latencyMs);
          if (latencyHistory.length > MAX_LATENCY_HISTORY) latencyHistory.shift();
        }

        const availability = [...(prev?.availability ?? [])];
        availability.push(status === "up" || status === "degraded" ? 1 : 0);
        if (availability.length > MAX_AVAILABILITY) availability.shift();
        const upCount = availability.filter((v) => v === 1).length;
        const uptimePct = Math.round((upCount / availability.length) * 1000) / 10;

        this.states.set(svc.id, {
          status,
          httpStatus,
          latencyMs,
          latencyHistory,
          availability,
          uptimePct,
          lastCheckTs: now,
          lastError: error,
        });

        if (prev && prev.lastCheckTs !== null) {
          if (
            (prev.status === "up" || prev.status === "degraded") &&
            status === "down"
          ) {
            transitions.push({ service: svc, transition: "down" });
          } else if (
            prev.status === "down" &&
            (status === "up" || status === "degraded")
          ) {
            transitions.push({ service: svc, transition: "recovered" });
          }
        }
      });
    } finally {
      this.inFlight = false;
    }

    return transitions;
  }

  hydrate(
    stored: StoredService[],
    deviceNameMap: Map<string, string>,
  ): MonitoredService[] {
    this.prune(new Set(stored.map((s) => s.id)));
    return stored.map((s) => {
      const rt = this.states.get(s.id);
      return {
        id: s.id,
        name: s.name,
        category: s.category,
        deviceId: s.deviceId,
        deviceName: s.deviceId ? (deviceNameMap.get(s.deviceId) ?? null) : null,
        url: s.url,
        healthUrl: s.healthUrl,
        checkMode: s.checkMode,
        enabled: s.enabled,
        status: s.enabled ? (rt?.status ?? "unknown") : "unknown",
        httpStatus: rt?.httpStatus ?? null,
        latencyMs: rt?.latencyMs ?? null,
        latencyHistory: rt ? [...rt.latencyHistory] : [],
        uptimePct: rt?.uptimePct ?? null,
        lastCheckTs: rt?.lastCheckTs ?? null,
        lastError: rt?.lastError ?? null,
        createdAt: s.createdAt,
      };
    });
  }

  prune(activeIds: Set<string>): void {
    for (const key of this.states.keys()) {
      if (!activeIds.has(key)) this.states.delete(key);
    }
  }
}
