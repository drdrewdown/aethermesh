import dgram from "node:dgram";
import net from "node:net";
import type {
  PingHop,
  PingResult,
  PortProbeEntry,
  PortProbeResult,
  WolResult,
} from "../../shared/types.ts";
import { normalizeMac } from "../state.ts";

const DEFAULT_PROBE_PORTS: Array<{
  port: number;
  service: string;
  protocol: string;
  path?: string;
  healthPath?: string;
}> = [
  { port: 22, service: "SSH", protocol: "ssh" },
  { port: 80, service: "HTTP", protocol: "http" },
  { port: 443, service: "HTTPS", protocol: "https" },
  { port: 554, service: "RTSP Camera", protocol: "rtsp" },
  { port: 3000, service: "Web App", protocol: "http" },
  { port: 5000, service: "Web Service", protocol: "http" },
  { port: 6767, service: "Bazarr", protocol: "http" },
  { port: 7742, service: "AetherMesh", protocol: "http" },
  { port: 7878, service: "Radarr", protocol: "http", healthPath: "/ping" },
  { port: 8000, service: "HTTP Service", protocol: "http" },
  { port: 8080, service: "Web UI / SABnzbd", protocol: "http", healthPath: "/api?mode=version" },
  { port: 8085, service: "Download UI", protocol: "http" },
  { port: 8096, service: "Jellyfin", protocol: "http" },
  { port: 8123, service: "Home Assistant", protocol: "http" },
  { port: 8181, service: "Tautulli", protocol: "http", healthPath: "/status" },
  { port: 8443, service: "HTTPS Alt", protocol: "https" },
  { port: 8686, service: "Lidarr", protocol: "http", healthPath: "/ping" },
  { port: 8989, service: "Sonarr", protocol: "http", healthPath: "/ping" },
  { port: 9000, service: "Service UI", protocol: "http" },
  { port: 9090, service: "Metrics UI", protocol: "http" },
  { port: 9696, service: "Prowlarr", protocol: "http", healthPath: "/ping" },
  { port: 32400, service: "Plex", protocol: "http", path: "/web", healthPath: "/identity" },
];

export async function pingIcmpQuick(
  target: string,
): Promise<{ ok: boolean; rttMs: number | null }> {
  try {
    const proc = Bun.spawn(["ping", "-c", "1", "-W", "1", "-n", target], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, 1600);
    const stdout = await new Response(proc.stdout).text();
    clearTimeout(timer);
    await proc.exited.catch(() => 1);

    const m = /time=([\d.]+)\s*ms/i.exec(stdout);
    if (!m) return { ok: false, rttMs: null };
    const val = Number(m[1]);
    if (!Number.isFinite(val)) return { ok: false, rttMs: null };
    return { ok: true, rttMs: Math.round(val * 10) / 10 };
  } catch {
    return { ok: false, rttMs: null };
  }
}

export async function pingIcmpHost(
  deviceId: string,
  target: string,
): Promise<PingResult> {
  const hops: PingHop[] = [];
  const rawLines: string[] = [];

  try {
    const proc = Bun.spawn(["ping", "-c", "3", "-W", "1", "-n", target], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, 6000);

    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    clearTimeout(timer);
    await proc.exited;

    const lines = `${stdout}\n${stderr}`
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    for (const line of lines) {
      rawLines.push(line);
      const m = /icmp_seq=(\d+).*?time=([\d.]+)\s*ms/i.exec(line);
      if (m) {
        hops.push({
          seq: Number(m[1]),
          via: target,
          isDirect: true,
          rttMs: Math.round(Number(m[2]) * 10) / 10,
        });
      }
    }

    const lossMatch = /(\d+(?:\.\d+)?)%\s+packet loss/i.exec(rawLines.join(" "));
    const lossPct = lossMatch
      ? Math.round(Number(lossMatch[1]))
      : hops.length === 0
        ? 100
        : Math.max(0, Math.round(((3 - hops.length) / 3) * 100));

    if (hops.length === 0) {
      return {
        deviceId,
        ok: false,
        kind: "icmp",
        target,
        minMs: null,
        avgMs: null,
        maxMs: null,
        lossPct,
        hops: [],
        rawLines,
        error: "Host unreachable / no ICMP reply",
      };
    }

    const vals = hops.map((h) => h.rttMs);
    return {
      deviceId,
      ok: true,
      kind: "icmp",
      target,
      minMs: Math.min(...vals),
      avgMs: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10,
      maxMs: Math.max(...vals),
      lossPct,
      hops,
      rawLines,
    };
  } catch (err) {
    return {
      deviceId,
      ok: false,
      kind: "icmp",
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

function checkTcpPort(ip: string, port: number, timeoutMs = 450): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, ip);
  });
}

export async function probePorts(
  deviceId: string,
  ip: string,
  customPorts?: number[],
): Promise<PortProbeResult> {
  const start = Date.now();
  const specs = customPorts?.length
    ? customPorts
        .filter((p) => Number.isInteger(p) && p > 0 && p < 65536)
        .slice(0, 32)
        .map((port) => {
          const known = DEFAULT_PROBE_PORTS.find((d) => d.port === port);
          return known ?? { port, service: `TCP/${port}`, protocol: "tcp" };
        })
    : DEFAULT_PROBE_PORTS;

  try {
    const results = await Promise.all(
      specs.map(async (spec) => {
        const isOpen = await checkTcpPort(ip, spec.port, 420);
        if (!isOpen) return null;
        const suffix = spec.path ?? "";
        let suggestedUrl: string | undefined;
        if (spec.protocol === "http") {
          suggestedUrl =
            spec.port === 80
              ? `http://${ip}${suffix}`
              : `http://${ip}:${spec.port}${suffix}`;
        } else if (spec.protocol === "https") {
          suggestedUrl =
            spec.port === 443
              ? `https://${ip}${suffix}`
              : `https://${ip}:${spec.port}${suffix}`;
        } else if (spec.protocol === "rtsp") {
          suggestedUrl = `rtsp://${ip}:${spec.port}`;
        }
        const suggestedHealthUrl =
          spec.healthPath && (spec.protocol === "http" || spec.protocol === "https")
            ? `${spec.protocol}://${ip}:${spec.port}${spec.healthPath}`
            : undefined;
        const entry: PortProbeEntry = {
          port: spec.port,
          service: spec.service,
          protocol: spec.protocol,
          suggestedUrl,
          ...(suggestedHealthUrl ? { suggestedHealthUrl } : {}),
        };
        return entry;
      }),
    );

    const openPorts = results.filter((x): x is PortProbeEntry => x !== null);
    return {
      deviceId,
      ip,
      ok: true,
      openPorts,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      deviceId,
      ip,
      ok: false,
      openPorts: [],
      durationMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function buildMagicPacket(mac: string): Buffer {
  const normalized = normalizeMac(mac);
  if (!normalized) {
    throw new Error(`Invalid MAC address: ${mac}`);
  }
  const macBytes = Buffer.from(normalized.replace(/:/g, ""), "hex");
  const packet = Buffer.alloc(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

export function deriveBroadcastIp(lanCidr: string | null): string {
  if (!lanCidr || !lanCidr.includes("/")) return "255.255.255.255";
  const [ip, prefixStr] = lanCidr.split("/");
  const prefix = Number(prefixStr);
  const parts = ip.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ||
    !Number.isInteger(prefix) ||
    prefix < 0 ||
    prefix > 32
  ) {
    return "255.255.255.255";
  }
  const ipInt =
    (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const bcast = (ipInt | (~mask >>> 0)) >>> 0;
  return [(bcast >>> 24) & 255, (bcast >>> 16) & 255, (bcast >>> 8) & 255, bcast & 255].join(
    ".",
  );
}

export async function sendWakeOnLan(
  deviceId: string,
  mac: string,
  lanCidr: string | null = null,
): Promise<WolResult> {
  const normalized = normalizeMac(mac);
  if (!normalized) {
    return { deviceId, ok: false, error: "Invalid or missing MAC address" };
  }

  const broadcastIp = deriveBroadcastIp(lanCidr);
  const packet = buildMagicPacket(normalized);

  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    socket.once("error", (err) => {
      socket.close();
      resolve({
        deviceId,
        ok: false,
        mac: normalized,
        broadcastIp,
        error: err.message,
      });
    });

    socket.bind(() => {
      try {
        socket.setBroadcast(true);
        socket.send(packet, 0, packet.length, 9, broadcastIp, (err) => {
          socket.close();
          if (err) {
            resolve({
              deviceId,
              ok: false,
              mac: normalized,
              broadcastIp,
              error: err.message,
            });
          } else {
            resolve({ deviceId, ok: true, mac: normalized, broadcastIp });
          }
        });
      } catch (err) {
        socket.close();
        resolve({
          deviceId,
          ok: false,
          mac: normalized,
          broadcastIp,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });
}
