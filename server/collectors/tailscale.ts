import type { PingHop, PingResult } from "../../shared/types.ts";

const DERP_REGIONS: Record<string, string> = {
  dfw: "Dallas",
  mia: "Miami",
  ord: "Chicago",
  nyc: "New York",
  ewr: "Newark",
  lax: "Los Angeles",
  sfo: "San Francisco",
  sjc: "San Jose",
  sea: "Seattle",
  den: "Denver",
  atl: "Atlanta",
  iad: "Ashburn",
  hnl: "Honolulu",
  yyz: "Toronto",
  lhr: "London",
  fra: "Frankfurt",
  ams: "Amsterdam",
  par: "Paris",
  mad: "Madrid",
  waw: "Warsaw",
  sin: "Singapore",
  tok: "Tokyo",
  nrt: "Tokyo",
  hkg: "Hong Kong",
  syd: "Sydney",
  gru: "Sao Paulo",
  bom: "Mumbai",
  blr: "Bangalore",
  jnb: "Johannesburg",
  dxb: "Dubai",
  hel: "Helsinki",
};

export function decodeDerpRegion(code: string | null | undefined): string | null {
  if (!code) return null;
  const key = code.trim().toLowerCase();
  if (!key) return null;
  return DERP_REGIONS[key] ?? code.trim().toUpperCase();
}

export interface TailscalePeerData {
  id: string;
  hostName: string;
  dnsName: string | null;
  tailscaleIp: string | null;
  os: string | null;
  online: boolean;
  active: boolean;
  curAddr: string | null;
  relay: string | null;
  rxBytes: number;
  txBytes: number;
  rxRateBps: number;
  txRateBps: number;
  rxHistory: number[];
  txHistory: number[];
  lastSeen: number;
  lastHandshake: number | null;
  exitNode: boolean;
  exitNodeOption: boolean;
  tags: string[];
  isSelf: boolean;
}

export interface TailscaleSnapshot {
  running: boolean;
  tailnetName: string | null;
  self: TailscalePeerData | null;
  peers: TailscalePeerData[];
}

interface RawTsNode {
  ID?: string;
  HostName?: string;
  DNSName?: string;
  TailscaleIPs?: string[];
  OS?: string;
  Online?: boolean;
  Active?: boolean;
  CurAddr?: string;
  Relay?: string;
  RxBytes?: number;
  TxBytes?: number;
  LastSeen?: string;
  LastHandshake?: string;
  ExitNode?: boolean;
  ExitNodeOption?: boolean;
  Tags?: string[];
}

interface RawTsStatus {
  BackendState?: string;
  CurrentTailnet?: { Name?: string; MagicDNSSuffix?: string };
  Self?: RawTsNode;
  Peer?: Record<string, RawTsNode>;
}

const HISTORY_LEN = 20;

function parseIsoMs(raw?: string): number | null {
  if (!raw || raw.startsWith("0001-")) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function cleanDns(raw?: string): string | null {
  if (!raw) return null;
  return raw.replace(/\.$/, "") || null;
}

export class TailscaleCollector {
  private prevTraffic = new Map<string, { ts: number; rx: number; tx: number }>();
  private rxHistories = new Map<string, number[]>();
  private txHistories = new Map<string, number[]>();
  private lastSnapshot: TailscaleSnapshot = {
    running: false,
    tailnetName: null,
    self: null,
    peers: [],
  };

  getLast(): TailscaleSnapshot {
    return this.lastSnapshot;
  }

  async collect(): Promise<TailscaleSnapshot> {
    const now = Date.now();
    try {
      const proc = Bun.spawn(["tailscale", "status", "--json"], {
        stdout: "pipe",
        stderr: "pipe",
      });

      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }, 3000);

      const text = await new Response(proc.stdout).text();
      clearTimeout(timer);
      const code = await proc.exited;
      if (code !== 0 || !text.trim()) {
        this.lastSnapshot = {
          running: false,
          tailnetName: null,
          self: null,
          peers: [],
        };
        return this.lastSnapshot;
      }

      const raw = JSON.parse(text) as RawTsStatus;
      const running = raw.BackendState === "Running";
      const tailnetName =
        raw.CurrentTailnet?.MagicDNSSuffix ||
        raw.CurrentTailnet?.Name ||
        null;

      const mapNode = (node: RawTsNode, isSelf: boolean): TailscalePeerData => {
        const id = `ts:${node.ID || node.HostName || "unknown"}`;
        const ipv4 =
          node.TailscaleIPs?.find((ip) => !ip.includes(":")) ??
          node.TailscaleIPs?.[0] ??
          null;
        const rxBytes = node.RxBytes ?? 0;
        const txBytes = node.TxBytes ?? 0;

        let rxRateBps = 0;
        let txRateBps = 0;
        const prev = this.prevTraffic.get(id);
        if (prev) {
          const dtSec = (now - prev.ts) / 1000;
          if (dtSec > 0.2) {
            rxRateBps = Math.max(0, Math.round((rxBytes - prev.rx) / dtSec));
            txRateBps = Math.max(0, Math.round((txBytes - prev.tx) / dtSec));
          }
        }
        this.prevTraffic.set(id, { ts: now, rx: rxBytes, tx: txBytes });

        const rxH = this.rxHistories.get(id) ?? [];
        rxH.push(rxRateBps);
        if (rxH.length > HISTORY_LEN) rxH.shift();
        this.rxHistories.set(id, rxH);

        const txH = this.txHistories.get(id) ?? [];
        txH.push(txRateBps);
        if (txH.length > HISTORY_LEN) txH.shift();
        this.txHistories.set(id, txH);

        const lastSeenMs = parseIsoMs(node.LastSeen);
        const online = isSelf ? true : Boolean(node.Online);
        return {
          id,
          hostName: node.HostName || "unknown",
          dnsName: cleanDns(node.DNSName),
          tailscaleIp: ipv4,
          os: node.OS || null,
          online,
          active: Boolean(node.Active),
          curAddr: node.CurAddr?.trim() || null,
          relay: node.Relay?.trim() || null,
          rxBytes,
          txBytes,
          rxRateBps,
          txRateBps,
          rxHistory: [...rxH],
          txHistory: [...txH],
          lastSeen: online ? now : (lastSeenMs ?? now),
          lastHandshake: parseIsoMs(node.LastHandshake),
          exitNode: Boolean(node.ExitNode),
          exitNodeOption: Boolean(node.ExitNodeOption),
          tags: Array.isArray(node.Tags) ? node.Tags : [],
          isSelf,
        };
      };

      const self = raw.Self ? mapNode(raw.Self, true) : null;
      const peers = Object.values(raw.Peer ?? {}).map((p) => mapNode(p, false));

      this.lastSnapshot = { running, tailnetName, self, peers };
      return this.lastSnapshot;
    } catch {
      this.lastSnapshot = {
        running: false,
        tailnetName: null,
        self: null,
        peers: [],
      };
      return this.lastSnapshot;
    }
  }
}

export async function pingTailscaleQuick(
  target: string,
): Promise<{ ok: boolean; rttMs: number | null; isDirect: boolean; relay?: string }> {
  try {
    const proc = Bun.spawn(
      ["tailscale", "ping", "-c", "1", "--timeout", "2s", target],
      { stdout: "pipe", stderr: "pipe" },
    );
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, 2800);
    const stdout = await new Response(proc.stdout).text();
    clearTimeout(timer);
    await proc.exited.catch(() => 1);

    const m = /via\s+(\S+)\s+in\s+([\d.]+)\s*(µs|us|ms|s)/i.exec(stdout);
    if (!m) return { ok: false, rttMs: null, isDirect: false };
    const via = m[1];
    const rawVal = Number(m[2]);
    const unit = m[3].toLowerCase();
    const rttMs =
      unit === "s"
        ? rawVal * 1000
        : unit === "us" || unit === "µs"
          ? rawVal / 1000
          : rawVal;
    const derpMatch = /^DERP\(([^)]+)\)/i.exec(via);
    return {
      ok: true,
      rttMs: Math.round(rttMs * 10) / 10,
      isDirect: !derpMatch,
      relay: derpMatch ? derpMatch[1] : undefined,
    };
  } catch {
    return { ok: false, rttMs: null, isDirect: false };
  }
}

export async function pingTailscalePeer(
  deviceId: string,
  target: string,
): Promise<PingResult> {
  const hops: PingHop[] = [];
  const rawLines: string[] = [];

  try {
    const proc = Bun.spawn(
      ["tailscale", "ping", "-c", "3", "--timeout", "3s", target],
      { stdout: "pipe", stderr: "pipe" },
    );

    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, 10500);

    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    clearTimeout(timer);
    await proc.exited;

    const combined = `${stdout}\n${stderr}`.trim();
    const lines = combined
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    let seq = 0;
    for (const line of lines) {
      rawLines.push(line);
      // e.g. "pong from foo (100.x.y.z) via 192.168.1.5:41641 in 12ms"
      // e.g. "pong from foo (100.x.y.z) via DERP(mia) in 42ms"
      const m = /via\s+(\S+)\s+in\s+([\d.]+)\s*(µs|us|ms|s)/i.exec(line);
      if (m) {
        seq += 1;
        const via = m[1];
        const rawVal = Number(m[2]);
        const unit = m[3].toLowerCase();
        const rttMs =
          unit === "s"
            ? rawVal * 1000
            : unit === "us" || unit === "µs"
              ? rawVal / 1000
              : rawVal;
        const derpMatch = /^DERP\(([^)]+)\)/i.exec(via);
        hops.push({
          seq,
          via,
          isDirect: !derpMatch,
          relay: derpMatch ? derpMatch[1] : undefined,
          rttMs: Math.round(rttMs * 10) / 10,
        });
      }
    }

    if (hops.length === 0) {
      return {
        deviceId,
        ok: false,
        kind: "tailscale",
        target,
        minMs: null,
        avgMs: null,
        maxMs: null,
        lossPct: 100,
        hops: [],
        rawLines,
        error: rawLines[rawLines.length - 1] || "No pong received",
      };
    }

    const vals = hops.map((h) => h.rttMs);
    const minMs = Math.min(...vals);
    const maxMs = Math.max(...vals);
    const avgMs = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;

    return {
      deviceId,
      ok: true,
      kind: "tailscale",
      target,
      minMs,
      avgMs,
      maxMs,
      lossPct: Math.max(0, Math.round(((3 - hops.length) / 3) * 100)),
      hops,
      rawLines,
    };
  } catch (err) {
    return {
      deviceId,
      ok: false,
      kind: "tailscale",
      target,
      minMs: null,
      avgMs: null,
      maxMs: null,
      lossPct: 100,
      hops: [],
      rawLines,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
