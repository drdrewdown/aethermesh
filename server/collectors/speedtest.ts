import type { SpeedtestResult, SpeedtestState } from "../../shared/types.ts";
import type { StateStore } from "../state.ts";

const CF_DOWN = "https://speed.cloudflare.com/__down";
const CF_UP = "https://speed.cloudflare.com/__up";

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function jitter(values: readonly number[]): number {
  if (values.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < values.length; i++) {
    sum += Math.abs(values[i] - values[i - 1]);
  }
  return round1(sum / (values.length - 1));
}

export function gradeBufferbloat(
  idleMs: number,
  loadedDownMs: number | null,
  loadedUpMs: number | null,
): SpeedtestResult["bufferbloatGrade"] {
  const worstLoaded = Math.max(loadedDownMs ?? idleMs, loadedUpMs ?? idleMs);
  const delta = Math.max(0, worstLoaded - idleMs);
  if (delta < 5) return "A+";
  if (delta < 30) return "A";
  if (delta < 60) return "B";
  if (delta < 200) return "C";
  if (delta < 400) return "D";
  return "F";
}

async function probeCloudflareRtt(timeoutMs = 5000): Promise<{ rttMs: number; colo: string | null }> {
  const start = performance.now();
  const res = await fetch(`${CF_DOWN}?bytes=0&t=${Date.now()}-${Math.random()}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Cloudflare probe HTTP ${res.status}`);
  await res.arrayBuffer();
  const rttMs = round1(performance.now() - start);
  const ray = res.headers.get("cf-ray");
  const colo = ray && ray.includes("-") ? ray.split("-").pop() ?? null : null;
  return { rttMs, colo };
}

async function sampleLoadedLatency(stopSignal: AbortSignal): Promise<number | null> {
  const samples: number[] = [];
  for (let i = 0; i < 3; i++) {
    if (stopSignal.aborted) break;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, i === 0 ? 180 : 350);
      stopSignal.addEventListener("abort", () => {
        clearTimeout(t);
        resolve();
      }, { once: true });
    });
    if (stopSignal.aborted) break;
    try {
      const { rttMs } = await probeCloudflareRtt(2500);
      samples.push(rttMs);
    } catch {
      // ignore transient loaded probe failure
    }
  }
  const med = median(samples);
  return med !== null ? round1(med) : null;
}

async function downloadChunkBytes(bytes: number, signal: AbortSignal): Promise<number> {
  const res = await fetch(`${CF_DOWN}?bytes=${bytes}&t=${Date.now()}-${Math.random()}`, {
    cache: "no-store",
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`Cloudflare download HTTP ${res.status}`);
  const reader = res.body.getReader();
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
    }
  } catch (err) {
    if (total === 0) throw err;
  }
  return total;
}

async function uploadChunkBytes(bytes: number, signal: AbortSignal): Promise<number> {
  const payload = new Uint8Array(bytes);
  const res = await fetch(`${CF_UP}?t=${Date.now()}-${Math.random()}`, {
    method: "POST",
    body: payload,
    headers: { "Content-Type": "application/octet-stream" },
    cache: "no-store",
    signal,
  });
  if (!res.ok) throw new Error(`Cloudflare upload HTTP ${res.status}`);
  await res.text().catch(() => "");
  return bytes;
}

export class SpeedtestRunner {
  private running = false;
  private phase: SpeedtestState["phase"] = "idle";
  private progressPct = 0;
  private latest: SpeedtestResult | null = null;
  private history: SpeedtestResult[] = [];
  private lastError: string | null = null;

  constructor(
    private store: StateStore,
    private onStateChange: () => void,
    private onComplete?: (result: SpeedtestResult) => void,
  ) {
    this.history = this.store.listSpeedtests(12);
    this.latest = this.history[0] ?? null;
  }

  getState(): SpeedtestState {
    return {
      running: this.running,
      phase: this.phase,
      progressPct: this.progressPct,
      latest: this.latest ? { ...this.latest } : null,
      history: this.history.map((h) => ({ ...h })),
      lastError: this.lastError,
    };
  }

  start(): boolean {
    if (this.running) return false;
    this.running = true;
    this.phase = "latency";
    this.progressPct = 5;
    this.lastError = null;
    this.onStateChange();
    void this.execute();
    return true;
  }

  private async execute(): Promise<void> {
    const startedAt = Date.now();
    try {
      // 1. Unloaded latency + PoP colo detection
      const rttSamples: number[] = [];
      let colo: string | null = null;
      for (let i = 0; i < 6; i++) {
        const probe = await probeCloudflareRtt(5000);
        if (probe.colo) colo = probe.colo;
        if (i > 0) rttSamples.push(probe.rttMs); // discard TLS warm-up
        this.progressPct = 5 + Math.round(((i + 1) / 6) * 18);
        this.onStateChange();
      }
      const idleLatencyMs = round1(median(rttSamples) ?? 0);
      const idleJitterMs = jitter(rttSamples);

      // 2. Download phase (warm-up + parallel measured streams + loaded latency)
      this.phase = "download";
      this.progressPct = 28;
      this.onStateChange();

      const dlWarmCtrl = new AbortController();
      const dlWarmTimer = setTimeout(() => dlWarmCtrl.abort(), 4000);
      await downloadChunkBytes(1_000_000, dlWarmCtrl.signal).catch(() => 0);
      clearTimeout(dlWarmTimer);

      const dlProbeCtrl = new AbortController();
      const dlLoadPromise = sampleLoadedLatency(dlProbeCtrl.signal);
      const dlCtrl = new AbortController();
      const dlTimer = setTimeout(() => dlCtrl.abort(), 5000);
      const dlStart = performance.now();
      let dlBytes = 0;

      const firstPair = await Promise.all([
        downloadChunkBytes(10_000_000, dlCtrl.signal).catch(() => 0),
        downloadChunkBytes(10_000_000, dlCtrl.signal).catch(() => 0),
      ]);
      dlBytes += firstPair[0] + firstPair[1];
      this.progressPct = 48;
      this.onStateChange();

      const dlElapsed1 = (performance.now() - dlStart) / 1000;
      if (dlElapsed1 < 1.5 && !dlCtrl.signal.aborted) {
        const secondPair = await Promise.all([
          downloadChunkBytes(25_000_000, dlCtrl.signal).catch(() => 0),
          downloadChunkBytes(25_000_000, dlCtrl.signal).catch(() => 0),
        ]);
        dlBytes += secondPair[0] + secondPair[1];
      }
      clearTimeout(dlTimer);
      dlProbeCtrl.abort();
      const dlElapsedSec = Math.max(0.05, (performance.now() - dlStart) / 1000);
      if (dlBytes === 0) throw new Error("Download measurement returned 0 bytes");
      const downloadMbps = round1((dlBytes * 8) / (dlElapsedSec * 1_000_000));
      const loadedDownLatencyMs = await dlLoadPromise;

      this.progressPct = 65;
      this.phase = "upload";
      this.onStateChange();

      // 3. Upload phase (warm-up + measured uploads + loaded latency)
      const ulWarmCtrl = new AbortController();
      const ulWarmTimer = setTimeout(() => ulWarmCtrl.abort(), 4000);
      await uploadChunkBytes(512_000, ulWarmCtrl.signal).catch(() => 0);
      clearTimeout(ulWarmTimer);

      const ulProbeCtrl = new AbortController();
      const ulLoadPromise = sampleLoadedLatency(ulProbeCtrl.signal);
      const ulCtrl = new AbortController();
      const ulTimer = setTimeout(() => ulCtrl.abort(), 5000);
      const ulStart = performance.now();
      let ulBytes = await uploadChunkBytes(4_000_000, ulCtrl.signal).catch(() => 0);

      this.progressPct = 82;
      this.onStateChange();

      const ulElapsed1 = (performance.now() - ulStart) / 1000;
      if (ulElapsed1 < 1.5 && !ulCtrl.signal.aborted) {
        ulBytes += await uploadChunkBytes(10_000_000, ulCtrl.signal).catch(() => 0);
      }
      clearTimeout(ulTimer);
      ulProbeCtrl.abort();
      const ulElapsedSec = Math.max(0.05, (performance.now() - ulStart) / 1000);
      if (ulBytes === 0) throw new Error("Upload measurement returned 0 bytes");
      const uploadMbps = round1((ulBytes * 8) / (ulElapsedSec * 1_000_000));
      const loadedUpLatencyMs = await ulLoadPromise;

      const result: SpeedtestResult = {
        id: `spd-${startedAt}-${Math.random().toString(36).slice(2, 7)}`,
        ts: Date.now(),
        provider: "cloudflare",
        downloadMbps,
        uploadMbps,
        idleLatencyMs,
        idleJitterMs,
        loadedDownLatencyMs,
        loadedUpLatencyMs,
        bufferbloatGrade: gradeBufferbloat(
          idleLatencyMs,
          loadedDownLatencyMs,
          loadedUpLatencyMs,
        ),
        serverLocation: colo,
        durationMs: Date.now() - startedAt,
      };

      this.store.addSpeedtest(result);
      this.history = this.store.listSpeedtests(12);
      this.latest = this.history[0] ?? result;
      this.running = false;
      this.phase = "idle";
      this.progressPct = 100;
      this.onComplete?.(result);
      this.onStateChange();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.running = false;
      this.phase = "idle";
      this.progressPct = 0;
      this.onStateChange();
    }
  }
}
