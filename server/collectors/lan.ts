import { lookupVendor } from "../oui.ts";
import { normalizeMac } from "../state.ts";

export interface LanNeighbor {
  ip: string;
  mac: string | null;
  state: string;
  iface: string | null;
  hostname: string | null;
  vendor: string | null;
  mdnsServices: string[];
  isGateway: boolean;
}

export interface LanSnapshot {
  defaultIface: string | null;
  gatewayIp: string | null;
  lanCidr: string | null;
  localIp: string | null;
  neighbors: LanNeighbor[];
  lastMdnsTs: number | null;
}

interface RawRoute {
  gateway?: string;
  dev?: string;
}

interface RawAddrInfo {
  family?: string;
  local?: string;
  prefixlen?: number;
}

interface RawIfaceAddr {
  ifname?: string;
  addr_info?: RawAddrInfo[];
}

interface RawNeigh {
  dst?: string;
  dev?: string;
  lladdr?: string;
  state?: string[];
}

const MDNS_INTERVAL_MS = 90_000;
const SWEEP_COOLDOWN_MS = 30_000;
const ACTIVE_STATES = new Set(["REACHABLE", "STALE", "DELAY", "PROBE", "PERMANENT"]);

function ipToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return 0;
  }
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function intToIp(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

function computeCidr(ip: string, prefixLen: number): string {
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  const network = (ipToInt(ip) & mask) >>> 0;
  return `${intToIp(network)}/${prefixLen}`;
}

async function runJson<T>(cmd: string[], timeoutMs = 2500): Promise<T | null> {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    const text = await new Response(proc.stdout).text();
    clearTimeout(timer);
    const code = await proc.exited;
    if (code !== 0 || !text.trim()) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export class LanCollector {
  private mdnsByIp = new Map<string, { hostname: string | null; services: Set<string> }>();
  private lastMdnsTs: number | null = null;
  private mdnsRunning = false;
  private lastSweepTs: number | null = null;
  private sweeping = false;
  private lastSnapshot: LanSnapshot = {
    defaultIface: null,
    gatewayIp: null,
    lanCidr: null,
    localIp: null,
    neighbors: [],
    lastMdnsTs: null,
  };

  getLast(): LanSnapshot {
    return this.lastSnapshot;
  }

  getLastSweepTs(): number | null {
    return this.lastSweepTs;
  }

  isSweeping(): boolean {
    return this.sweeping;
  }

  private async refreshMdnsIfDue(force = false): Promise<void> {
    if (this.mdnsRunning) return;
    const now = Date.now();
    if (!force && this.lastMdnsTs && now - this.lastMdnsTs < MDNS_INTERVAL_MS) {
      return;
    }
    this.mdnsRunning = true;
    try {
      const proc = Bun.spawn(["avahi-browse", "-a", "-t", "-p", "-r"], {
        stdout: "pipe",
        stderr: "ignore",
      });
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }, 2200);
      const text = await new Response(proc.stdout).text();
      clearTimeout(timer);
      await proc.exited.catch(() => 0);

      const next = new Map<string, { hostname: string | null; services: Set<string> }>();
      for (const line of text.split("\n")) {
        if (!line.startsWith("=")) continue;
        // =;iface;IPv4;name;type;domain;hostname;address;port;txt
        const parts = line.split(";");
        if (parts.length < 9) continue;
        const proto = parts[2];
        if (proto !== "IPv4") continue;
        const serviceType = parts[4]?.trim() || "";
        const hostRaw = parts[6]?.trim().replace(/\.local\.?$/i, "") || null;
        const ip = parts[7]?.trim();
        if (!ip || ip.includes(":")) continue;

        let entry = next.get(ip);
        if (!entry) {
          entry = { hostname: hostRaw, services: new Set<string>() };
          next.set(ip, entry);
        } else if (!entry.hostname && hostRaw) {
          entry.hostname = hostRaw;
        }
        if (serviceType) entry.services.add(serviceType);
      }

      if (next.size > 0 || this.mdnsByIp.size === 0) {
        this.mdnsByIp = next;
      }
      this.lastMdnsTs = Date.now();
    } catch {
      // avahi-browse optional or daemon inactive
    } finally {
      this.mdnsRunning = false;
    }
  }

  async collect(forceMdns = false): Promise<LanSnapshot> {
    const routes = (await runJson<RawRoute[]>(["ip", "-j", "route", "show", "default"])) ?? [];
    const primary = routes.find((r) => r.gateway && r.dev) ?? routes[0];
    const defaultIface = primary?.dev ?? null;
    const gatewayIp = primary?.gateway ?? null;

    let localIp: string | null = null;
    let lanCidr: string | null = null;
    if (defaultIface) {
      const addrs =
        (await runJson<RawIfaceAddr[]>(["ip", "-j", "-4", "addr", "show", "dev", defaultIface])) ??
        [];
      const info = addrs[0]?.addr_info?.find((a) => a.family === "inet" && a.local);
      if (info?.local && typeof info.prefixlen === "number") {
        localIp = info.local;
        lanCidr = computeCidr(info.local, info.prefixlen);
      }
    }

    await this.refreshMdnsIfDue(forceMdns);

    const neighs = (await runJson<RawNeigh[]>(["ip", "-j", "neigh", "show"])) ?? [];
    const neighbors: LanNeighbor[] = [];
    const seenIps = new Set<string>();

    for (const n of neighs) {
      const ip = n.dst?.trim();
      if (!ip || ip.includes(":")) continue; // focus on IPv4 LAN peers
      if (defaultIface && n.dev && n.dev !== defaultIface) continue;
      if (localIp && ip === localIp) continue;
      if (ip.startsWith("100.") || ip.startsWith("169.254.") || ip.startsWith("224.")) continue;

      const state = n.state?.[0] ?? "UNKNOWN";
      const isGw = Boolean(gatewayIp && ip === gatewayIp);
      if (!isGw && !ACTIVE_STATES.has(state)) continue;

      const mac = normalizeMac(n.lladdr);
      if (!mac && !isGw) continue;

      seenIps.add(ip);
      const mdns = this.mdnsByIp.get(ip);
      neighbors.push({
        ip,
        mac,
        state,
        iface: n.dev ?? defaultIface,
        hostname: mdns?.hostname ?? null,
        vendor: lookupVendor(mac),
        mdnsServices: mdns ? Array.from(mdns.services) : [],
        isGateway: isGw,
      });
    }

    // Ensure gateway appears even if ARP momentarily missing
    if (gatewayIp && !seenIps.has(gatewayIp)) {
      const mdns = this.mdnsByIp.get(gatewayIp);
      neighbors.unshift({
        ip: gatewayIp,
        mac: null,
        state: "UNKNOWN",
        iface: defaultIface,
        hostname: mdns?.hostname ?? null,
        vendor: null,
        mdnsServices: mdns ? Array.from(mdns.services) : [],
        isGateway: true,
      });
    }

    this.lastSnapshot = {
      defaultIface,
      gatewayIp,
      lanCidr,
      localIp,
      neighbors,
      lastMdnsTs: this.lastMdnsTs,
    };
    return this.lastSnapshot;
  }

  async triggerLanSweep(): Promise<{ ran: boolean; cooldownRemainingMs: number; snapshot: LanSnapshot }> {
    const now = Date.now();
    if (this.sweeping) {
      return { ran: false, cooldownRemainingMs: 1000, snapshot: this.lastSnapshot };
    }
    if (this.lastSweepTs && now - this.lastSweepTs < SWEEP_COOLDOWN_MS) {
      return {
        ran: false,
        cooldownRemainingMs: SWEEP_COOLDOWN_MS - (now - this.lastSweepTs),
        snapshot: this.lastSnapshot,
      };
    }

    this.sweeping = true;
    try {
      const base = await this.collect(false);
      if (base.lanCidr) {
        const [netIp, prefixStr] = base.lanCidr.split("/");
        const prefix = Number(prefixStr);
        // Only sweep /24 or smaller so we stay super polite
        const effectivePrefix = Number.isFinite(prefix) && prefix >= 24 ? prefix : 24;
        const baseInt = ipToInt(netIp);
        const mask = (~0 << (32 - effectivePrefix)) >>> 0;
        const network = (baseInt & mask) >>> 0;
        const hostCount = Math.min(254, (~mask >>> 0) - 1);

        const targets: string[] = [];
        for (let i = 1; i <= hostCount; i++) {
          const candidate = intToIp((network + i) >>> 0);
          if (candidate !== base.localIp) targets.push(candidate);
        }

        const concurrency = 16;
        let idx = 0;
        const worker = async () => {
          while (idx < targets.length) {
            const target = targets[idx++];
            try {
              const p = Bun.spawn(["ping", "-c", "1", "-W", "1", "-n", target], {
                stdout: "ignore",
                stderr: "ignore",
              });
              const t = setTimeout(() => {
                try {
                  p.kill();
                } catch {
                  // ignore
                }
              }, 1400);
              await p.exited.catch(() => 1);
              clearTimeout(t);
            } catch {
              // ignore
            }
          }
        };

        await Promise.all(Array.from({ length: concurrency }, () => worker()));
      }

      this.lastSweepTs = Date.now();
      const refreshed = await this.collect(true);
      return { ran: true, cooldownRemainingMs: 0, snapshot: refreshed };
    } finally {
      this.sweeping = false;
    }
  }
}
