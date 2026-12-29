import { existsSync, readdirSync, readFileSync, statfsSync } from "node:fs";
import { hostname as osHostname } from "node:os";
import type { HostTelemetry, LinkMedium } from "../../shared/types.ts";
import { normalizeMac } from "../state.ts";

const HISTORY_LEN = 24;

interface CpuSample {
  total: number;
  idle: number;
}

interface NetSample {
  ts: number;
  rxBytes: number;
  txBytes: number;
  iface: string;
}

function readCpuSample(): CpuSample | null {
  try {
    const first = readFileSync("/proc/stat", "utf8").split("\n")[0] ?? "";
    const parts = first.trim().split(/\s+/).slice(1).map(Number);
    if (parts.length < 4 || parts.some((n) => !Number.isFinite(n))) return null;
    const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
    const total = parts.reduce((acc, n) => acc + n, 0);
    return { total, idle };
  } catch {
    return null;
  }
}

function readMem(): { usedGb: number; totalGb: number; pct: number } {
  try {
    const text = readFileSync("/proc/meminfo", "utf8");
    const map: Record<string, number> = {};
    for (const line of text.split("\n")) {
      const m = /^(\w+):\s+(\d+)/.exec(line);
      if (m) map[m[1]] = Number(m[2]); // KiB
    }
    const totalKb = map.MemTotal ?? 0;
    const availKb = map.MemAvailable ?? map.MemFree ?? 0;
    const usedKb = Math.max(0, totalKb - availKb);
    const totalGb = totalKb / (1024 * 1024);
    const usedGb = usedKb / (1024 * 1024);
    const pct = totalKb > 0 ? Math.round((usedKb / totalKb) * 1000) / 10 : 0;
    return {
      usedGb: Math.round(usedGb * 10) / 10,
      totalGb: Math.round(totalGb * 10) / 10,
      pct,
    };
  } catch {
    return { usedGb: 0, totalGb: 0, pct: 0 };
  }
}

function readDisk(): { usedGb: number; totalGb: number; pct: number } {
  try {
    const s = statfsSync("/");
    const totalBytes = s.blocks * s.bsize;
    const freeBytes = s.bavail * s.bsize;
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const totalGb = totalBytes / (1024 ** 3);
    const usedGb = usedBytes / (1024 ** 3);
    const pct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
    return {
      usedGb: Math.round(usedGb),
      totalGb: Math.round(totalGb),
      pct,
    };
  } catch {
    return { usedGb: 0, totalGb: 0, pct: 0 };
  }
}

function readLoadAvg(): [number, number, number] {
  try {
    const parts = readFileSync("/proc/loadavg", "utf8").trim().split(/\s+/);
    return [
      Number(parts[0]) || 0,
      Number(parts[1]) || 0,
      Number(parts[2]) || 0,
    ];
  } catch {
    return [0, 0, 0];
  }
}

function readUptimeSec(): number {
  try {
    const raw = readFileSync("/proc/uptime", "utf8").trim().split(/\s+/)[0];
    return Math.floor(Number(raw) || 0);
  } catch {
    return 0;
  }
}

function readTempC(): number | null {
  // Check hwmon CPU temps first (coretemp/k10temp/zenpower), fallback to thermal_zone
  try {
    const hwmonDir = "/sys/class/hwmon";
    if (existsSync(hwmonDir)) {
      for (const entry of readdirSync(hwmonDir)) {
        const base = `${hwmonDir}/${entry}`;
        const namePath = `${base}/name`;
        if (!existsSync(namePath)) continue;
        const name = readFileSync(namePath, "utf8").trim().toLowerCase();
        if (
          name.includes("coretemp") ||
          name.includes("k10temp") ||
          name.includes("zenpower") ||
          name.includes("cpu")
        ) {
          const tPath = `${base}/temp1_input`;
          if (existsSync(tPath)) {
            const val = Number(readFileSync(tPath, "utf8").trim());
            if (Number.isFinite(val) && val > 0 && val < 150000) {
              return Math.round(val / 100) / 10;
            }
          }
        }
      }
    }
  } catch {
    // ignore
  }

  try {
    const tzDir = "/sys/class/thermal";
    if (!existsSync(tzDir)) return null;
    let best: number | null = null;
    for (const entry of readdirSync(tzDir)) {
      if (!entry.startsWith("thermal_zone")) continue;
      const tPath = `${tzDir}/${entry}/temp`;
      const typePath = `${tzDir}/${entry}/type`;
      if (!existsSync(tPath)) continue;
      const val = Number(readFileSync(tPath, "utf8").trim());
      if (!Number.isFinite(val) || val <= 0 || val > 150000) continue;
      const c = Math.round(val / 100) / 10;
      const tName = existsSync(typePath)
        ? readFileSync(typePath, "utf8").trim().toLowerCase()
        : "";
      if (tName.includes("pkg") || tName.includes("cpu") || tName.includes("x86")) {
        return c;
      }
      if (best === null || c > best) best = c;
    }
    return best;
  } catch {
    return null;
  }
}

function readNetBytes(iface: string | null): { rx: number; tx: number; iface: string } | null {
  try {
    const lines = readFileSync("/proc/net/dev", "utf8").split("\n").slice(2);
    let fallback: { rx: number; tx: number; iface: string } | null = null;
    for (const raw of lines) {
      const idx = raw.indexOf(":");
      if (idx === -1) continue;
      const name = raw.slice(0, idx).trim();
      if (name === "lo" || name.startsWith("tailscale")) continue;
      const fields = raw.slice(idx + 1).trim().split(/\s+/).map(Number);
      const rx = fields[0] ?? 0;
      const tx = fields[8] ?? 0;
      if (iface && name === iface) {
        return { rx, tx, iface: name };
      }
      if (!fallback && rx + tx > 0) {
        fallback = { rx, tx, iface: name };
      }
    }
    return fallback;
  } catch {
    return null;
  }
}

function readNicInfo(iface: string | null): {
  speedMbps: number | null;
  duplex: string | null;
  medium: LinkMedium;
  mac: string | null;
} {
  if (!iface) {
    return { speedMbps: null, duplex: null, medium: "unknown", mac: null };
  }
  const base = `/sys/class/net/${iface}`;
  const isWifi =
    existsSync(`${base}/wireless`) ||
    existsSync(`${base}/phy80211`) ||
    /^wl/i.test(iface);
  const medium: LinkMedium = isWifi ? "wifi" : existsSync(base) ? "wired" : "unknown";

  let speedMbps: number | null = null;
  try {
    const rawSpeed = Number(readFileSync(`${base}/speed`, "utf8").trim());
    if (Number.isFinite(rawSpeed) && rawSpeed > 0) {
      speedMbps = Math.round(rawSpeed);
    }
  } catch {
    // virtual or wireless interfaces may not expose speed
  }

  let duplex: string | null = null;
  try {
    const d = readFileSync(`${base}/duplex`, "utf8").trim();
    if (d && d !== "unknown") duplex = d;
  } catch {
    // ignore
  }

  let mac: string | null = null;
  try {
    mac = normalizeMac(readFileSync(`${base}/address`, "utf8").trim());
  } catch {
    // ignore
  }

  return { speedMbps, duplex, medium, mac };
}

export class HostCollector {
  private prevCpu: CpuSample | null = null;
  private prevNet: NetSample | null = null;
  private cpuHistory: number[] = [];
  private ramHistory: number[] = [];
  private hostName = osHostname();

  collect(defaultIface: string | null = null): HostTelemetry {
    const cpuNow = readCpuSample();
    let cpuPct = this.cpuHistory[this.cpuHistory.length - 1] ?? 0;
    if (cpuNow && this.prevCpu) {
      const dTotal = cpuNow.total - this.prevCpu.total;
      const dIdle = cpuNow.idle - this.prevCpu.idle;
      if (dTotal > 0) {
        cpuPct = Math.round(((dTotal - dIdle) / dTotal) * 1000) / 10;
      }
    }
    this.prevCpu = cpuNow;

    const mem = readMem();
    const disk = readDisk();
    const now = Date.now();
    const netNow = readNetBytes(defaultIface);
    let netRxBps = 0;
    let netTxBps = 0;
    let iface = netNow?.iface ?? defaultIface;
    if (netNow && this.prevNet && this.prevNet.iface === netNow.iface) {
      const dtSec = (now - this.prevNet.ts) / 1000;
      if (dtSec > 0.2) {
        netRxBps = Math.max(0, Math.round((netNow.rx - this.prevNet.rxBytes) / dtSec));
        netTxBps = Math.max(0, Math.round((netNow.tx - this.prevNet.txBytes) / dtSec));
      }
    }
    if (netNow) {
      this.prevNet = {
        ts: now,
        rxBytes: netNow.rx,
        txBytes: netNow.tx,
        iface: netNow.iface,
      };
      iface = netNow.iface;
    }

    this.cpuHistory.push(cpuPct);
    if (this.cpuHistory.length > HISTORY_LEN) this.cpuHistory.shift();
    this.ramHistory.push(mem.pct);
    if (this.ramHistory.length > HISTORY_LEN) this.ramHistory.shift();

    const nic = readNicInfo(iface);

    return {
      hostname: this.hostName,
      cpuPct,
      memUsedGb: mem.usedGb,
      memTotalGb: mem.totalGb,
      memPct: mem.pct,
      diskUsedGb: disk.usedGb,
      diskTotalGb: disk.totalGb,
      diskPct: disk.pct,
      loadAvg: readLoadAvg(),
      uptimeSec: readUptimeSec(),
      tempC: readTempC(),
      netRxBps,
      netTxBps,
      cpuHistory: [...this.cpuHistory],
      ramHistory: [...this.ramHistory],
      iface,
      nicSpeedMbps: nic.speedMbps,
      nicDuplex: nic.duplex,
      nicMedium: nic.medium,
      nicMac: nic.mac,
    };
  }
}
