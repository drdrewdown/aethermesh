import type {
  AetherMeshSnapshot,
  ConnectivityKind,
  DeviceRecord,
  DeviceRole,
  DeviceSource,
  HostTelemetry,
  LinkMedium,
  LinkMediumSource,
  PingResult,
  RoleSummary,
  RouterConfigInput,
  RouterStatus,
  SpeedtestState,
  TraceVantage,
  WifiBand,
} from "../shared/types.ts";
import { ROLE_ORDER } from "../shared/types.ts";
import { pingIcmpHost, pingIcmpQuick } from "./collectors/actions.ts";
import { AsusRouterCollector, type AsusClientInfo } from "./collectors/asus.ts";
import { HostCollector } from "./collectors/host.ts";
import { LanCollector, type LanSnapshot } from "./collectors/lan.ts";
import { ServiceHealthCollector } from "./collectors/services.ts";
import { SpeedtestRunner } from "./collectors/speedtest.ts";
import {
  decodeDerpRegion,
  pingTailscalePeer,
  pingTailscaleQuick,
  TailscaleCollector,
  type TailscalePeerData,
  type TailscaleSnapshot,
} from "./collectors/tailscale.ts";
import { WeatherCollector } from "./collectors/weather.ts";
import { inferRoleFromSignals, lookupVendor } from "./oui.ts";
import { normalizeMac, StateStore, type SeenDevice, type StoredOverride } from "./state.ts";

const RTT_HISTORY_LEN = 20;
const PROBE_OUTCOME_LEN = 20;
const AVAILABILITY_LEN = 24;
const AVAILABILITY_BUCKET_MS = 60_000;

export interface RttCacheEntry {
  rttMs: number | null;
  history: number[];
  outcomes: number[];
  jitterMs: number | null;
  lossPct: number | null;
}

export function computeJitterMs(history: readonly number[]): number | null {
  if (history.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < history.length; i++) {
    sum += Math.abs(history[i] - history[i - 1]);
  }
  return Math.round((sum / (history.length - 1)) * 10) / 10;
}

export function computeLossPct(outcomes: readonly number[]): number | null {
  if (outcomes.length === 0) return null;
  const lost = outcomes.filter((o) => o === 0).length;
  return Math.round((lost / outcomes.length) * 100);
}

export function computeUptimePct(availability: readonly number[]): number | null {
  if (availability.length === 0) return null;
  const up = availability.filter((v) => v === 1).length;
  return Math.round((up / availability.length) * 1000) / 10;
}

export function resolveLinkMedium(params: {
  isSelf: boolean;
  isGateway: boolean;
  role: DeviceRole;
  os: string | null;
  connectivity: ConnectivityKind;
  lanIp: string | null;
  rttMs: number | null;
  jitterMs: number | null;
  hostNicMedium: LinkMedium;
  hostNicSpeedMbps: number | null;
  routerClient: AsusClientInfo | null;
  override: StoredOverride | undefined;
}): {
  linkMedium: LinkMedium;
  linkMediumSource: LinkMediumSource;
  wifiBand: WifiBand | null;
  rssiDbm: number | null;
  linkSpeedMbps: number | null;
  meshNode: string | null;
} {
  const {
    isSelf,
    isGateway,
    role,
    os,
    connectivity,
    lanIp,
    rttMs,
    jitterMs,
    hostNicMedium,
    hostNicSpeedMbps,
    routerClient,
    override,
  } = params;

  // 1. User override always wins on medium, optional band/speed/meshNode override router/host
  if (override?.linkMedium) {
    return {
      linkMedium: override.linkMedium,
      linkMediumSource: "user",
      wifiBand: override.wifiBand ?? routerClient?.wifiBand ?? null,
      rssiDbm: override.linkMedium === "wifi" ? (routerClient?.rssiDbm ?? null) : null,
      linkSpeedMbps:
        override.linkSpeedMbps ??
        routerClient?.linkSpeedMbps ??
        (isSelf ? hostNicSpeedMbps : null),
      meshNode: override.meshNode ?? routerClient?.meshNode ?? null,
    };
  }

  // 2. Host NIC sysfs ground truth
  if (isSelf && hostNicMedium !== "unknown") {
    return {
      linkMedium: hostNicMedium,
      linkMediumSource: "host",
      wifiBand: override?.wifiBand ?? routerClient?.wifiBand ?? null,
      rssiDbm: hostNicMedium === "wifi" ? (routerClient?.rssiDbm ?? null) : null,
      linkSpeedMbps: override?.linkSpeedMbps ?? hostNicSpeedMbps ?? routerClient?.linkSpeedMbps ?? null,
      meshNode: override?.meshNode ?? routerClient?.meshNode ?? null,
    };
  }

  // 3. ASUSWRT router ground truth
  if (routerClient) {
    return {
      linkMedium: routerClient.linkMedium,
      linkMediumSource: "router",
      wifiBand: override?.wifiBand ?? routerClient.wifiBand,
      rssiDbm: routerClient.rssiDbm,
      linkSpeedMbps: override?.linkSpeedMbps ?? routerClient.linkSpeedMbps,
      meshNode: override?.meshNode ?? routerClient.meshNode,
    };
  }

  // 4. Smart automatic inference from role, OS, connectivity, and measured RTT/jitter
  const osLow = (os ?? "").toLowerCase();
  let inferred: LinkMedium = "unknown";

  if (isGateway || role === "network") {
    inferred = "wired";
  } else if (role === "mobile" || osLow === "android" || osLow === "ios") {
    inferred =
      !lanIp && (connectivity === "tailscale_relay" || connectivity === "tailscale_direct")
        ? "cellular"
        : "wifi";
  } else if (lanIp) {
    if (role === "cameras" || role === "gaming" || role === "other") {
      if (rttMs !== null && rttMs < 1.4 && (jitterMs === null || jitterMs < 0.4)) {
        inferred = "wired";
      } else {
        inferred = "wifi";
      }
    } else if (role === "compute") {
      if (rttMs !== null && rttMs < 1.6 && (jitterMs === null || jitterMs < 0.45)) {
        inferred = "wired";
      } else if (rttMs !== null && (rttMs >= 2.8 || (jitterMs !== null && jitterMs >= 0.8))) {
        inferred = "wifi";
      }
    }
  }

  return {
    linkMedium: inferred,
    linkMediumSource: "inferred",
    wifiBand: override?.wifiBand ?? null,
    rssiDbm: null,
    linkSpeedMbps: override?.linkSpeedMbps ?? null,
    meshNode: override?.meshNode ?? null,
  };
}

function normalizeName(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .toLowerCase()
    .replace(/\.local\.?$/i, "")
    .replace(/\.[a-z0-9-]+\.ts\.net\.?$/i, "")
    .replace(/[^a-z0-9]/g, "");
}

function ipFromEndpoint(addr: string | null | undefined): string | null {
  if (!addr) return null;
  const v4 = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(addr.trim());
  if (v4) return v4[1];
  return null;
}

function deterministicHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const DEMO_NAMES: Record<DeviceRole, string[]> = {
  network: ["ROUTER-MAIN", "MESH-NODE-01", "CORE-SWITCH"],
  compute: [
    "APEX-NODE-01",
    "WORKSTATION-01",
    "MACBOOK-PRO-16",
    "LINUX-DEV-02",
    "REMOTE-RIG-02",
    "HOME-LAB-SRV",
  ],
  mobile: ["PIXEL-PRO", "IPHONE-TRAVEL", "IPAD-FIELD", "MOBILE-04"],
  cameras: ["CAM-DRIVEWAY", "CAM-PATIO", "CAM-ENTRY", "NVR-UNIT"],
  gaming: ["CONSOLE-MAIN", "HANDHELD-DOCK", "STEAM-DECK", "CONSOLE-DEN"],
  other: ["IOT-NODE-01", "SENSOR-02", "PRINTER-LAN", "SMART-HUB"],
};

export function computeMergeCandidates(devices: DeviceRecord[]): void {
  const tsOnly = devices.filter(
    (d) =>
      !d.isSelf &&
      !d.isGateway &&
      d.sources.includes("tailscale") &&
      !d.sources.includes("lan"),
  );
  const lanOnly = devices.filter(
    (d) =>
      !d.isSelf &&
      !d.isGateway &&
      !d.sources.includes("tailscale") &&
      d.sources.includes("lan"),
  );

  for (const d of devices) d.mergeCandidates = [];

  const tokenize = (s: string | null | undefined): string[] => {
    if (!s) return [];
    return s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !["pro", "the", "lan", "dhcp", "android", "com", "net", "inc"].includes(t));
  };

  const scorePair = (ts: DeviceRecord, lan: DeviceRecord): string | null => {
    if (ts.mac && lan.mac && ts.mac === lan.mac) return "Exact MAC match";

    const tsNorm = normalizeName(ts.hostname || ts.name);
    const lanNorm = normalizeName(lan.hostname || lan.name);
    const tsAliasNorm = normalizeName(ts.alias);

    if (
      lanNorm.length >= 5 &&
      (tsNorm.includes(lanNorm) || (tsAliasNorm && tsAliasNorm.includes(lanNorm)))
    ) {
      return `Matches "${lan.hostname || lan.name}"`;
    }
    if (
      tsNorm.length >= 5 &&
      (lanNorm.includes(tsNorm) || (tsAliasNorm && lanNorm.includes(tsAliasNorm)))
    ) {
      return `Matches "${ts.name}"`;
    }

    const tsTokens = new Set([...tokenize(ts.name), ...tokenize(ts.hostname)]);
    const lanTokens = tokenize(`${lan.name} ${lan.hostname || ""}`);
    const shared = lanTokens.find((t) => t.length >= 4 && tsTokens.has(t));
    if (shared) return `Shared name token "${shared}"`;

    const tsOs = (ts.os ?? "").toLowerCase();
    const lanHay = `${lan.name} ${lan.hostname || ""} ${lan.vendor || ""}`.toLowerCase();
    if (tsOs === "macos" && (/\bmac\b/.test(lanHay) || /macbook|apple/.test(lanHay))) {
      return "macOS ↔ Mac/Apple on LAN";
    }
    if (tsOs === "android" && lan.role === "mobile") {
      return "Android ↔ Mobile on LAN";
    }
    if (tsOs === "ios" && /\b(iphone|ipad|ios)\b/.test(lanHay)) {
      return "iOS ↔ Apple mobile on LAN";
    }
    return null;
  };

  for (const ts of tsOnly) {
    const hits: Array<{ id: string; name: string; reason: string }> = [];
    for (const lan of lanOnly) {
      const reason = scorePair(ts, lan);
      if (reason) {
        hits.push({
          id: lan.id,
          name: `${lan.name}${lan.lanIp ? ` (${lan.lanIp})` : ""}`,
          reason,
        });
      }
    }
    if (hits.length > 0) ts.mergeCandidates = hits.slice(0, 3);
  }

  for (const lan of lanOnly) {
    const hits: Array<{ id: string; name: string; reason: string }> = [];
    for (const ts of tsOnly) {
      const reason = scorePair(ts, lan);
      if (reason) {
        hits.push({
          id: ts.id,
          name: ts.name,
          reason,
        });
      }
    }
    if (hits.length > 0) lan.mergeCandidates = hits.slice(0, 3);
  }
}

export function mergeDevices(params: {
  now: number;
  host: HostTelemetry;
  tailscale: TailscaleSnapshot;
  lan: LanSnapshot;
  overrides: Map<string, StoredOverride>;
  seenDevices?: Map<string, SeenDevice>;
  rttCache: Map<string, RttCacheEntry>;
  availabilityCache?: Map<string, number[]>;
  portsCache: Map<string, number[]>;
  routerLookup?: {
    byMac: (mac: string | null | undefined) => AsusClientInfo | null;
    byIp: (ip: string | null | undefined) => AsusClientInfo | null;
  };
}): { devices: DeviceRecord[]; gatewayId: string | null } {
  const {
    now,
    host,
    tailscale,
    lan,
    overrides,
    seenDevices,
    rttCache,
    availabilityCache,
    portsCache,
    routerLookup,
  } = params;
  const devices: DeviceRecord[] = [];
  const matchedLanIps = new Set<string>();
  const lanByIp = new Map<string, (typeof lan.neighbors)[number]>();
  const lanByMac = new Map<string, (typeof lan.neighbors)[number]>();
  const lanByNormName = new Map<string, (typeof lan.neighbors)[number]>();
  const lanIdOf = (n: (typeof lan.neighbors)[number]) => (n.mac ? `lan:${n.mac}` : `lan:${n.ip}`);

  const findRouterClient = (mac: string | null, ip: string | null): AsusClientInfo | null => {
    if (!routerLookup) return null;
    return routerLookup.byMac(mac) ?? routerLookup.byIp(ip) ?? null;
  };

  for (const n of lan.neighbors) {
    if (n.isGateway || (lan.gatewayIp && n.ip === lan.gatewayIp)) continue;
    // Skip self host duplicate LAN neighbor if ever present
    if (lan.localIp && n.ip === lan.localIp) continue;
    if (host.nicMac && n.mac && normalizeMac(n.mac) === normalizeMac(host.nicMac)) continue;

    lanByIp.set(n.ip, n);
    if (n.mac) lanByMac.set(normalizeMac(n.mac)!, n);

    const rc = findRouterClient(n.mac, n.ip);
    for (const candidateName of [n.hostname, rc?.name]) {
      const key = normalizeName(candidateName);
      if (key && key.length >= 4 && !["google", "wlan0", "iphone", "android", "mac"].includes(key)) {
        lanByNormName.set(key, n);
      }
    }
  }

  // Reverse index of explicit user merges (sourceId -> targetId)
  const mergedSourcesByTarget = new Map<string, Set<string>>();
  for (const [srcId, ov] of overrides.entries()) {
    if (!ov.mergedInto) continue;
    const set = mergedSourcesByTarget.get(ov.mergedInto) ?? new Set<string>();
    set.add(srcId);
    mergedSourcesByTarget.set(ov.mergedInto, set);
  }

  const getRtt = (id: string): RttCacheEntry =>
    rttCache.get(id) ?? {
      rttMs: null,
      history: [],
      outcomes: [],
      jitterMs: null,
      lossPct: null,
    };

  const getAvail = (id: string, online: boolean): { history: number[]; pct: number | null } => {
    const hist = availabilityCache?.get(id);
    if (hist && hist.length > 0) {
      return { history: [...hist], pct: computeUptimePct(hist) };
    }
    return { history: [online ? 1 : 0], pct: online ? 100 : 0 };
  };

  // 1. Self host
  const selfTs = tailscale.self;
  const selfId = selfTs ? selfTs.id : `host:${normalizeName(host.hostname) || "local"}`;
  const selfOv = overrides.get(selfId);
  const selfRtt = getRtt(selfId);
  const selfPorts = portsCache.get(selfId) ?? [7742];
  const selfAvail = getAvail(selfId, true);
  const selfRouterClient = findRouterClient(host.nicMac, lan.localIp);
  const selfMedium = resolveLinkMedium({
    isSelf: true,
    isGateway: false,
    role: selfOv?.role ?? "compute",
    os: selfTs?.os || "linux",
    connectivity: "self",
    lanIp: lan.localIp,
    rttMs: selfRtt.rttMs ?? 0.1,
    jitterMs: selfRtt.jitterMs,
    hostNicMedium: host.nicMedium,
    hostNicSpeedMbps: host.nicSpeedMbps,
    routerClient: selfRouterClient,
    override: selfOv,
  });

  const selfSources: DeviceSource[] = selfTs ? ["host", "tailscale"] : ["host"];
  if (selfRouterClient) selfSources.push("router");

  devices.push({
    id: selfId,
    name: selfOv?.alias || selfTs?.hostName || host.hostname,
    hostname: selfTs?.hostName || host.hostname,
    alias: selfOv?.alias ?? null,
    role: selfOv?.role ?? "compute",
    roleSource: selfOv?.role ? "user" : "auto",
    location: selfOv?.location ?? "Home LAN",
    connectivity: "self",
    online: true,
    isSelf: true,
    isGateway: false,
    os: selfTs?.os || "linux",
    vendor: "Host Server",
    mac: selfOv?.mac ?? host.nicMac,
    lanIp: lan.localIp,
    tailscaleIp: selfTs?.tailscaleIp ?? null,
    dnsName: selfTs?.dnsName ?? null,
    curAddr: null,
    relay: selfTs?.relay ?? null,
    relayRegionName: decodeDerpRegion(selfTs?.relay),
    ...selfMedium,
    rttMs: selfRtt.rttMs ?? 0.1,
    jitterMs: selfRtt.jitterMs ?? 0,
    lossPct: selfRtt.lossPct ?? 0,
    availabilityHistory: selfAvail.history,
    uptimePct: selfAvail.pct,
    rxBytes: selfTs?.rxBytes ?? 0,
    txBytes: selfTs?.txBytes ?? 0,
    rxRateBps: host.netRxBps,
    txRateBps: host.netTxBps,
    rxHistory: selfTs?.rxHistory ?? [],
    txHistory: selfTs?.txHistory ?? [],
    rttHistory: selfRtt.history.length ? [...selfRtt.history] : [0.1],
    lastSeen: now,
    lastHandshake: selfTs?.lastHandshake ?? null,
    exitNode: Boolean(selfTs?.exitNode),
    exitNodeOption: Boolean(selfTs?.exitNodeOption),
    tags: selfTs?.tags ?? [],
    openPorts: selfPorts,
    mdnsServices: [],
    bookmarks: selfOv?.bookmarks ?? [],
    notes: selfOv?.notes ?? null,
    pinned: selfOv?.pinned ?? false,
    hidden: selfOv?.hidden ?? false,
    trusted: true,
    linkedIds: [],
    mergeCandidates: [],
    atlasX: selfOv?.atlasX ?? null,
    atlasY: selfOv?.atlasY ?? null,
    sources: selfSources,
  });

  // 2. Tailscale peers (deduplicated against matching LAN neighbors — never matching gateway hairpin-NAT)
  const addTsPeer = (peer: TailscalePeerData) => {
    const ov = overrides.get(peer.id);
    const seen = seenDevices?.get(peer.id);
    const explicitSources = mergedSourcesByTarget.get(peer.id);
    const linkedIds: string[] = [];

    let lanMatch: (typeof lan.neighbors)[number] | undefined;

    // Priority 1: explicit user merge (sourceId -> peer.id)
    if (explicitSources) {
      for (const n of lan.neighbors) {
        if (n.isGateway || matchedLanIps.has(n.ip)) continue;
        const nid = lanIdOf(n);
        if (explicitSources.has(nid)) {
          if (!lanMatch) lanMatch = n;
          matchedLanIps.add(n.ip);
          linkedIds.push(nid);
        }
      }
    }

    // Priority 2: exact MAC match from override or remembered device_seen history
    if (!lanMatch) {
      for (const knownMac of [ov?.mac, seen?.lastMac]) {
        const normMac = normalizeMac(knownMac);
        if (normMac && lanByMac.has(normMac)) {
          const cand = lanByMac.get(normMac)!;
          if (!matchedLanIps.has(cand.ip)) {
            lanMatch = cand;
            break;
          }
        }
      }
    }

    // Priority 3: non-gateway curAddr IP match
    if (!lanMatch) {
      const endpointIp = ipFromEndpoint(peer.curAddr);
      if (endpointIp && endpointIp !== lan.gatewayIp && lanByIp.has(endpointIp)) {
        const cand = lanByIp.get(endpointIp)!;
        if (!matchedLanIps.has(cand.ip)) {
          lanMatch = cand;
        }
      }
    }

    // Priority 4: normalized hostname / DNS / alias match against mDNS & router names
    if (!lanMatch) {
      for (const nameCand of [peer.hostName, peer.dnsName, ov?.alias]) {
        const norm = normalizeName(nameCand);
        if (norm && lanByNormName.has(norm)) {
          const cand = lanByNormName.get(norm)!;
          if (!matchedLanIps.has(cand.ip)) {
            lanMatch = cand;
            break;
          }
        }
      }
    }

    const mac = ov?.mac ?? lanMatch?.mac ?? normalizeMac(seen?.lastMac) ?? null;
    const lanIp = lanMatch?.ip ?? null;
    const routerClient = findRouterClient(mac, lanIp);

    const sources: DeviceSource[] = ["tailscale"];
    if (lanMatch) {
      matchedLanIps.add(lanMatch.ip);
      const nid = lanIdOf(lanMatch);
      if (!linkedIds.includes(nid)) linkedIds.push(nid);
      sources.push("lan");
    }
    if (routerClient) sources.push("router");

    let connectivity: ConnectivityKind = "offline";
    if (peer.online) {
      if (lanMatch && (peer.curAddr || lanMatch.state === "REACHABLE")) {
        connectivity = "tailscale_lan";
      } else if (peer.curAddr) {
        connectivity = "tailscale_direct";
      } else {
        connectivity = "tailscale_relay";
      }
    }

    const openPorts = portsCache.get(peer.id) ?? [];
    const vendor = lanMatch?.vendor ?? routerClient?.vendor ?? lookupVendor(mac);
    const autoRole = inferRoleFromSignals({
      os: peer.os,
      hostname: peer.hostName,
      vendor,
      mdnsServices: lanMatch?.mdnsServices ?? [],
      openPorts,
      isGateway: Boolean(lanMatch?.isGateway),
    });
    const role = ov?.role ?? autoRole;

    const rtt = getRtt(peer.id);
    const avail = getAvail(peer.id, peer.online);
    const medium = resolveLinkMedium({
      isSelf: false,
      isGateway: Boolean(lanMatch?.isGateway),
      role,
      os: peer.os,
      connectivity,
      lanIp,
      rttMs: rtt.rttMs,
      jitterMs: rtt.jitterMs,
      hostNicMedium: "unknown",
      hostNicSpeedMbps: null,
      routerClient,
      override: ov,
    });

    const regionName = decodeDerpRegion(peer.relay);
    const defaultLoc = lanMatch
      ? "Home LAN"
      : peer.online
        ? peer.curAddr
          ? "Remote Tailnet"
          : `DERP · ${regionName || peer.relay?.toUpperCase() || "Relay"}`
        : null;

    devices.push({
      id: peer.id,
      name: ov?.alias || peer.hostName,
      hostname: peer.hostName,
      alias: ov?.alias ?? null,
      role,
      roleSource: ov?.role ? "user" : "auto",
      location: ov?.location ?? defaultLoc,
      connectivity,
      online: peer.online,
      isSelf: false,
      isGateway: Boolean(lanMatch?.isGateway),
      os: peer.os,
      vendor,
      mac,
      lanIp,
      tailscaleIp: peer.tailscaleIp,
      dnsName: peer.dnsName,
      curAddr: peer.curAddr,
      relay: peer.relay,
      relayRegionName: regionName,
      ...medium,
      rttMs: rtt.rttMs,
      jitterMs: rtt.jitterMs,
      lossPct: rtt.lossPct,
      availabilityHistory: avail.history,
      uptimePct: avail.pct,
      rxBytes: peer.rxBytes,
      txBytes: peer.txBytes,
      rxRateBps: peer.rxRateBps,
      txRateBps: peer.txRateBps,
      rxHistory: peer.rxHistory,
      txHistory: peer.txHistory,
      rttHistory: [...rtt.history],
      lastSeen: peer.lastSeen,
      lastHandshake: peer.lastHandshake,
      exitNode: peer.exitNode,
      exitNodeOption: peer.exitNodeOption,
      tags: peer.tags,
      openPorts,
      mdnsServices: lanMatch?.mdnsServices ?? [],
      bookmarks: ov?.bookmarks ?? [],
      notes: ov?.notes ?? null,
      pinned: ov?.pinned ?? false,
      hidden: ov?.hidden ?? false,
      trusted: Boolean(lanMatch?.isGateway) || Boolean(ov?.trusted),
      linkedIds,
      mergeCandidates: [],
      atlasX: ov?.atlasX ?? null,
      atlasY: ov?.atlasY ?? null,
      sources,
    });
  };

  for (const peer of tailscale.peers) addTsPeer(peer);

  // 3. Remaining LAN-only neighbors
  let gatewayId: string | null = null;
  for (const n of lan.neighbors) {
    if (matchedLanIps.has(n.ip)) {
      if (n.isGateway) {
        const hit = devices.find((d) => d.lanIp === n.ip);
        if (hit) gatewayId = hit.id;
      }
      continue;
    }

    const id = n.mac ? `lan:${n.mac}` : `lan:${n.ip}`;
    if (n.isGateway) gatewayId = id;
    const ov = overrides.get(id);
    // Support explicit LAN-into-LAN or LAN-into-any merges
    if (ov?.mergedInto && !n.isGateway) {
      const target = devices.find((d) => d.id === ov.mergedInto);
      if (target) {
        if (!target.linkedIds.includes(id)) target.linkedIds.push(id);
        if (!target.mac && n.mac) target.mac = n.mac;
        if (!target.lanIp) target.lanIp = n.ip;
        if (!target.sources.includes("lan")) target.sources.push("lan");
        continue;
      }
    }
    const mac = ov?.mac ?? n.mac;
    const routerClient = findRouterClient(mac, n.ip);
    const openPorts = portsCache.get(id) ?? [];
    const vendor =
      n.vendor && n.vendor !== "Randomized MAC"
        ? n.vendor
        : routerClient?.vendor ?? n.vendor ?? (n.isGateway ? "ASUSTek Gateway" : lookupVendor(mac));
    const hostname = n.hostname || routerClient?.name || null;

    const autoRole = inferRoleFromSignals({
      hostname: [hostname, routerClient?.dpiDevice].filter(Boolean).join(" "),
      vendor,
      mdnsServices: n.mdnsServices,
      openPorts,
      isGateway: n.isGateway,
    });
    const role = ov?.role ?? autoRole;
    const online = n.state !== "FAILED";
    const rtt = getRtt(id);
    const avail = getAvail(id, online);

    const medium = resolveLinkMedium({
      isSelf: false,
      isGateway: n.isGateway,
      role,
      os: null,
      connectivity: "lan",
      lanIp: n.ip,
      rttMs: rtt.rttMs,
      jitterMs: rtt.jitterMs,
      hostNicMedium: "unknown",
      hostNicSpeedMbps: null,
      routerClient,
      override: ov,
    });

    const displayName =
      ov?.alias ||
      hostname ||
      (n.isGateway ? "Router Gateway" : null) ||
      (vendor && vendor !== "Randomized MAC"
        ? `${vendor} (${n.ip.split(".").pop()})`
        : `LAN-${n.ip.split(".").pop()}`);

    const sources: DeviceSource[] = ["lan"];
    if (routerClient) sources.push("router");

    devices.push({
      id,
      name: displayName,
      hostname,
      alias: ov?.alias ?? null,
      role,
      roleSource: ov?.role ? "user" : "auto",
      location: ov?.location ?? "Home LAN",
      connectivity: "lan",
      online,
      isSelf: false,
      isGateway: n.isGateway,
      os: null,
      vendor,
      mac,
      lanIp: n.ip,
      tailscaleIp: null,
      dnsName: null,
      curAddr: null,
      relay: null,
      relayRegionName: null,
      ...medium,
      rttMs: rtt.rttMs,
      jitterMs: rtt.jitterMs,
      lossPct: rtt.lossPct,
      availabilityHistory: avail.history,
      uptimePct: avail.pct,
      rxBytes: 0,
      txBytes: 0,
      rxRateBps: 0,
      txRateBps: 0,
      rxHistory: [],
      txHistory: [],
      rttHistory: [...rtt.history],
      lastSeen: now,
      lastHandshake: null,
      exitNode: false,
      exitNodeOption: false,
      tags: n.isGateway ? ["gateway"] : [],
      openPorts,
      mdnsServices: n.mdnsServices,
      bookmarks:
        ov?.bookmarks ??
        (n.isGateway
          ? [{ label: "Router UI", url: `http://${n.ip}`, protocol: "http", port: 80 }]
          : []),
      notes: ov?.notes ?? null,
      pinned: ov?.pinned ?? false,
      hidden: ov?.hidden ?? false,
      trusted: n.isGateway || Boolean(ov?.trusted),
      linkedIds: [],
      mergeCandidates: [],
      atlasX: ov?.atlasX ?? null,
      atlasY: ov?.atlasY ?? null,
      sources,
    });
  }

  computeMergeCandidates(devices);

  devices.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    if (a.isGateway !== b.isGateway) return a.isGateway ? -1 : 1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.online !== b.online) return a.online ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { devices, gatewayId };
}

export function computeRoleSummaries(devices: DeviceRecord[]): RoleSummary[] {
  const visible = devices.filter((d) => !d.hidden);
  return ROLE_ORDER.map((role) => {
    const group = visible.filter((d) => d.role === role);
    const online = group.filter((d) => d.online);
    const direct = online.filter(
      (d) =>
        d.connectivity === "tailscale_direct" ||
        d.connectivity === "tailscale_lan" ||
        d.connectivity === "self",
    ).length;
    const relay = online.filter((d) => d.connectivity === "tailscale_relay").length;
    const rtts = online
      .map((d) => d.rttMs)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    const avgRttMs =
      rtts.length > 0
        ? Math.round((rtts.reduce((a, b) => a + b, 0) / rtts.length) * 10) / 10
        : null;
    const totalRxBps = group.reduce((a, d) => a + d.rxRateBps, 0);
    const totalTxBps = group.reduce((a, d) => a + d.txRateBps, 0);
    return {
      role,
      online: online.length,
      total: group.length,
      direct,
      relay,
      avgRttMs,
      totalRxBps,
      totalTxBps,
    };
  });
}

export function redactSnapshot(snapshot: AetherMeshSnapshot): AetherMeshSnapshot {
  const roleIdx: Record<DeviceRole, number> = {
    network: 0,
    compute: 0,
    mobile: 0,
    cameras: 0,
    gaming: 0,
    other: 0,
  };
  const nameMap = new Map<string, string>();
  const idMap = new Map<string, string>();

  const redactedDevices = snapshot.devices.map((d, i) => {
    const h = deterministicHash(d.id);
    const pool = DEMO_NAMES[d.role];
    const idx = roleIdx[d.role]++;
    const safeName =
      d.isSelf
        ? "AETHERMESH-HOST"
        : d.isGateway
          ? "ASUS-MAIN-ROUTER"
          : pool[idx % pool.length] + (idx >= pool.length ? `-${idx + 1}` : "");

    const safeId = `demo:${i}`;
    nameMap.set(d.id, safeName);
    idMap.set(d.id, safeId);
    const macOctets = [
      "02",
      "A7",
      ((h >>> 16) & 0xff).toString(16).padStart(2, "0").toUpperCase(),
      ((h >>> 8) & 0xff).toString(16).padStart(2, "0").toUpperCase(),
      (h & 0xff).toString(16).padStart(2, "0").toUpperCase(),
      ((i * 17 + 3) & 0xff).toString(16).padStart(2, "0").toUpperCase(),
    ].join(":");

    const safeLanIp = d.lanIp ? `10.42.0.${(i + 1) % 250 || 2}` : null;
    const safeTsIp = d.tailscaleIp ? `100.64.0.${(i + 10) % 240 || 10}` : null;
    const slug = safeName.toLowerCase().replace(/[^a-z0-9-]/g, "-");

    return {
      ...d,
      id: safeId,
      name: safeName,
      hostname: slug,
      alias: null,
      mac: d.mac ? macOctets : null,
      lanIp: safeLanIp,
      tailscaleIp: safeTsIp,
      dnsName: d.dnsName ? `${slug}.demo-net.ts.net` : null,
      curAddr: d.curAddr ? `203.0.113.${(i * 7 + 11) % 240}:41641` : null,
      notes: d.notes ? "[redacted in demo mode]" : null,
      meshNode: d.meshNode ? (i % 2 === 0 ? "Main Router" : "Mesh Node") : null,
      linkedIds: d.linkedIds.map((_, li) => `demo:link-${li}`),
      mergeCandidates: [],
      bookmarks: d.bookmarks.map((b, bi) => ({
        ...b,
        url: `${b.protocol || "http"}://${safeLanIp || safeTsIp || "demo.local"}${b.port ? `:${b.port}` : ""}`,
        label: b.label || `Service ${bi + 1}`,
      })),
    };
  });

  const redactedAlerts = snapshot.alerts.map((a) => {
    const safeDev = a.deviceId ? nameMap.get(a.deviceId) : undefined;
    return {
      ...a,
      deviceId: a.deviceId ? (idMap.get(a.deviceId) ?? "demo:alert") : undefined,
      detail: safeDev
        ? `${safeDev} · telemetry updated`
        : a.detail.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "x.x.x.x"),
    };
  });

  const redactedRouter: RouterStatus = {
    ...snapshot.router,
    host: snapshot.router.host ? "10.42.0.1" : null,
    meshNodes: snapshot.router.meshNodes.map((n, idx) => ({
      ...n,
      name: n.isMain ? "Main Router" : `Mesh Node ${idx}`,
      mac: n.mac ? `02:A7:00:00:00:${(idx + 1).toString(16).padStart(2, "0").toUpperCase()}` : null,
      ip: n.ip ? `10.42.0.${idx === 0 ? 1 : 2 + idx}` : null,
    })),
  };

  const redactedServices = snapshot.services.map((s, idx) => {
    let safeUrl = "https://demo-host.local";
    try {
      const u = new URL(s.url);
      safeUrl = `${u.protocol}//demo-host.local${u.port ? `:${u.port}` : ""}`;
    } catch {
      const pm = /:(\d{1,5})$/.exec(s.url);
      safeUrl = pm ? `http://demo-host.local:${pm[1]}` : "http://demo-host.local";
    }
    return {
      ...s,
      name: `SERVICE-${String(idx + 1).padStart(2, "0")}`,
      deviceId: s.deviceId ? (idMap.get(s.deviceId) ?? null) : null,
      deviceName: s.deviceId ? (nameMap.get(s.deviceId) ?? "DEMO-NODE") : null,
      url: safeUrl,
      healthUrl: null,
      lastError: s.lastError ? "Connection error" : null,
    };
  });

  const redactedSpeedtest: SpeedtestState = {
    ...snapshot.speedtest,
    latest: snapshot.speedtest.latest
      ? { ...snapshot.speedtest.latest, serverLocation: "DEMO" }
      : null,
    history: snapshot.speedtest.history.map((h) => ({ ...h, serverLocation: "DEMO" })),
    lastError: snapshot.speedtest.lastError ? "Speedtest error" : null,
  };

  let remoteIdx = 0;
  const redactedVantages: TraceVantage[] = snapshot.traceVantages.map((v) => {
    if (v.kind === "local") {
      return {
        ...v,
        label: "AETHERMESH-HOST",
      };
    }
    remoteIdx++;
    const tag = String(remoteIdx).padStart(2, "0");
    return {
      ...v,
      label: `REMOTE-VANTAGE-${tag}`,
      sshTarget: `probe@demo-node-${tag}`,
      sshPort: null,
    };
  });

  return {
    ...snapshot,
    host: {
      ...snapshot.host,
      hostname: "AETHERMESH-HOST",
      iface: snapshot.host.iface ? "eth0" : null,
      nicMac: snapshot.host.nicMac ? "02:A7:00:00:00:FE" : null,
    },
    gatewayId: snapshot.gatewayId ? (idMap.get(snapshot.gatewayId) ?? null) : null,
    gatewayIp: snapshot.gatewayIp ? "10.42.0.1" : null,
    lanCidr: snapshot.lanCidr ? "10.42.0.0/24" : null,
    tailnetName: snapshot.tailnetName ? "demo-net.ts.net" : null,
    router: redactedRouter,
    weather: { ...snapshot.weather, ispTarget: "1.1.1.1" },
    devices: redactedDevices,
    alerts: redactedAlerts,
    services: redactedServices,
    speedtest: redactedSpeedtest,
    traceVantages: redactedVantages,
    demoMode: true,
  };
}

export class AetherMeshAggregator {
  private hostCollector = new HostCollector();
  private tailscaleCollector = new TailscaleCollector();
  private lanCollector = new LanCollector();
  private routerCollector = new AsusRouterCollector();
  private weatherCollector = new WeatherCollector();
  private serviceCollector = new ServiceHealthCollector();
  private speedtestRunner: SpeedtestRunner;
  private rttCache = new Map<string, RttCacheEntry>();
  private availabilityCache = new Map<string, number[]>();
  private lastAvailSampleTs = 0;
  private portsCache = new Map<string, number[]>();
  private prevState = new Map<string, { online: boolean; connectivity: ConnectivityKind; name: string }>();
  private initializedTransitions = false;
  private latestSnapshot: AetherMeshSnapshot;

  private sseListeners = new Set<(snap: AetherMeshSnapshot) => void>();
  private hostTimer: Timer | null = null;
  private tsTimer: Timer | null = null;
  private lanTimer: Timer | null = null;
  private routerTimer: Timer | null = null;
  private weatherTimer: Timer | null = null;
  private serviceTimer: Timer | null = null;
  private probeTimer: Timer | null = null;
  private probeInFlight = false;
  private probeCursor = 0;
  private idleTimer: Timer | null = null;

  constructor(private store: StateStore) {
    this.speedtestRunner = new SpeedtestRunner(
      this.store,
      () => {
        this.rebuildSnapshot(false);
      },
      (result) => {
        this.store.addAlert({
          tone: "cyan",
          title: "SPEEDTEST COMPLETE",
          detail: `↓ ${result.downloadMbps} / ↑ ${result.uploadMbps} Mbps · Grade ${result.bufferbloatGrade}${result.serverLocation ? ` (${result.serverLocation})` : ""}`,
        });
      },
    );
    const host = this.hostCollector.collect(null);
    this.latestSnapshot = {
      ts: Date.now(),
      host,
      gatewayId: null,
      gatewayIp: null,
      lanCidr: null,
      tailnetName: null,
      tailscaleRunning: false,
      router: this.routerCollector.getStatus(),
      weather: this.weatherCollector.getTelemetry(),
      devices: [],
      roleSummaries: computeRoleSummaries([]),
      alerts: this.store.listAlerts(40),
      services: [],
      speedtest: this.speedtestRunner.getState(),
      traceVantages: [],
      demoMode: false,
      lastLanScanTs: null,
      scanning: false,
    };
  }

  async warmStart(): Promise<void> {
    const tasks: Array<Promise<unknown>> = [
      this.tailscaleCollector.collect(),
      this.lanCollector.collect(false),
    ];
    if (this.routerCollector.isConfigured()) {
      tasks.push(this.routerCollector.collect());
    }
    await Promise.all(tasks);
    this.rebuildSnapshot(true);
    void this.runWeatherSample();
    this.startIdleHeartbeat();
  }

  private computeRemoteTailnetAvgRtt(): number | null {
    const rtts = this.latestSnapshot.devices
      .filter(
        (d) =>
          !d.isSelf &&
          !d.hidden &&
          d.online &&
          d.sources.includes("tailscale") &&
          d.rttMs !== null &&
          Number.isFinite(d.rttMs),
      )
      .map((d) => d.rttMs as number);
    if (rtts.length === 0) return null;
    return Math.round((rtts.reduce((a, b) => a + b, 0) / rtts.length) * 10) / 10;
  }

  private async runWeatherSample(): Promise<void> {
    const gwIp = this.lanCollector.getLast().gatewayIp;
    const { transition } = await this.weatherCollector.sample(
      gwIp,
      this.computeRemoteTailnetAvgRtt(),
    );
    if (transition === "isp_down") {
      this.store.addAlert({
        tone: "bear",
        title: "ISP LINK DROP",
        detail: "External probe to 1.1.1.1 / 8.8.8.8 timed out",
      });
    } else if (transition === "isp_spike") {
      const w = this.weatherCollector.getTelemetry();
      this.store.addAlert({
        tone: "amb",
        title: "ISP LATENCY SPIKE",
        detail: `${w.ispTarget} spiked to ${w.ispRttMs ?? "?"} ms`,
      });
    } else if (transition === "isp_recovered") {
      const w = this.weatherCollector.getTelemetry();
      this.store.addAlert({
        tone: "cyan",
        title: "ISP LINK RECOVERED",
        detail: `${w.ispTarget} responding at ${w.ispRttMs ?? "?"} ms`,
      });
    }
    this.rebuildSnapshot(false);
  }

  mergeDeviceNodes(sourceId: string, targetId: string): AetherMeshSnapshot {
    const src = this.latestSnapshot.devices.find((d) => d.id === sourceId);
    const dst = this.latestSnapshot.devices.find((d) => d.id === targetId);
    this.store.mergeDevice(sourceId, targetId, src?.mac ?? null);
    this.store.addAlert({
      tone: "cyan",
      title: "NODES MERGED",
      detail: `${src?.name ?? sourceId} merged into ${dst?.name ?? targetId}`,
      deviceId: targetId,
    });
    return this.rebuildSnapshot(false);
  }

  unlinkDeviceNodes(deviceId: string): AetherMeshSnapshot {
    const count = this.store.unlinkChildrenOf(deviceId);
    if (count > 0) {
      this.store.addAlert({
        tone: "pur",
        title: "NODES UNLINKED",
        detail: `Separated ${count} linked identity record(s)`,
        deviceId,
      });
    }
    return this.rebuildSnapshot(false);
  }

  resetAtlasLayout(): AetherMeshSnapshot {
    this.store.clearAtlasPositions();
    return this.rebuildSnapshot(false);
  }

  trustAllVisible(): { count: number; snapshot: AetherMeshSnapshot } {
    const ids = this.latestSnapshot.devices
      .filter((d) => !d.hidden && !d.isSelf && !d.isGateway)
      .map((d) => d.id);
    const count = this.store.trustDevices(ids);
    this.store.addAlert({
      tone: "cyan",
      title: "WATCHTOWER BASELINE SAVED",
      detail: `Marked ${count} active devices as trusted`,
    });
    return { count, snapshot: this.rebuildSnapshot(false) };
  }

  getSnapshot(demo = false): AetherMeshSnapshot {
    return demo ? redactSnapshot(this.latestSnapshot) : this.latestSnapshot;
  }

  getRouterStatus(): RouterStatus {
    return this.routerCollector.getStatus();
  }

  async configureRouter(
    input: RouterConfigInput,
  ): Promise<{ ok: boolean; status: RouterStatus; snapshot: AetherMeshSnapshot; error?: string }> {
    const res = await this.routerCollector.testAndSaveConfig(input);
    const snap = this.rebuildSnapshot(false);
    if (res.ok) {
      this.store.addAlert({
        tone: "cyan",
        title: "ROUTER LINK CONNECTED",
        detail: `${res.status.model ?? "ASUS Router"} · ${res.status.clientCount} clients synced`,
      });
      if (this.sseListeners.size > 0 && !this.routerTimer) {
        this.startRouterTimer();
      }
      return { ok: true, status: res.status, snapshot: this.rebuildSnapshot(false) };
    }
    return { ok: false, status: res.status, snapshot: snap, error: res.error };
  }

  clearRouterConfig(): { status: RouterStatus; snapshot: AetherMeshSnapshot } {
    if (this.routerTimer) {
      clearInterval(this.routerTimer);
      this.routerTimer = null;
    }
    const status = this.routerCollector.clearConfig();
    const snapshot = this.rebuildSnapshot(false);
    return { status, snapshot };
  }

  getClientCount(): number {
    return this.sseListeners.size;
  }

  subscribe(cb: (snap: AetherMeshSnapshot) => void): () => void {
    const wasEmpty = this.sseListeners.size === 0;
    this.sseListeners.add(cb);
    if (wasEmpty) {
      this.stopIdleHeartbeat();
      this.startActivePolling();
      void this.refreshAllLight();
    }
    return () => {
      this.sseListeners.delete(cb);
      if (this.sseListeners.size === 0) {
        this.stopActivePolling();
        this.startIdleHeartbeat();
      }
    };
  }

  private startIdleHeartbeat(): void {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      void this.refreshAllLight();
    }, 60_000);
  }

  private stopIdleHeartbeat(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private startRouterTimer(): void {
    if (this.routerTimer || !this.routerCollector.isConfigured()) return;
    this.routerTimer = setInterval(() => {
      if (!this.routerCollector.isConfigured()) return;
      void this.routerCollector.collect().then(() => this.rebuildSnapshot(false));
    }, 20_000);
  }

  getTraceVantages(): TraceVantage[] {
    const local: TraceVantage = {
      id: "local",
      label: this.latestSnapshot.host.hostname || "Local Host",
      kind: "local",
      sshTarget: null,
      sshPort: null,
      tripPath: "trip",
      createdAt: 0,
    };
    const remote: TraceVantage[] = this.store.listTraceVantages().map((v) => ({
      id: v.id,
      label: v.label,
      kind: "ssh",
      sshTarget: v.sshTarget,
      sshPort: v.sshPort,
      tripPath: v.tripPath,
      createdAt: v.createdAt,
    }));
    return [local, ...remote];
  }

  async runServiceChecks(): Promise<AetherMeshSnapshot> {
    const services = this.store.listServices();
    const transitions = await this.serviceCollector.checkAll(services);
    for (const tr of transitions) {
      if (tr.transition === "down") {
        this.store.addAlert({
          tone: "bear",
          title: "SERVICE DOWN",
          detail: `${tr.service.name} failed health check`,
          deviceId: tr.service.deviceId ?? undefined,
        });
      } else {
        this.store.addAlert({
          tone: "bull",
          title: "SERVICE RECOVERED",
          detail: `${tr.service.name} is responding again`,
          deviceId: tr.service.deviceId ?? undefined,
        });
      }
    }
    return this.rebuildSnapshot(false);
  }

  startSpeedtest(): { started: boolean; state: SpeedtestState } {
    const started = this.speedtestRunner.start();
    return { started, state: this.speedtestRunner.getState() };
  }

  private startActivePolling(): void {
    if (this.hostTimer) return;
    this.hostTimer = setInterval(() => {
      this.rebuildSnapshot(false);
    }, 3_000);
    this.tsTimer = setInterval(() => {
      void this.tailscaleCollector.collect().then(() => this.rebuildSnapshot(true));
    }, 5_000);
    this.lanTimer = setInterval(() => {
      void this.lanCollector.collect(false).then(() => this.rebuildSnapshot(true));
    }, 15_000);
    this.startRouterTimer();
    this.weatherTimer = setInterval(() => {
      void this.runWeatherSample();
    }, 10_000);
    this.serviceTimer = setInterval(() => {
      void this.runServiceChecks();
    }, 30_000);
    if (this.store.listServices().length > 0) {
      void this.runServiceChecks();
    }
    this.probeTimer = setInterval(() => {
      void this.runNextStaggeredProbe();
    }, 2_500);
  }

  private stopActivePolling(): void {
    if (this.hostTimer) clearInterval(this.hostTimer);
    if (this.tsTimer) clearInterval(this.tsTimer);
    if (this.lanTimer) clearInterval(this.lanTimer);
    if (this.routerTimer) clearInterval(this.routerTimer);
    if (this.weatherTimer) clearInterval(this.weatherTimer);
    if (this.serviceTimer) clearInterval(this.serviceTimer);
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.hostTimer = null;
    this.tsTimer = null;
    this.lanTimer = null;
    this.routerTimer = null;
    this.weatherTimer = null;
    this.serviceTimer = null;
    this.probeTimer = null;
  }

  private async runNextStaggeredProbe(): Promise<void> {
    if (this.probeInFlight || this.sseListeners.size === 0) return;
    const candidates = this.latestSnapshot.devices.filter(
      (d) =>
        !d.isSelf &&
        !d.hidden &&
        d.online &&
        Boolean(d.lanIp || (d.sources.includes("tailscale") && d.tailscaleIp)),
    );
    if (candidates.length === 0) return;

    const target = candidates[this.probeCursor % candidates.length];
    this.probeCursor = (this.probeCursor + 1) % Math.max(1, candidates.length);
    this.probeInFlight = true;
    try {
      if (target.lanIp) {
        const res = await pingIcmpQuick(target.lanIp);
        this.recordProbeOutcome(target.id, res.ok, res.rttMs);
      } else if (target.sources.includes("tailscale") && target.tailscaleIp) {
        const res = await pingTailscaleQuick(target.tailscaleIp);
        this.recordProbeOutcome(target.id, res.ok, res.rttMs);
      }
    } finally {
      this.probeInFlight = false;
    }
  }

  async refreshAllLight(): Promise<AetherMeshSnapshot> {
    const tasks: Array<Promise<unknown>> = [
      this.tailscaleCollector.collect(),
      this.lanCollector.collect(false),
    ];
    if (this.routerCollector.isConfigured()) {
      tasks.push(this.routerCollector.collect());
    }
    await Promise.all(tasks);
    return this.rebuildSnapshot(true);
  }

  private rebuildSnapshot(checkTransitions: boolean): AetherMeshSnapshot {
    const now = Date.now();
    const lan = this.lanCollector.getLast();
    const tailscale = this.tailscaleCollector.getLast();
    const host = this.hostCollector.collect(lan.defaultIface);
    const overrides = this.store.loadOverrides();
    const seenDevices = this.store.loadSeenDevices();

    const { devices, gatewayId } = mergeDevices({
      now,
      host,
      tailscale,
      lan,
      overrides,
      seenDevices,
      rttCache: this.rttCache,
      availabilityCache: this.availabilityCache,
      portsCache: this.portsCache,
      routerLookup: {
        byMac: (mac) => this.routerCollector.getClientByMac(mac),
        byIp: (ip) => this.routerCollector.getClientByIp(ip),
      },
    });

    // Record availability heartbeat buckets every 60s (or first run)
    if (this.lastAvailSampleTs === 0 || now - this.lastAvailSampleTs >= AVAILABILITY_BUCKET_MS) {
      this.lastAvailSampleTs = now;
      for (const d of devices) {
        const arr = this.availabilityCache.get(d.id) ?? [];
        arr.push(d.online ? 1 : 0);
        if (arr.length > AVAILABILITY_LEN) arr.shift();
        this.availabilityCache.set(d.id, arr);
        d.availabilityHistory = [...arr];
        d.uptimePct = computeUptimePct(arr);
      }
    }

    if (checkTransitions) {
      for (const d of devices) {
        const isFirstSeen = this.store.recordSeen({
          deviceId: d.id,
          ts: now,
          ip: d.lanIp ?? d.tailscaleIp,
          mac: d.mac,
          hostname: d.hostname,
          vendor: d.vendor,
        });

        const prev = this.prevState.get(d.id);
        if (this.initializedTransitions) {
          if (!prev && isFirstSeen && !d.isSelf) {
            this.store.addAlert({
              tone: d.trusted ? "cyan" : "amb",
              title: d.trusted ? "NEW DEVICE DISCOVERED" : "UNKNOWN DEVICE JOINED",
              detail: `${d.name}${d.vendor ? ` · ${d.vendor}` : ""}${d.lanIp ? ` · ${d.lanIp}` : ""}`,
              deviceId: d.id,
              ts: now,
            });
          } else if (prev) {
            if (!prev.online && d.online) {
              this.store.addAlert({
                tone: "bull",
                title: "NODE ONLINE",
                detail: `${d.name} rejoined via ${d.connectivity.replace("_", " ").toUpperCase()}`,
                deviceId: d.id,
                ts: now,
              });
            } else if (prev.online && !d.online) {
              this.store.addAlert({
                tone: "bear",
                title: "NODE OFFLINE",
                detail: `${d.name} stopped responding`,
                deviceId: d.id,
                ts: now,
              });
            } else if (
              prev.connectivity === "tailscale_direct" &&
              d.connectivity === "tailscale_relay"
            ) {
              this.store.addAlert({
                tone: "amb",
                title: "DERP RELAY FALLBACK",
                detail: `${d.name} switched to relay (${d.relayRegionName || d.relay?.toUpperCase() || "DERP"})`,
                deviceId: d.id,
                ts: now,
              });
            } else if (
              prev.connectivity === "tailscale_relay" &&
              (d.connectivity === "tailscale_direct" || d.connectivity === "tailscale_lan")
            ) {
              this.store.addAlert({
                tone: "cyan",
                title: "DIRECT TUNNEL LOCKED",
                detail: `${d.name} upgraded to direct path`,
                deviceId: d.id,
                ts: now,
              });
            }
          }
        }
        this.prevState.set(d.id, {
          online: d.online,
          connectivity: d.connectivity,
          name: d.name,
        });
      }
      if (!this.initializedTransitions && devices.length > 0) {
        this.initializedTransitions = true;
        if (this.store.listAlerts(1).length === 0) {
          this.store.addAlert({
            tone: "cyan",
            title: "DECK INITIALIZED",
            detail: `Monitoring ${devices.filter((d) => d.online).length}/${devices.length} nodes across LAN & Tailnet`,
            ts: now,
          });
        }
      }
    }

    const deviceNameMap = new Map<string, string>();
    for (const d of devices) deviceNameMap.set(d.id, d.name);

    const snap: AetherMeshSnapshot = {
      ts: now,
      host,
      gatewayId,
      gatewayIp: lan.gatewayIp,
      lanCidr: lan.lanCidr,
      tailnetName: tailscale.tailnetName,
      tailscaleRunning: tailscale.running,
      router: this.routerCollector.getStatus(),
      weather: this.weatherCollector.getTelemetry(),
      devices,
      roleSummaries: computeRoleSummaries(devices),
      alerts: this.store.listAlerts(40),
      services: this.serviceCollector.hydrate(this.store.listServices(), deviceNameMap),
      speedtest: this.speedtestRunner.getState(),
      traceVantages: this.getTraceVantages(),
      demoMode: false,
      lastLanScanTs: this.lanCollector.getLastSweepTs(),
      scanning: this.lanCollector.isSweeping(),
    };

    this.latestSnapshot = snap;
    for (const cb of this.sseListeners) {
      try {
        cb(snap);
      } catch {
        // ignore dropped subscriber
      }
    }
    return snap;
  }

  recordProbeOutcome(deviceId: string, ok: boolean, rttMs: number | null): void {
    const cur: RttCacheEntry = this.rttCache.get(deviceId) ?? {
      rttMs: null,
      history: [],
      outcomes: [],
      jitterMs: null,
      lossPct: null,
    };

    cur.outcomes.push(ok ? 1 : 0);
    if (cur.outcomes.length > PROBE_OUTCOME_LEN) cur.outcomes.shift();
    cur.lossPct = computeLossPct(cur.outcomes);

    if (ok && rttMs !== null && Number.isFinite(rttMs)) {
      cur.rttMs = Math.round(rttMs * 10) / 10;
      cur.history.push(cur.rttMs);
      if (cur.history.length > RTT_HISTORY_LEN) cur.history.shift();
      cur.jitterMs = computeJitterMs(cur.history);
    }

    this.rttCache.set(deviceId, cur);
    this.rebuildSnapshot(false);
  }

  recordRtt(deviceId: string, rttMs: number | null): void {
    this.recordProbeOutcome(deviceId, rttMs !== null && Number.isFinite(rttMs), rttMs);
  }

  recordOpenPorts(deviceId: string, ports: number[]): void {
    this.portsCache.set(deviceId, [...ports]);
    this.rebuildSnapshot(false);
  }

  async runLanScan(): Promise<{ ran: boolean; cooldownRemainingMs: number; snapshot: AetherMeshSnapshot }> {
    const startSnap = { ...this.latestSnapshot, scanning: true };
    this.latestSnapshot = startSnap;
    for (const cb of this.sseListeners) cb(startSnap);

    const res = await this.lanCollector.triggerLanSweep();
    const rebuilt = this.rebuildSnapshot(true);
    if (res.ran) {
      this.store.addAlert({
        tone: "pur",
        title: "LAN SWEEP COMPLETE",
        detail: `Refreshed ${rebuilt.devices.filter((d) => d.sources.includes("lan")).length} local neighbors`,
      });
      return {
        ran: true,
        cooldownRemainingMs: 0,
        snapshot: this.rebuildSnapshot(false),
      };
    }
    return {
      ran: false,
      cooldownRemainingMs: res.cooldownRemainingMs,
      snapshot: rebuilt,
    };
  }

  async pingDevice(deviceId: string): Promise<PingResult | null> {
    const device = this.latestSnapshot.devices.find((d) => d.id === deviceId);
    if (!device) return null;

    if (device.sources.includes("tailscale") && device.tailscaleIp && !device.isSelf) {
      const tsRes = await pingTailscalePeer(device.id, device.tailscaleIp);
      if (tsRes.ok && tsRes.avgMs !== null) {
        this.recordProbeOutcome(device.id, true, tsRes.avgMs);
        return tsRes;
      }
      if (device.lanIp) {
        const icmp = await pingIcmpHost(device.id, device.lanIp);
        this.recordProbeOutcome(device.id, icmp.ok, icmp.avgMs);
        return {
          ...icmp,
          rawLines: [...tsRes.rawLines, "--- LAN fallback ---", ...icmp.rawLines],
        };
      }
      this.recordProbeOutcome(device.id, false, null);
      return tsRes;
    }

    const ip = device.lanIp || device.tailscaleIp;
    if (!ip) {
      return {
        deviceId: device.id,
        ok: false,
        kind: "icmp",
        target: device.name,
        minMs: null,
        avgMs: null,
        maxMs: null,
        lossPct: 100,
        hops: [],
        rawLines: [],
        error: "Device has no reachable IP address",
      };
    }
    const res = await pingIcmpHost(device.id, ip);
    this.recordProbeOutcome(device.id, res.ok, res.avgMs);
    return res;
  }

  getLanCidr(): string | null {
    return this.lanCollector.getLast().lanCidr;
  }

  notifyOverrideChanged(): AetherMeshSnapshot {
    return this.rebuildSnapshot(false);
  }

  shutdown(): void {
    this.stopActivePolling();
    this.stopIdleHeartbeat();
  }
}
