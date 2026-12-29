import type { WeatherTelemetry } from "../../shared/types.ts";
import { pingIcmpQuick } from "./actions.ts";

const HISTORY_LEN = 24;
const ISP_PRIMARY = "1.1.1.1";
const ISP_FALLBACK = "8.8.8.8";
const SPIKE_THRESHOLD_MS = 120;

export type WeatherTransition = "isp_down" | "isp_spike" | "isp_recovered" | null;

function avgJitter(samples: readonly number[]): number | null {
  if (samples.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < samples.length; i++) {
    sum += Math.abs(samples[i] - samples[i - 1]);
  }
  return Math.round((sum / (samples.length - 1)) * 10) / 10;
}

function pctOf(arr: readonly number[]): number | null {
  if (arr.length === 0) return null;
  const ok = arr.filter((v) => v === 1).length;
  return Math.round((ok / arr.length) * 1000) / 10;
}

export class WeatherCollector {
  private gatewayRttMs: number | null = null;
  private ispRttMs: number | null = null;
  private ispTarget: string = ISP_PRIMARY;
  private tailnetAvgRttMs: number | null = null;
  private gatewayHistory: number[] = [];
  private ispHistory: number[] = [];
  private tailnetHistory: number[] = [];
  private ispOutcomes: number[] = [];
  private ispAvailability: number[] = [];
  private prevIspOk: boolean | null = null;
  private prevIspSpiked = false;

  getTelemetry(): WeatherTelemetry {
    const lost = this.ispOutcomes.filter((v) => v === 0).length;
    const ispLossPct =
      this.ispOutcomes.length > 0
        ? Math.round((lost / this.ispOutcomes.length) * 100)
        : null;
    return {
      gatewayRttMs: this.gatewayRttMs,
      ispRttMs: this.ispRttMs,
      ispJitterMs: avgJitter(this.ispHistory),
      ispLossPct,
      ispTarget: this.ispTarget,
      tailnetAvgRttMs: this.tailnetAvgRttMs,
      gatewayHistory: [...this.gatewayHistory],
      ispHistory: [...this.ispHistory],
      tailnetHistory: [...this.tailnetHistory],
      ispAvailability: [...this.ispAvailability],
      ispUptimePct: pctOf(this.ispAvailability),
    };
  }

  /**
   * Pure state recorder so tests can verify jitter/loss/transition logic without spawning ping.
   */
  recordSample(params: {
    gatewayRttMs: number | null;
    ispOk: boolean;
    ispRttMs: number | null;
    ispTarget?: string;
    tailnetAvgRttMs: number | null;
  }): WeatherTransition {
    if (params.ispTarget) this.ispTarget = params.ispTarget;

    if (params.gatewayRttMs !== null && Number.isFinite(params.gatewayRttMs)) {
      this.gatewayRttMs = Math.round(params.gatewayRttMs * 10) / 10;
      this.gatewayHistory.push(this.gatewayRttMs);
      if (this.gatewayHistory.length > HISTORY_LEN) this.gatewayHistory.shift();
    }

    if (params.tailnetAvgRttMs !== null && Number.isFinite(params.tailnetAvgRttMs)) {
      this.tailnetAvgRttMs = Math.round(params.tailnetAvgRttMs * 10) / 10;
      this.tailnetHistory.push(this.tailnetAvgRttMs);
      if (this.tailnetHistory.length > HISTORY_LEN) this.tailnetHistory.shift();
    }

    this.ispOutcomes.push(params.ispOk ? 1 : 0);
    if (this.ispOutcomes.length > HISTORY_LEN) this.ispOutcomes.shift();
    this.ispAvailability.push(params.ispOk ? 1 : 0);
    if (this.ispAvailability.length > HISTORY_LEN) this.ispAvailability.shift();

    let transition: WeatherTransition = null;
    if (!params.ispOk) {
      if (this.prevIspOk === true) transition = "isp_down";
      this.prevIspOk = false;
      this.prevIspSpiked = false;
    } else {
      const rtt =
        params.ispRttMs !== null && Number.isFinite(params.ispRttMs)
          ? Math.round(params.ispRttMs * 10) / 10
          : null;
      if (rtt !== null) {
        this.ispRttMs = rtt;
        this.ispHistory.push(rtt);
        if (this.ispHistory.length > HISTORY_LEN) this.ispHistory.shift();
      }

      const spiked = rtt !== null && rtt >= SPIKE_THRESHOLD_MS;
      if (this.prevIspOk === false) transition = "isp_recovered";
      else if (spiked && !this.prevIspSpiked) transition = "isp_spike";
      this.prevIspOk = true;
      this.prevIspSpiked = spiked;
    }

    return transition;
  }

  async sample(
    gatewayIp: string | null,
    tailnetAvgRttMs: number | null,
  ): Promise<{ telemetry: WeatherTelemetry; transition: WeatherTransition }> {
    const [gwRes, ispPrimary] = await Promise.all([
      gatewayIp ? pingIcmpQuick(gatewayIp) : Promise.resolve({ ok: false, rttMs: null }),
      pingIcmpQuick(ISP_PRIMARY),
    ]);

    let ispOk = ispPrimary.ok;
    let ispRttMs = ispPrimary.rttMs;
    let ispTarget = ISP_PRIMARY;
    if (!ispOk) {
      const fb = await pingIcmpQuick(ISP_FALLBACK);
      if (fb.ok) {
        ispOk = true;
        ispRttMs = fb.rttMs;
        ispTarget = ISP_FALLBACK;
      }
    }

    const transition = this.recordSample({
      gatewayRttMs: gwRes.ok ? gwRes.rttMs : null,
      ispOk,
      ispRttMs,
      ispTarget,
      tailnetAvgRttMs,
    });

    return { telemetry: this.getTelemetry(), transition };
  }
}
