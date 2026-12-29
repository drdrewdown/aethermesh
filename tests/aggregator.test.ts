import { describe, expect, test } from "bun:test";
import type { HostTelemetry } from "../shared/types.ts";
import {
  computeJitterMs,
  computeLossPct,
  computeRoleSummaries,
  computeUptimePct,
  mergeDevices,
  redactSnapshot,
  resolveLinkMedium,
} from "../server/aggregator.ts";
import { buildMagicPacket, deriveBroadcastIp } from "../server/collectors/actions.ts";
import { parseAsusPayloads } from "../server/collectors/asus.ts";
import { decodeDerpRegion } from "../server/collectors/tailscale.ts";
import { WeatherCollector } from "../server/collectors/weather.ts";
import { inferRoleFromSignals } from "../server/oui.ts";
import { normalizeMac } from "../server/state.ts";

const mockHost: HostTelemetry = {
  hostname: "lab-host",
  cpuPct: 12.5,
  memUsedGb: 10.2,
  memTotalGb: 64,
  memPct: 15.9,
  diskUsedGb: 200,
  diskTotalGb: 1000,
  diskPct: 20,
  loadAvg: [0.4, 0.3, 0.2],
  uptimeSec: 3600,
  tempC: 48,
  netRxBps: 1024,
  netTxBps: 512,
  cpuHistory: [10, 12.5],
  ramHistory: [15, 15.9],
  iface: "eth0",
  nicSpeedMbps: 1000,
  nicDuplex: "full",
  nicMedium: "wired",
  nicMac: "02:00:00:00:00:10",
};

describe("oui & role inference", () => {
  test("classifies gateway, cameras, gaming, mobile, and compute", () => {
    expect(inferRoleFromSignals({ isGateway: true })).toBe("network");
    expect(inferRoleFromSignals({ vendor: "Reolink Digital", openPorts: [554] })).toBe("cameras");
    expect(inferRoleFromSignals({ hostname: "ps5-media", vendor: "Sony Interactive" })).toBe("gaming");
    expect(inferRoleFromSignals({ os: "android", hostname: "pixel-mobile" })).toBe("mobile");
    expect(inferRoleFromSignals({ os: "macos", hostname: "macbook-pro" })).toBe("compute");
    expect(inferRoleFromSignals({ vendor: "ASUSTek" })).toBe("network");
  });
});

describe("DERP decoder & latency stats", () => {
  test("decodes DERP region airport codes", () => {
    expect(decodeDerpRegion("mia")).toBe("Miami");
    expect(decodeDerpRegion("DFW")).toBe("Dallas");
    expect(decodeDerpRegion("ord")).toBe("Chicago");
    expect(decodeDerpRegion("xyz")).toBe("XYZ");
    expect(decodeDerpRegion(null)).toBeNull();
  });

  test("computes jitter, packet loss, and uptime percentages", () => {
    expect(computeJitterMs([10])).toBeNull();
    expect(computeJitterMs([10, 12, 10, 14])).toBe(2.7);
    expect(computeLossPct([1, 1, 0, 1])).toBe(25);
    expect(computeLossPct([])).toBeNull();
    expect(computeUptimePct([1, 1, 1, 0])).toBe(75);
  });
});

describe("ASUSWRT multi-hook payload parser", () => {
  test("parses MAC-alias main node, satellite 5G-2 backhaul, get_allclientlist placement, CPU, RAM, and hex WAN", () => {
    const parsed = parseAsusPayloads({
      cfgClientlist: [
        {
          mac: "02:00:00:00:00:01",
          ip: "192.168.50.1",
          model_name: "AX-MESH",
          alias: "02:00:00:00:00:01",
          re_path: "0",
        },
        {
          mac: "02:00:00:00:00:02",
          ip: "192.168.50.2",
          model_name: "AX-MESH",
          alias: "Mesh Satellite",
          re_path: "8",
          rssi5g: "-62",
        },
      ],
      allClientlist: {
        "02:00:00:00:00:01": {
          wired_mac: { "02:00:00:00:01:01": { ip: "192.168.50.10" } },
          "5G": { "02:00:00:00:01:02": { ip: "192.168.50.42" } },
        },
        "02:00:00:00:00:02": {
          "5G1": { "02:00:00:00:01:03": { ip: "192.168.50.88" } },
          "2G": { "02:00:00:00:01:04": { ip: "192.168.50.89" } },
        },
      },
      clientlist: {
        maclist: ["02:00:00:00:01:01"],
        ClientAPILevel: "7",
        "02:00:00:00:01:01": {
          mac: "02:00:00:00:01:01",
          ip: "192.168.50.10",
          name: "Linux Rig",
          vendor: "Intel",
          isWL: "0",
          curRx: "1000",
          curTx: "1000",
          isOnline: "1",
        },
        "02:00:00:00:01:02": {
          mac: "02:00:00:00:01:02",
          ip: "192.168.50.42",
          nickName: "Phone Pro",
          vendor: "Google",
          isWL: "2",
          rssi: "-54",
          curRx: "1201",
          curTx: "866",
          isOnline: "1",
        },
        "02:00:00:00:01:03": {
          mac: "02:00:00:00:01:03",
          ip: "192.168.50.88",
          name: "Console",
          isWL: "2",
          rssi: "-60",
          isOnline: "1",
        },
        "02:00:00:00:01:04": {
          mac: "02:00:00:00:01:04",
          ip: "192.168.50.89",
          name: "Patio Cam",
          isWL: "1",
          rssi: "-75",
          isOnline: "1",
        },
      },
      cpuUsage: {
        cpu1_total: "1000",
        cpu1_usage: "100",
        cpu2_total: "1000",
        cpu2_usage: "150",
      },
      memoryUsage: {
        mem_total: "524288",
        mem_used: "262144",
      },
      netdev: {
        INTERNET_rx: "0x1000",
        INTERNET_tx: "0x800",
      },
    });

    expect(parsed.model).toBe("AX-MESH");
    expect(parsed.meshNodes.length).toBe(2);
    expect(parsed.meshNodes[0].name).toBe("AX-MESH Main");
    expect(parsed.meshNodes[0].isMain).toBe(true);
    expect(parsed.meshNodes[1].name).toBe("Mesh Satellite");
    expect(parsed.meshNodes[1].backhaul).toBe("5G-2 Wireless");
    expect(parsed.meshNodes[1].backhaulRssiDbm).toBe(-62);

    const wired = parsed.clients.find((c) => c.mac === "02:00:00:00:01:01");
    expect(wired?.linkMedium).toBe("wired");
    expect(wired?.meshNode).toBe("AX-MESH Main");
    expect(wired?.linkSpeedMbps).toBe(1000);

    const wifi5 = parsed.clients.find((c) => c.mac === "02:00:00:00:01:02");
    expect(wifi5?.linkMedium).toBe("wifi");
    expect(wifi5?.wifiBand).toBe("5G");
    expect(wifi5?.rssiDbm).toBe(-54);
    expect(wifi5?.meshNode).toBe("AX-MESH Main");

    const wifi52 = parsed.clients.find((c) => c.mac === "02:00:00:00:01:03");
    expect(wifi52?.wifiBand).toBe("5G-2");
    expect(wifi52?.meshNode).toBe("Mesh Satellite");

    const cam = parsed.clients.find((c) => c.mac === "02:00:00:00:01:04");
    expect(cam?.wifiBand).toBe("2.4G");
    expect(cam?.meshNode).toBe("Mesh Satellite");

    expect(parsed.cpuSample).toEqual({ total: 2000, usage: 250 });
    expect(parsed.memTotalMb).toBe(512);
    expect(parsed.memUsedMb).toBe(256);
    expect(parsed.memPct).toBe(50);
    expect(parsed.wanCounters).toEqual({ rxBytes: 4096, txBytes: 2048 });
  });
});

describe("WeatherCollector", () => {
  test("tracks jitter, loss, and outage/spike/recovery transitions", () => {
    const wc = new WeatherCollector();
    expect(wc.recordSample({ gatewayRttMs: 0.6, ispOk: true, ispRttMs: 12, tailnetAvgRttMs: 18 })).toBeNull();
    expect(wc.recordSample({ gatewayRttMs: 0.7, ispOk: true, ispRttMs: 16, tailnetAvgRttMs: 20 })).toBeNull();
    expect(wc.recordSample({ gatewayRttMs: 0.8, ispOk: true, ispRttMs: 145, tailnetAvgRttMs: 22 })).toBe("isp_spike");
    expect(wc.recordSample({ gatewayRttMs: 0.6, ispOk: false, ispRttMs: null, tailnetAvgRttMs: null })).toBe("isp_down");
    expect(wc.recordSample({ gatewayRttMs: 0.6, ispOk: true, ispRttMs: 14, tailnetAvgRttMs: 19 })).toBe("isp_recovered");

    const t = wc.getTelemetry();
    expect(t.ispLossPct).toBe(20);
    expect(t.ispUptimePct).toBe(80);
    expect(t.ispJitterMs).not.toBeNull();
    expect(t.gatewayHistory.length).toBe(5);
  });
});

describe("link medium resolution priority", () => {
  test("prefers user > host > router > inferred", () => {
    const base = {
      isSelf: true,
      isGateway: false,
      role: "compute" as const,
      os: "linux",
      connectivity: "self" as const,
      lanIp: "192.168.50.10",
      rttMs: 0.4,
      jitterMs: 0.1,
      hostNicMedium: "wired" as const,
      hostNicSpeedMbps: 1000,
      routerClient: {
        mac: "02:00:00:00:00:10",
        ip: "192.168.50.10",
        name: "Rig",
        vendor: null,
        dpiDevice: null,
        linkMedium: "wifi" as const,
        wifiBand: "5G" as const,
        rssiDbm: -50,
        linkSpeedMbps: 1201,
        meshNode: "Main Router",
        online: true,
      },
    };

    const withUser = resolveLinkMedium({
      ...base,
      override: {
        deviceId: "x",
        alias: null,
        role: null,
        location: null,
        notes: null,
        mac: null,
        bookmarks: null,
        pinned: false,
        hidden: false,
        trusted: false,
        linkMedium: "wifi",
        wifiBand: "6G",
        linkSpeedMbps: 2400,
        meshNode: "Lab Mesh",
        mergedInto: null,
        atlasX: null,
        atlasY: null,
        updatedAt: 0,
      },
    });
    expect(withUser.linkMediumSource).toBe("user");
    expect(withUser.linkMedium).toBe("wifi");
    expect(withUser.wifiBand).toBe("6G");

    const withHost = resolveLinkMedium({ ...base, override: undefined });
    expect(withHost.linkMediumSource).toBe("host");
    expect(withHost.linkMedium).toBe("wired");
    expect(withHost.linkSpeedMbps).toBe(1000);

    const withRouter = resolveLinkMedium({ ...base, isSelf: false, override: undefined });
    expect(withRouter.linkMediumSource).toBe("router");
    expect(withRouter.wifiBand).toBe("5G");
    expect(withRouter.rssiDbm).toBe(-50);

    const inferredWired = resolveLinkMedium({
      ...base,
      isSelf: false,
      routerClient: null,
      rttMs: 0.6,
      jitterMs: 0.1,
      override: undefined,
    });
    expect(inferredWired.linkMediumSource).toBe("inferred");
    expect(inferredWired.linkMedium).toBe("wired");
  });
});

describe("mergeDevices, deduplication & redaction", () => {
  test("deduplicates Tailscale peer on local LAN and redacts router/device secrets", () => {
    const { devices, gatewayId } = mergeDevices({
      now: 1000,
      host: mockHost,
      tailscale: {
        running: true,
        tailnetName: "example.ts.net",
        self: {
          id: "ts:self",
          hostName: "lab-host",
          dnsName: "lab-host.example.ts.net",
          tailscaleIp: "100.64.0.1",
          os: "linux",
          online: true,
          active: false,
          curAddr: null,
          relay: "dfw",
          rxBytes: 0,
          txBytes: 0,
          rxRateBps: 0,
          txRateBps: 0,
          rxHistory: [],
          txHistory: [],
          lastSeen: 1000,
          lastHandshake: null,
          exitNode: false,
          exitNodeOption: false,
          tags: [],
          isSelf: true,
        },
        peers: [
          {
            id: "ts:mac",
            hostName: "macbook-pro",
            dnsName: "macbook-pro.example.ts.net",
            tailscaleIp: "100.64.0.2",
            os: "macos",
            online: true,
            active: true,
            curAddr: "192.168.50.25:41641",
            relay: "dfw",
            rxBytes: 5000,
            txBytes: 2500,
            rxRateBps: 120,
            txRateBps: 60,
            rxHistory: [100, 120],
            txHistory: [50, 60],
            lastSeen: 1000,
            lastHandshake: 900,
            exitNode: false,
            exitNodeOption: false,
            tags: [],
            isSelf: false,
          },
          {
            id: "ts:remote",
            hostName: "remote-ws",
            dnsName: "remote-ws.example.ts.net",
            tailscaleIp: "100.64.0.3",
            os: "linux",
            online: true,
            active: false,
            curAddr: null,
            relay: "mia",
            rxBytes: 1000,
            txBytes: 500,
            rxRateBps: 0,
            txRateBps: 0,
            rxHistory: [],
            txHistory: [],
            lastSeen: 1000,
            lastHandshake: null,
            exitNode: false,
            exitNodeOption: true,
            tags: [],
            isSelf: false,
          },
        ],
      },
      lan: {
        defaultIface: "eth0",
        gatewayIp: "192.168.50.1",
        lanCidr: "192.168.50.0/24",
        localIp: "192.168.50.10",
        lastMdnsTs: 1000,
        neighbors: [
          {
            ip: "192.168.50.1",
            mac: "02:00:00:00:02:01",
            state: "REACHABLE",
            iface: "eth0",
            hostname: "Main-Router",
            vendor: "ASUSTek",
            mdnsServices: [],
            isGateway: true,
          },
          {
            ip: "192.168.50.25",
            mac: "02:00:00:00:02:02",
            state: "REACHABLE",
            iface: "eth0",
            hostname: "macbook-pro",
            vendor: "Apple",
            mdnsServices: ["_ssh._tcp"],
            isGateway: false,
          },
        ],
      },
      overrides: new Map(),
      rttCache: new Map(),
      portsCache: new Map(),
    });

    expect(gatewayId).toBe("lan:02:00:00:00:02:01");
    expect(devices.length).toBe(4);
    const self = devices.find((d) => d.isSelf);
    expect(self?.linkMedium).toBe("wired");
    expect(self?.linkMediumSource).toBe("host");
    expect(self?.linkSpeedMbps).toBe(1000);
    expect(self?.relayRegionName).toBe("Dallas");

    const remote = devices.find((d) => d.id === "ts:remote");
    expect(remote?.relayRegionName).toBe("Miami");
    expect(remote?.location).toBe("DERP · Miami");

    const summaries = computeRoleSummaries(devices);
    const redacted = redactSnapshot({
      ts: 1000,
      host: mockHost,
      gatewayId,
      gatewayIp: "192.168.50.1",
      lanCidr: "192.168.50.0/24",
      tailnetName: "example.ts.net",
      tailscaleRunning: true,
      router: {
        configured: true,
        connected: true,
        host: "192.168.50.1",
        model: "AX-MESH",
        clientCount: 2,
        meshNodes: [
          {
            name: "Real Main",
            mac: "02:00:00:00:02:01",
            ip: "192.168.50.1",
            isMain: true,
            backhaul: "WAN",
            backhaulRssiDbm: null,
          },
        ],
        cpuPct: 14.2,
        memPct: 62.5,
        memUsedMb: 320,
        memTotalMb: 512,
        wanRxBps: 500000,
        wanTxBps: 120000,
        wanRxHistory: [500000],
        wanTxHistory: [120000],
        lastPollTs: 1000,
        lastError: null,
      },
      weather: {
        gatewayRttMs: 0.6,
        ispRttMs: 14.2,
        ispJitterMs: 0.8,
        ispLossPct: 0,
        ispTarget: "1.1.1.1",
        tailnetAvgRttMs: 18,
        gatewayHistory: [0.6],
        ispHistory: [14.2],
        tailnetHistory: [18],
        ispAvailability: [1],
        ispUptimePct: 100,
      },
      devices,
      roleSummaries: summaries,
      alerts: [],
      services: [],
      speedtest: {
        running: false,
        phase: "idle",
        progressPct: 0,
        latest: null,
        history: [],
        lastError: null,
      },
      traceVantages: [],
      demoMode: false,
      lastLanScanTs: null,
      scanning: false,
    });
    expect(redacted.demoMode).toBe(true);
    expect(redacted.router.host).toBe("10.42.0.1");
    expect(redacted.router.meshNodes[0].name).toBe("Main Router");
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain("192.168.50.25");
    expect(serialized).not.toContain("02:00:00:00:00:10");
    expect(serialized).not.toContain("02:00:00:00:02:01");
  });
});

describe("hairpin-NAT, remembered MAC & duplicate candidates", () => {
  test("never swallows gateway via hairpin-NAT curAddr and merges via hostname or remembered MAC", () => {
    const seen = new Map([
      [
        "ts:pixel",
        {
          deviceId: "ts:pixel",
          firstSeen: 100,
          lastSeen: 900,
          lastIp: "192.168.50.174",
          lastMac: "02:00:00:00:03:04",
          lastHostname: "pixel-mobile",
          vendor: null,
        },
      ],
    ]);

    const { devices, gatewayId } = mergeDevices({
      now: 1000,
      host: mockHost,
      seenDevices: seen,
      tailscale: {
        running: true,
        tailnetName: "example-net.ts.net",
        self: null,
        peers: [
          {
            id: "ts:devws",
            hostName: "dev-ws",
            dnsName: "dev-ws.example-net.ts.net",
            tailscaleIp: "100.64.0.10",
            os: "linux",
            online: true,
            active: true,
            curAddr: "192.168.50.1:8960", // hairpin-NAT gateway IP
            relay: "den",
            rxBytes: 0,
            txBytes: 0,
            rxRateBps: 0,
            txRateBps: 0,
            rxHistory: [],
            txHistory: [],
            lastSeen: 1000,
            lastHandshake: null,
            exitNode: false,
            exitNodeOption: false,
            tags: [],
            isSelf: false,
          },
          {
            id: "ts:pixel",
            hostName: "pixel-mobile",
            dnsName: "pixel-mobile.example-net.ts.net",
            tailscaleIp: "100.64.0.11",
            os: "android",
            online: true,
            active: false,
            curAddr: null, // idle / on DERP
            relay: "den",
            rxBytes: 0,
            txBytes: 0,
            rxRateBps: 0,
            txRateBps: 0,
            rxHistory: [],
            txHistory: [],
            lastSeen: 1000,
            lastHandshake: null,
            exitNode: false,
            exitNodeOption: false,
            tags: [],
            isSelf: false,
          },
          {
            id: "ts:mac",
            hostName: "Travel Macbook",
            dnsName: "travel-macbook.example-net.ts.net",
            tailscaleIp: "100.64.0.12",
            os: "macOS",
            online: false,
            active: false,
            curAddr: null,
            relay: "mia",
            rxBytes: 0,
            txBytes: 0,
            rxRateBps: 0,
            txRateBps: 0,
            rxHistory: [],
            txHistory: [],
            lastSeen: 900,
            lastHandshake: null,
            exitNode: false,
            exitNodeOption: false,
            tags: [],
            isSelf: false,
          },
        ],
      },
      lan: {
        defaultIface: "eth0",
        gatewayIp: "192.168.50.1",
        lanCidr: "192.168.50.0/24",
        localIp: "192.168.50.10",
        lastMdnsTs: 1000,
        neighbors: [
          {
            ip: "192.168.50.1",
            mac: "02:00:00:00:03:01",
            state: "REACHABLE",
            iface: "eth0",
            hostname: "Main-Router",
            vendor: "ASUSTek",
            mdnsServices: [],
            isGateway: true,
          },
          {
            ip: "192.168.50.193",
            mac: "02:00:00:00:03:02",
            state: "REACHABLE",
            iface: "eth0",
            hostname: "dev-ws",
            vendor: "Intel",
            mdnsServices: [],
            isGateway: false,
          },
          {
            ip: "192.168.50.174",
            mac: "02:00:00:00:03:04",
            state: "REACHABLE",
            iface: "eth0",
            hostname: "Pixel-Phone",
            vendor: "Randomized MAC",
            mdnsServices: [],
            isGateway: false,
          },
          {
            ip: "192.168.50.97",
            mac: "02:00:00:00:03:05",
            state: "REACHABLE",
            iface: "eth0",
            hostname: "Mac",
            vendor: "Randomized MAC",
            mdnsServices: [],
            isGateway: false,
          },
        ],
      },
      overrides: new Map(),
      rttCache: new Map(),
      portsCache: new Map(),
    });

    expect(gatewayId).toBe("lan:02:00:00:00:03:01");
    const gw = devices.find((d) => d.isGateway);
    expect(gw?.lanIp).toBe("192.168.50.1");

    const devws = devices.find((d) => d.id === "ts:devws");
    expect(devws?.lanIp).toBe("192.168.50.193");
    expect(devws?.mac).toBe("02:00:00:00:03:02");
    expect(devws?.linkedIds).toEqual(["lan:02:00:00:00:03:02"]);

    const pixel = devices.find((d) => d.id === "ts:pixel");
    expect(pixel?.lanIp).toBe("192.168.50.174");
    expect(pixel?.sources).toContain("tailscale");
    expect(pixel?.sources).toContain("lan");
    expect(devices.filter((d) => d.lanIp === "192.168.50.174").length).toBe(1);

    const mac = devices.find((d) => d.id === "ts:mac");
    expect(mac?.mergeCandidates.some((c) => c.id === "lan:02:00:00:00:03:05")).toBe(true);
  });
});

describe("Wake-on-LAN & MAC helpers", () => {
  test("normalizes MAC addresses and builds 102-byte magic packet", () => {
    expect(normalizeMac("02-00-00-00-00-ff")).toBe("02:00:00:00:00:FF");
    expect(normalizeMac("invalid")).toBeNull();
    const pkt = buildMagicPacket("02:00:00:00:00:FF");
    expect(pkt.length).toBe(102);
    for (let i = 0; i < 6; i++) expect(pkt[i]).toBe(0xff);
    expect(pkt[6]).toBe(0x02);
    expect(pkt[101]).toBe(0xff);
  });

  test("derives broadcast IP from CIDR", () => {
    expect(deriveBroadcastIp("192.168.50.0/24")).toBe("192.168.50.255");
    expect(deriveBroadcastIp("10.0.0.0/16")).toBe("10.0.255.255");
    expect(deriveBroadcastIp(null)).toBe("255.255.255.255");
  });
});
