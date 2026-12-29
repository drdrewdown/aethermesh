import { reverse as dnsReverse } from "node:dns/promises";
import type {
  TraceVantage,
  TrippyHop,
  TrippyTraceResult,
} from "../../shared/types.ts";

export function validateTraceTarget(raw: string): string | null {
  const s = raw.trim();
  if (!s || s.startsWith("-")) return null;
  if (!/^[a-zA-Z0-9._:-]{1,253}$/.test(s)) return null;
  return s;
}

export function validateSshTarget(raw: string): string | null {
  const s = raw.trim();
  if (!s || s.startsWith("-")) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._@:-]{0,127}$/.test(s)) return null;
  return s;
}

export function validateTripPath(raw: string | null | undefined): string | null {
  const s = (raw ?? "trip").trim();
  if (!s) return "trip";
  if (s.startsWith("-")) return null;
  if (!/^[a-zA-Z0-9/_.-]{1,128}$/.test(s)) return null;
  return s;
}

function numOrNull(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }
  return null;
}

export interface TrippyParseMeta {
  vantageId: string;
  vantageLabel: string;
  target: string;
  protocol: "icmp" | "udp" | "tcp";
  cycles: number;
  durationMs: number;
}

export function parseTrippyJson(rawJson: string, meta: TrippyParseMeta): TrippyTraceResult {
  const idx = rawJson.indexOf("{");
  if (idx === -1) {
    return {
      ok: false,
      vantageId: meta.vantageId,
      vantageLabel: meta.vantageLabel,
      target: meta.target,
      resolvedIp: null,
      protocol: meta.protocol,
      cycles: meta.cycles,
      durationMs: meta.durationMs,
      hops: [],
      worstJumpTtl: null,
      maxAvgMs: 1,
      error: "No JSON object found in trippy output",
    };
  }

  let parsed: {
    info?: { target?: { ip?: string; hostname?: string } };
    hops?: Array<{
      ttl?: number;
      hosts?: Array<{ ip?: string; hostname?: string }>;
      loss_pct?: string | number;
      sent?: number;
      recv?: number;
      last?: string | number;
      avg?: string | number;
      best?: string | number;
      worst?: string | number;
      stddev?: string | number;
      jitter?: string | number;
    }>;
  };

  try {
    parsed = JSON.parse(rawJson.slice(idx));
  } catch (err) {
    return {
      ok: false,
      vantageId: meta.vantageId,
      vantageLabel: meta.vantageLabel,
      target: meta.target,
      resolvedIp: null,
      protocol: meta.protocol,
      cycles: meta.cycles,
      durationMs: meta.durationMs,
      hops: [],
      worstJumpTtl: null,
      maxAvgMs: 1,
      error: err instanceof Error ? err.message : "Failed to parse trippy JSON",
    };
  }

  const resolvedIp = parsed.info?.target?.ip ?? null;
  const rawHops = Array.isArray(parsed.hops) ? parsed.hops : [];
  let prevAvg: number | null = null;
  let worstJumpTtl: number | null = null;
  let worstJumpVal = 0;
  let maxAvgMs = 1;

  const hops: TrippyHop[] = rawHops.map((h) => {
    const ttl = Number(h.ttl ?? 0);
    const sent = Number(h.sent ?? 0);
    const recv = Number(h.recv ?? 0);
    const lossPct = numOrNull(h.loss_pct) ?? (sent > 0 ? Math.round(((sent - recv) / sent) * 10000) / 100 : 100);
    const hosts = Array.isArray(h.hosts)
      ? h.hosts
          .filter((x) => x && typeof x.ip === "string" && x.ip.length > 0)
          .map((x) => ({
            ip: x.ip as string,
            hostname:
              typeof x.hostname === "string" && x.hostname && x.hostname !== x.ip
                ? x.hostname
                : null,
          }))
      : [];

    const hasReplies = recv > 0;
    const lastMs = hasReplies ? numOrNull(h.last) : null;
    const avgMs = hasReplies ? numOrNull(h.avg) : null;
    const bestMs = hasReplies ? numOrNull(h.best) : null;
    const worstMs = hasReplies ? numOrNull(h.worst) : null;
    const jitterMs = hasReplies ? numOrNull(h.jitter) : null;
    const stddevMs = hasReplies ? numOrNull(h.stddev) : null;

    let deltaFromPrevMs: number | null = null;
    if (avgMs !== null) {
      if (avgMs > maxAvgMs) maxAvgMs = avgMs;
      if (prevAvg !== null) {
        deltaFromPrevMs = Math.round((avgMs - prevAvg) * 100) / 100;
        if (deltaFromPrevMs >= 3 && deltaFromPrevMs > worstJumpVal) {
          worstJumpVal = deltaFromPrevMs;
          worstJumpTtl = ttl;
        }
      }
      prevAvg = avgMs;
    }

    return {
      ttl,
      hosts,
      sent,
      recv,
      lossPct,
      lastMs,
      avgMs,
      bestMs,
      worstMs,
      jitterMs,
      stddevMs,
      deltaFromPrevMs,
    };
  });

  return {
    ok: true,
    vantageId: meta.vantageId,
    vantageLabel: meta.vantageLabel,
    target: meta.target,
    resolvedIp,
    protocol: meta.protocol,
    cycles: meta.cycles,
    durationMs: meta.durationMs,
    hops,
    worstJumpTtl,
    maxAvgMs,
  };
}

async function execWithTimeout(
  cmd: string[],
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited.catch(() => 1),
  ]);
  clearTimeout(timer);
  if (timedOut) {
    return { code: 124, stdout, stderr: `Timed out after ${Math.round(timeoutMs / 1000)}s` };
  }
  return { code, stdout, stderr };
}

export async function runTrippyTrace(
  vantage: TraceVantage,
  req: { target: string; protocol: "icmp" | "udp" | "tcp"; cycles: number },
): Promise<TrippyTraceResult> {
  const startedAt = Date.now();
  const target = validateTraceTarget(req.target);
  const cycles = Math.max(1, Math.min(10, Math.round(req.cycles || 4)));
  const protocol = req.protocol === "udp" || req.protocol === "tcp" ? req.protocol : "icmp";
  const protoFlag = `--${protocol}`;

  const fail = (error: string): TrippyTraceResult => ({
    ok: false,
    vantageId: vantage.id,
    vantageLabel: vantage.label,
    target: req.target.trim(),
    resolvedIp: null,
    protocol,
    cycles,
    durationMs: Date.now() - startedAt,
    hops: [],
    worstJumpTtl: null,
    maxAvgMs: 1,
    error,
  });

  if (!target) return fail("Invalid target hostname or IP address");

  const tripBin = validateTripPath(vantage.tripPath);
  if (!tripBin) return fail("Invalid trip binary path");

  if (vantage.kind === "local") {
    const baseArgs = [
      tripBin,
      "-m",
      "json",
      "-C",
      String(cycles),
      "-i",
      "200ms",
      "-g",
      "100ms",
      protoFlag,
      target,
    ];
    let res = await execWithTimeout(baseArgs, 15_000);
    if (res.code !== 0 && /privilege|permission|eperm|cap_net_raw|socket/i.test(res.stderr)) {
      res = await execWithTimeout([tripBin, "-u", ...baseArgs.slice(1)], 15_000);
    }
    if (res.code !== 0 && !res.stdout.includes("{")) {
      return fail(res.stderr.trim() || `trip exited with code ${res.code}`);
    }
    return parseTrippyJson(res.stdout, {
      vantageId: vantage.id,
      vantageLabel: vantage.label,
      target,
      protocol,
      cycles,
      durationMs: Date.now() - startedAt,
    });
  }

  const sshTarget = validateSshTarget(vantage.sshTarget ?? "");
  if (!sshTarget) return fail("Invalid SSH target configured for vantage");

  const remoteCmd = `${tripBin} -m json -C ${cycles} -i 200ms -g 100ms ${protoFlag} ${target}`;
  const sshArgs = [
    "ssh",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=6",
    "-o",
    "StrictHostKeyChecking=accept-new",
    ...(vantage.sshPort ? ["-p", String(vantage.sshPort)] : []),
    sshTarget,
    remoteCmd,
  ];
  const res = await execWithTimeout(sshArgs, 18_000);
  if (res.code !== 0 && !res.stdout.includes("{")) {
    return fail(res.stderr.trim() || `SSH/trip exited with code ${res.code}`);
  }
  return parseTrippyJson(res.stdout, {
    vantageId: vantage.id,
    vantageLabel: vantage.label,
    target,
    protocol,
    cycles,
    durationMs: Date.now() - startedAt,
  });
}

export async function testTraceVantage(
  vantage: TraceVantage,
): Promise<{ ok: boolean; version: string | null; error?: string }> {
  const tripBin = validateTripPath(vantage.tripPath);
  if (!tripBin) return { ok: false, version: null, error: "Invalid trip binary path" };

  if (vantage.kind === "local") {
    const res = await execWithTimeout([tripBin, "--version"], 6_000);
    if (res.code !== 0) {
      return { ok: false, version: null, error: res.stderr.trim() || `Exit ${res.code}` };
    }
    return { ok: true, version: res.stdout.trim().split("\n")[0] || "trip" };
  }

  const sshTarget = validateSshTarget(vantage.sshTarget ?? "");
  if (!sshTarget) return { ok: false, version: null, error: "Invalid SSH target" };

  const sshArgs = [
    "ssh",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=5",
    "-o",
    "StrictHostKeyChecking=accept-new",
    ...(vantage.sshPort ? ["-p", String(vantage.sshPort)] : []),
    sshTarget,
    `${tripBin} --version`,
  ];
  const res = await execWithTimeout(sshArgs, 8_000);
  if (res.code !== 0) {
    return { ok: false, version: null, error: res.stderr.trim() || `Exit ${res.code}` };
  }
  return { ok: true, version: res.stdout.trim().split("\n")[0] || "trip" };
}

export function buildDemoTrace(
  vantage: TraceVantage,
  req: { target: string; protocol: "icmp" | "udp" | "tcp"; cycles: number },
): TrippyTraceResult {
  const cycles = Math.max(1, Math.min(10, Math.round(req.cycles || 4)));
  const hops: TrippyHop[] = [
    {
      ttl: 1,
      hosts: [{ ip: "10.42.0.1", hostname: "gateway.demo.local" }],
      sent: cycles,
      recv: cycles,
      lossPct: 0,
      lastMs: 0.8,
      avgMs: 0.75,
      bestMs: 0.6,
      worstMs: 0.9,
      jitterMs: 0.2,
      stddevMs: 0.1,
      deltaFromPrevMs: null,
    },
    {
      ttl: 2,
      hosts: [{ ip: "198.51.100.1", hostname: "edge-01.isp.demo" }],
      sent: cycles,
      recv: cycles,
      lossPct: 0,
      lastMs: 9.4,
      avgMs: 9.1,
      bestMs: 8.6,
      worstMs: 9.9,
      jitterMs: 0.7,
      stddevMs: 0.4,
      deltaFromPrevMs: 8.35,
    },
    {
      ttl: 3,
      hosts: [{ ip: "198.51.100.14", hostname: "core-02.isp.demo" }],
      sent: cycles,
      recv: cycles,
      lossPct: 0,
      lastMs: 14.2,
      avgMs: 13.8,
      bestMs: 12.9,
      worstMs: 14.9,
      jitterMs: 1.1,
      stddevMs: 0.6,
      deltaFromPrevMs: 4.7,
    },
    {
      ttl: 4,
      hosts: [],
      sent: cycles,
      recv: 0,
      lossPct: 100,
      lastMs: null,
      avgMs: null,
      bestMs: null,
      worstMs: null,
      jitterMs: null,
      stddevMs: null,
      deltaFromPrevMs: null,
    },
    {
      ttl: 5,
      hosts: [{ ip: "203.0.113.10", hostname: "ix-peer.demo" }],
      sent: cycles,
      recv: cycles,
      lossPct: 0,
      lastMs: 18.6,
      avgMs: 18.2,
      bestMs: 17.5,
      worstMs: 19.3,
      jitterMs: 0.8,
      stddevMs: 0.5,
      deltaFromPrevMs: 4.4,
    },
    {
      ttl: 6,
      hosts: [{ ip: "203.0.113.42", hostname: "target.demo" }],
      sent: cycles,
      recv: cycles,
      lossPct: 0,
      lastMs: 20.1,
      avgMs: 19.8,
      bestMs: 19.2,
      worstMs: 20.7,
      jitterMs: 0.5,
      stddevMs: 0.4,
      deltaFromPrevMs: 1.6,
    },
  ];
  return {
    ok: true,
    vantageId: vantage.id,
    vantageLabel: vantage.kind === "local" ? "AETHERMESH-HOST" : vantage.label,
    target: req.target,
    resolvedIp: "203.0.113.42",
    protocol: req.protocol,
    cycles,
    durationMs: 420,
    hops,
    worstJumpTtl: 2,
    maxAvgMs: 19.8,
  };
}

// ── Real-Time Streaming Mode (`trip -m stream`) ─────────────

export type ParsedStreamLine =
  | { kind: "header"; hostname: string; ip: string }
  | {
      kind: "hop";
      ttl: number;
      ips: string[];
      lossPct: number;
      sent: number;
      recv: number;
      lastMs: number | null;
      bestMs: number | null;
      worstMs: number | null;
      avgMs: number | null;
      stddevMs: number | null;
    };

export function parseTrippyStreamLine(rawLine: string): ParsedStreamLine | null {
  const line = rawLine.trim();
  if (!line) return null;

  const hdr = /^Tracing to\s+(\S+)\s+\(([^)]+)\)/i.exec(line);
  if (hdr) {
    return { kind: "header", hostname: hdr[1], ip: hdr[2] };
  }

  if (!line.startsWith("ttl=")) return null;
  const ttlM = /\bttl=(\d+)/.exec(line);
  const addrsM = /\baddrs=(.*?)\s+exts=/.exec(line);
  const lossM = /\bloss_pct=([\d.]+)/.exec(line);
  const sentM = /\bsent=(\d+)/.exec(line);
  const recvM = /\brecv=(\d+)/.exec(line);
  const lastM = /\blast=([\d.]+)/.exec(line);
  const bestM = /\bbest=([\d.]+)/.exec(line);
  const worstM = /\bworst=([\d.]+)/.exec(line);
  const avgM = /\bavg=([\d.]+)/.exec(line);
  const stdM = /\bstddev=([\d.]+)/.exec(line);
  if (!ttlM || !sentM || !recvM) return null;

  const sent = Number(sentM[1]);
  const recv = Number(recvM[1]);
  const hasReplies = recv > 0;
  const ips = addrsM
    ? addrsM[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  return {
    kind: "hop",
    ttl: Number(ttlM[1]),
    ips,
    lossPct: lossM ? numOrNull(lossM[1]) ?? 0 : sent > 0 ? Math.round(((sent - recv) / sent) * 1000) / 10 : 100,
    sent,
    recv,
    lastMs: hasReplies && lastM ? numOrNull(lastM[1]) : null,
    bestMs: hasReplies && bestM ? numOrNull(bestM[1]) : null,
    worstMs: hasReplies && worstM ? numOrNull(worstM[1]) : null,
    avgMs: hasReplies && avgM ? numOrNull(avgM[1]) : null,
    stddevMs: hasReplies && stdM ? numOrNull(stdM[1]) : null,
  };
}

interface StreamHopEntry {
  ttl: number;
  ips: string[];
  sent: number;
  recv: number;
  lossPct: number;
  lastMs: number | null;
  avgMs: number | null;
  bestMs: number | null;
  worstMs: number | null;
  stddevMs: number | null;
  lastHistory: number[];
}

const STREAM_HISTORY_LEN = 20;
const PTR_CACHE_LIMIT = 512;
const ptrCache = new Map<string, string | null>();
const ptrInFlight = new Set<string>();

function computeJitterFromHistory(history: readonly number[]): number | null {
  if (history.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < history.length; i++) {
    sum += Math.abs(history[i] - history[i - 1]);
  }
  return Math.round((sum / (history.length - 1)) * 100) / 100;
}

function resolvePtrCached(ip: string, onResolved: () => void): void {
  if (ptrCache.has(ip) || ptrInFlight.has(ip)) return;
  if (!/^[0-9a-fA-F.:]+$/.test(ip)) return;
  ptrInFlight.add(ip);

  const timeout = new Promise<string[]>((resolve) =>
    setTimeout(() => resolve([]), 1000),
  );
  void Promise.race([dnsReverse(ip).catch(() => []), timeout])
    .then((names) => {
      const host = names[0] && names[0] !== ip ? names[0] : null;
      if (ptrCache.size >= PTR_CACHE_LIMIT) {
        const firstKey = ptrCache.keys().next().value;
        if (firstKey !== undefined) ptrCache.delete(firstKey);
      }
      ptrCache.set(ip, host);
      if (host) onResolved();
    })
    .finally(() => {
      ptrInFlight.delete(ip);
    });
}

export class StreamVantageAccumulator {
  private hops = new Map<number, StreamHopEntry>();
  private resolvedIp: string | null = null;
  private startedAt: number;

  constructor(
    private meta: {
      vantageId: string;
      vantageLabel: string;
      target: string;
      protocol: "icmp" | "udp" | "tcp";
    },
    private hostnameLookup: (ip: string) => string | null = (ip) => ptrCache.get(ip) ?? null,
    startedAt?: number,
  ) {
    this.startedAt = startedAt ?? Date.now();
  }

  applyLine(parsed: ParsedStreamLine): string[] {
    if (parsed.kind === "header") {
      this.resolvedIp = parsed.ip;
      return [];
    }

    const prev = this.hops.get(parsed.ttl);
    const lastHistory = prev ? [...prev.lastHistory] : [];
    const shouldAppend =
      parsed.lastMs !== null && (!prev || parsed.sent > prev.sent);
    if (shouldAppend && parsed.lastMs !== null) {
      lastHistory.push(parsed.lastMs);
      if (lastHistory.length > STREAM_HISTORY_LEN) lastHistory.shift();
    }

    const newIps = parsed.ips.filter((ip) => !prev?.ips.includes(ip));
    this.hops.set(parsed.ttl, {
      ttl: parsed.ttl,
      ips: parsed.ips.length > 0 ? parsed.ips : prev?.ips ?? [],
      sent: parsed.sent,
      recv: parsed.recv,
      lossPct: parsed.lossPct,
      lastMs: parsed.lastMs,
      avgMs: parsed.avgMs,
      bestMs: parsed.bestMs,
      worstMs: parsed.worstMs,
      stddevMs: parsed.stddevMs,
      lastHistory,
    });
    return newIps;
  }

  hasHops(): boolean {
    return this.hops.size > 0;
  }

  buildSnapshot(): TrippyTraceResult {
    const ordered = Array.from(this.hops.values()).sort((a, b) => a.ttl - b.ttl);
    let prevAvg: number | null = null;
    let worstJumpTtl: number | null = null;
    let worstJumpVal = 0;
    let maxAvgMs = 1;
    let rounds = 0;

    const hops: TrippyHop[] = ordered.map((h) => {
      if (h.sent > rounds) rounds = h.sent;
      let deltaFromPrevMs: number | null = null;
      if (h.avgMs !== null) {
        if (h.avgMs > maxAvgMs) maxAvgMs = h.avgMs;
        if (prevAvg !== null) {
          deltaFromPrevMs = Math.round((h.avgMs - prevAvg) * 100) / 100;
          if (deltaFromPrevMs >= 3 && deltaFromPrevMs > worstJumpVal) {
            worstJumpVal = deltaFromPrevMs;
            worstJumpTtl = h.ttl;
          }
        }
        prevAvg = h.avgMs;
      }

      return {
        ttl: h.ttl,
        hosts: h.ips.map((ip) => ({
          ip,
          hostname: this.hostnameLookup(ip),
        })),
        sent: h.sent,
        recv: h.recv,
        lossPct: h.lossPct,
        lastMs: h.lastMs,
        avgMs: h.avgMs,
        bestMs: h.bestMs,
        worstMs: h.worstMs,
        jitterMs: computeJitterFromHistory(h.lastHistory),
        stddevMs: h.stddevMs,
        deltaFromPrevMs,
        lastHistory: [...h.lastHistory],
      };
    });

    return {
      ok: true,
      vantageId: this.meta.vantageId,
      vantageLabel: this.meta.vantageLabel,
      target: this.meta.target,
      resolvedIp: this.resolvedIp,
      protocol: this.meta.protocol,
      cycles: rounds,
      rounds,
      streaming: true,
      durationMs: Date.now() - this.startedAt,
      hops,
      worstJumpTtl,
      maxAvgMs,
    };
  }
}

export function spawnTrippyStream(
  vantage: TraceVantage,
  req: { target: string; protocol: "icmp" | "udp" | "tcp"; intervalMs?: number },
  callbacks: {
    onUpdate: (res: TrippyTraceResult) => void;
    onError: (res: TrippyTraceResult) => void;
    onClose?: () => void;
  },
): { stop: () => void } {
  const startedAt = Date.now();
  const target = validateTraceTarget(req.target);
  const protocol = req.protocol === "udp" || req.protocol === "tcp" ? req.protocol : "icmp";
  const protoFlag = `--${protocol}`;
  const intervalMs = Math.max(250, Math.min(5000, Math.round(req.intervalMs ?? 1000)));
  const intervalArg = `${intervalMs}ms`;

  const makeError = (error: string): TrippyTraceResult => ({
    ok: false,
    vantageId: vantage.id,
    vantageLabel: vantage.label,
    target: req.target.trim(),
    resolvedIp: null,
    protocol,
    cycles: 0,
    rounds: 0,
    streaming: false,
    durationMs: Date.now() - startedAt,
    hops: [],
    worstJumpTtl: null,
    maxAvgMs: 1,
    error,
  });

  if (!target) {
    queueMicrotask(() => callbacks.onError(makeError("Invalid target hostname or IP address")));
    return { stop: () => {} };
  }

  const tripBin = validateTripPath(vantage.tripPath);
  if (!tripBin) {
    queueMicrotask(() => callbacks.onError(makeError("Invalid trip binary path")));
    return { stop: () => {} };
  }

  const acc = new StreamVantageAccumulator({
    vantageId: vantage.id,
    vantageLabel: vantage.label,
    target,
    protocol,
  });

  let stopped = false;
  let flushTimer: Timer | null = null;
  let currentProc: ReturnType<typeof Bun.spawn> | null = null;
  let retriedUnpriv = false;

  const scheduleFlush = () => {
    if (stopped || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!stopped && acc.hasHops()) {
        callbacks.onUpdate(acc.buildSnapshot());
      }
    }, 140);
  };

  const launch = (useUnpriv: boolean) => {
    if (stopped) return;
    let cmd: string[];
    if (vantage.kind === "local") {
      cmd = [
        tripBin,
        "-m",
        "stream",
        "-i",
        intervalArg,
        "-g",
        "100ms",
        ...(useUnpriv ? ["-u"] : []),
        protoFlag,
        target,
      ];
    } else {
      const sshTarget = validateSshTarget(vantage.sshTarget ?? "");
      if (!sshTarget) {
        callbacks.onError(makeError("Invalid SSH target configured for vantage"));
        return;
      }
      const remoteCmd = `${tripBin} -m stream -i ${intervalArg} -g 100ms ${useUnpriv ? "-u " : ""}${protoFlag} ${target}`;
      cmd = [
        "ssh",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=6",
        "-o",
        "StrictHostKeyChecking=accept-new",
        ...(vantage.sshPort ? ["-p", String(vantage.sshPort)] : []),
        sshTarget,
        remoteCmd,
      ];
    }

    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    currentProc = proc;
    const stdout = proc.stdout as ReadableStream<Uint8Array>;
    const stderr = proc.stderr as ReadableStream<Uint8Array>;
    let stderrText = "";

    const stderrPromise = new Response(stderr)
      .text()
      .then((t) => {
        stderrText = t;
      })
      .catch(() => {});

    const readStdout = async () => {
      const reader = stdout.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      try {
        while (!stopped) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl = buf.indexOf("\n");
          while (nl !== -1) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            const parsed = parseTrippyStreamLine(line);
            if (parsed) {
              const newIps = acc.applyLine(parsed);
              for (const ip of newIps) {
                resolvePtrCached(ip, scheduleFlush);
              }
              if (parsed.kind === "hop") scheduleFlush();
            }
            nl = buf.indexOf("\n");
          }
        }
      } catch {
        // stream aborted on stop
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
      }
    };

    void Promise.all([readStdout(), stderrPromise, proc.exited.catch(() => 1)]).then(
      ([, , exitCode]) => {
        if (stopped) return;
        const code = typeof exitCode === "number" ? exitCode : 1;
        if (
          code !== 0 &&
          !retriedUnpriv &&
          !acc.hasHops() &&
          /privilege|permission|eperm|cap_net_raw|socket/i.test(stderrText)
        ) {
          retriedUnpriv = true;
          launch(true);
          return;
        }
        if (code !== 0 && !acc.hasHops()) {
          callbacks.onError(
            makeError(stderrText.trim() || `Stream exited with code ${code}`),
          );
        } else {
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          if (acc.hasHops()) {
            callbacks.onUpdate({ ...acc.buildSnapshot(), streaming: false });
          }
          callbacks.onClose?.();
        }
      },
    );
  };

  launch(false);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (currentProc) {
        try {
          currentProc.kill();
        } catch {
          // ignore
        }
        currentProc = null;
      }
    },
  };
}

export function buildDemoStreamTick(
  vantage: TraceVantage,
  req: { target: string; protocol: "icmp" | "udp" | "tcp" },
  tick: number,
  prevHistory?: Map<number, number[]>,
): TrippyTraceResult {
  const base = buildDemoTrace(vantage, {
    target: req.target,
    protocol: req.protocol,
    cycles: tick,
  });
  const hops = base.hops.map((h) => {
    if (h.recv === 0 || h.avgMs === null) {
      return { ...h, sent: tick, recv: 0, lastHistory: [] };
    }
    const wave = Math.sin(tick * 0.9 + h.ttl * 1.1) * (h.ttl === 1 ? 0.15 : 1.4);
    const lastMs = Math.max(0.2, Math.round((h.avgMs + wave) * 100) / 100);
    const hist = [...(prevHistory?.get(h.ttl) ?? []), lastMs].slice(-STREAM_HISTORY_LEN);
    prevHistory?.set(h.ttl, hist);
    const avg = Math.round((hist.reduce((a, b) => a + b, 0) / hist.length) * 100) / 100;
    return {
      ...h,
      sent: tick,
      recv: tick,
      lastMs,
      avgMs: avg,
      bestMs: Math.round(Math.min(...hist) * 100) / 100,
      worstMs: Math.round(Math.max(...hist) * 100) / 100,
      jitterMs: computeJitterFromHistory(hist),
      lastHistory: hist,
    };
  });
  return {
    ...base,
    streaming: true,
    rounds: tick,
    durationMs: tick * 1000,
    hops,
  };
}
