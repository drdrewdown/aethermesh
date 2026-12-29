import type { ConnectivityKind, DeviceRecord, DeviceRole } from "../../../shared/types.ts";

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function fmtRate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "0 B/s";
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(bps < 10240 ? 1 : 0)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function fmtUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0m";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function fmtAge(ts: number, now = Date.now()): string {
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 45) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export function fmtRtt(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  if (ms < 1) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms)} ms`;
}

export function fmtJitter(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  return `±${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

export function fmtSpeed(mbps: number | null): string {
  if (mbps === null || !Number.isFinite(mbps) || mbps <= 0) return "";
  if (mbps >= 1000) {
    const g = mbps / 1000;
    return `${Number.isInteger(g) ? g : g.toFixed(1)}GbE`;
  }
  return `${Math.round(mbps)}M`;
}

export function latencyTone(ms: number | null): SemanticTone {
  if (ms === null || !Number.isFinite(ms)) return "muted";
  if (ms < 5) return "cyan";
  if (ms < 25) return "bull";
  if (ms < 75) return "pur";
  if (ms < 150) return "amb";
  return "bear";
}

export function rssiMeta(dbm: number | null): {
  label: string;
  bars: number;
  tone: SemanticTone;
} {
  if (dbm === null || !Number.isFinite(dbm)) {
    return { label: "—", bars: 0, tone: "muted" };
  }
  if (dbm >= -55) return { label: "EXCELLENT", bars: 4, tone: "cyan" };
  if (dbm >= -68) return { label: "GOOD", bars: 3, tone: "bull" };
  if (dbm >= -78) return { label: "FAIR", bars: 2, tone: "amb" };
  return { label: "WEAK", bars: 1, tone: "bear" };
}

export type SemanticTone = "cyan" | "bull" | "pur" | "amb" | "bear" | "muted";

export function connectivityMeta(c: ConnectivityKind): {
  label: string;
  short: string;
  tone: SemanticTone;
} {
  switch (c) {
    case "self":
      return { label: "THIS HOST", short: "HOST", tone: "cyan" };
    case "tailscale_lan":
      return { label: "LAN + DIRECT", short: "TS·LAN", tone: "cyan" };
    case "tailscale_direct":
      return { label: "DIRECT TUNNEL", short: "DIRECT", tone: "cyan" };
    case "tailscale_relay":
      return { label: "DERP RELAY", short: "RELAY", tone: "amb" };
    case "lan":
      return { label: "HOME LAN", short: "LAN", tone: "bull" };
    case "offline":
    default:
      return { label: "OFFLINE", short: "OFF", tone: "bear" };
  }
}

export function roleTone(role: DeviceRole): SemanticTone {
  switch (role) {
    case "network":
      return "cyan";
    case "compute":
      return "bull";
    case "mobile":
      return "pur";
    case "cameras":
      return "amb";
    case "gaming":
      return "bear";
    default:
      return "muted";
  }
}

export function deviceTone(d: DeviceRecord): SemanticTone {
  if (!d.online) return "bear";
  if (d.connectivity === "tailscale_relay") return "amb";
  if (d.connectivity === "self" || d.connectivity === "tailscale_direct" || d.connectivity === "tailscale_lan") {
    return "cyan";
  }
  if (d.location && d.location.toLowerCase() !== "home lan") return "pur";
  return "bull";
}
