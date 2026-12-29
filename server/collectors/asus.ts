import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type {
  LinkMedium,
  RouterConfigInput,
  RouterMeshNode,
  RouterStatus,
  WifiBand,
} from "../../shared/types.ts";
import { normalizeMac } from "../state.ts";

const DEFAULT_CONFIG_PATH = resolve(import.meta.dir, "../../data/router.json");
const ASUS_UA = "asusrouter-Android-DUTUtil-1.0.0.245";
const HISTORY_LEN = 24;
const MAC_LIKE_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

export interface AsusClientInfo {
  mac: string;
  ip: string | null;
  name: string | null;
  vendor: string | null;
  dpiDevice: string | null;
  linkMedium: LinkMedium;
  wifiBand: WifiBand | null;
  rssiDbm: number | null;
  linkSpeedMbps: number | null;
  meshNode: string | null;
  online: boolean;
}

export interface AsusHookBundle {
  clientlist?: Record<string, unknown> | null;
  cfgClientlist?: unknown[] | null;
  allClientlist?: Record<string, unknown> | null;
  cpuUsage?: Record<string, unknown> | null;
  memoryUsage?: Record<string, unknown> | null;
  netdev?: Record<string, unknown> | null;
}

export interface ParsedAsusSnapshot {
  clients: AsusClientInfo[];
  meshNodes: RouterMeshNode[];
  model: string | null;
  cpuSample: { total: number; usage: number } | null;
  memUsedMb: number | null;
  memTotalMb: number | null;
  memPct: number | null;
  wanCounters: { rxBytes: number; txBytes: number } | null;
}

interface StoredRouterConfig {
  host: string;
  port: number;
  useHttps: boolean;
  username: string;
  password: string;
}

function parseSpeedMbps(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.round(raw);
  if (typeof raw === "string") {
    const m = /([\d.]+)/.exec(raw);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) {
        if (/gbps|gbe/i.test(raw)) return Math.round(n * 1000);
        return Math.round(n);
      }
    }
  }
  return null;
}

function parseRssi(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n >= 0 || n < -120) return null;
  return Math.round(n);
}

function parseHexBytes(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw === "string") {
    const s = raw.trim();
    if (!s) return null;
    const val = s.startsWith("0x") || s.startsWith("0X") ? parseInt(s, 16) : Number(s);
    if (Number.isFinite(val) && val >= 0) return val;
  }
  return null;
}

function mapIsWl(isWlRaw: unknown): { linkMedium: LinkMedium; wifiBand: WifiBand | null } {
  const s = String(isWlRaw ?? "").trim();
  if (s === "0" || s === "") return { linkMedium: "wired", wifiBand: null };
  if (s === "1") return { linkMedium: "wifi", wifiBand: "2.4G" };
  if (s === "2") return { linkMedium: "wifi", wifiBand: "5G" };
  if (s === "3") return { linkMedium: "wifi", wifiBand: "5G-2" };
  if (s === "4") return { linkMedium: "wifi", wifiBand: "6G" };
  return { linkMedium: "wifi", wifiBand: null };
}

function mapAllClientBand(bandKey: string): { linkMedium: LinkMedium; wifiBand: WifiBand | null } | null {
  const k = bandKey.trim().toLowerCase();
  if (k === "wired_mac" || k === "wired") return { linkMedium: "wired", wifiBand: null };
  if (k === "2g" || k === "2.4g") return { linkMedium: "wifi", wifiBand: "2.4G" };
  if (k === "5g") return { linkMedium: "wifi", wifiBand: "5G" };
  if (k === "5g1" || k === "5g-2" || k === "5g2") return { linkMedium: "wifi", wifiBand: "5G-2" };
  if (k === "6g") return { linkMedium: "wifi", wifiBand: "6G" };
  return null;
}

function decodeRePath(rePath: unknown, isMain: boolean): string | null {
  if (isMain) return "WAN";
  const s = String(rePath ?? "").trim();
  if (!s) return null;
  if (s === "0") return "WAN";
  if (s === "1") return "Ethernet";
  if (s === "8") return "5G-2 Wireless";
  return "Wireless";
}

/**
 * Pure parser for ASUSWRT multi-hook `appGet.cgi` responses.
 * Accepts either the new multi-hook bundle or a legacy single object (`get_clientlist`, etc.).
 */
export function parseAsusPayloads(
  input: AsusHookBundle | Record<string, unknown>,
): ParsedAsusSnapshot {
  const bundle: AsusHookBundle =
    "get_clientlist" in input || "get_cfg_clientlist" in input || "get_allclientlist" in input
      ? {
          clientlist: (input as Record<string, unknown>).get_clientlist as Record<string, unknown> | undefined,
          cfgClientlist: (input as Record<string, unknown>).get_cfg_clientlist as unknown[] | undefined,
          allClientlist: (input as Record<string, unknown>).get_allclientlist as Record<string, unknown> | undefined,
          cpuUsage: (input as Record<string, unknown>).cpu_usage as Record<string, unknown> | undefined,
          memoryUsage: (input as Record<string, unknown>).memory_usage as Record<string, unknown> | undefined,
          netdev: (input as Record<string, unknown>).netdev as Record<string, unknown> | undefined,
        }
      : (input as AsusHookBundle);

  const meshNodes: RouterMeshNode[] = [];
  const meshNameByMac = new Map<string, string>();
  let model: string | null = null;

  // 1. Parse AiMesh topology nodes
  if (Array.isArray(bundle.cfgClientlist)) {
    bundle.cfgClientlist.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object") return;
      const obj = entry as Record<string, unknown>;
      const mac = normalizeMac(String(obj.mac ?? ""));
      const isMain = idx === 0 || String(obj.re_path ?? "") === "0";
      const rawModel = String(obj.model_name ?? obj.ui_model_name ?? "").trim() || null;
      const rawAlias = String(obj.alias ?? obj.name ?? "").trim();
      const validAlias =
        rawAlias &&
        rawAlias.toLowerCase() !== "default" &&
        !MAC_LIKE_RE.test(rawAlias);
      const label = validAlias
        ? rawAlias
        : rawModel
          ? isMain
            ? `${rawModel} Main`
            : `${rawModel} Mesh`
          : isMain
            ? "Main Router"
            : `Mesh Node ${idx}`;
      if (isMain && rawModel) model = rawModel;
      const ip = String(obj.ip ?? "").trim() || null;
      const backhaul = decodeRePath(obj.re_path, isMain);
      const backhaulRssiDbm = isMain
        ? null
        : parseRssi(obj.rssi5g) ?? parseRssi(obj.rssi6g) ?? parseRssi(obj.rssi2g);

      meshNodes.push({ name: label, mac, ip, isMain, backhaul, backhaulRssiDbm });
      if (mac) meshNameByMac.set(mac, label);
    });
  }

  // 2. Parse get_allclientlist(): exact per-AiMesh-node & per-band client placement
  const placementByMac = new Map<
    string,
    { meshNode: string | null; linkMedium: LinkMedium; wifiBand: WifiBand | null }
  >();
  if (bundle.allClientlist && typeof bundle.allClientlist === "object") {
    for (const [nodeMacRaw, bandsObj] of Object.entries(bundle.allClientlist)) {
      if (!bandsObj || typeof bandsObj !== "object") continue;
      const nodeMac = normalizeMac(nodeMacRaw);
      const nodeLabel = (nodeMac && meshNameByMac.get(nodeMac)) || null;
      for (const [bandKey, clientsMap] of Object.entries(bandsObj as Record<string, unknown>)) {
        const mapped = mapAllClientBand(bandKey);
        if (!mapped || !clientsMap || typeof clientsMap !== "object") continue;
        for (const clientMacRaw of Object.keys(clientsMap as Record<string, unknown>)) {
          const cMac = normalizeMac(clientMacRaw);
          if (!cMac) continue;
          placementByMac.set(cMac, {
            meshNode: nodeLabel,
            linkMedium: mapped.linkMedium,
            wifiBand: mapped.wifiBand,
          });
        }
      }
    }
  }

  // 3. Parse get_clientlist()
  const clients: AsusClientInfo[] = [];
  if (bundle.clientlist && typeof bundle.clientlist === "object") {
    for (const [key, val] of Object.entries(bundle.clientlist)) {
      if (key === "maclist" || key === "ClientAPILevel") continue;
      if (!val || typeof val !== "object") continue;
      const obj = val as Record<string, unknown>;
      const mac = normalizeMac(String(obj.mac ?? key));
      if (!mac) continue;

      const baseWl = mapIsWl(obj.isWL);
      const placed = placementByMac.get(mac);
      const linkMedium = placed?.linkMedium ?? baseWl.linkMedium;
      const wifiBand =
        linkMedium === "wired" ? null : (placed?.wifiBand ?? baseWl.wifiBand);
      const rssiDbm = linkMedium === "wifi" ? parseRssi(obj.rssi) : null;
      const curRx = parseSpeedMbps(obj.curRx);
      const curTx = parseSpeedMbps(obj.curTx);
      const linkSpeedMbps =
        curRx && curTx ? Math.max(curRx, curTx) : curRx ?? curTx ?? null;
      const ipRaw = String(obj.ip ?? "").trim();
      const ip = ipRaw && ipRaw !== "0.0.0.0" ? ipRaw : null;
      const nick = String(obj.nickName ?? "").trim();
      const rawName = String(obj.name ?? "").trim();
      const name = nick || rawName || null;
      const vendor = String(obj.vendor ?? "").trim() || null;
      const dpiDevice = String(obj.dpiDevice ?? "").trim() || null;
      const online = String(obj.isOnline ?? "1") !== "0";

      const apMac = normalizeMac(String(obj.amesh_papMac ?? ""));
      const meshNode =
        placed?.meshNode ||
        (apMac && meshNameByMac.get(apMac)) ||
        (meshNodes.length === 1 ? meshNodes[0].name : null);

      clients.push({
        mac,
        ip,
        name,
        vendor,
        dpiDevice,
        linkMedium,
        wifiBand,
        rssiDbm,
        linkSpeedMbps,
        meshNode,
        online,
      });
    }
  }

  // 4. Parse CPU usage counters across all reported cores
  let cpuSample: { total: number; usage: number } | null = null;
  if (bundle.cpuUsage && typeof bundle.cpuUsage === "object") {
    let total = 0;
    let usage = 0;
    for (const [k, v] of Object.entries(bundle.cpuUsage)) {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      if (k.endsWith("_total")) total += n;
      else if (k.endsWith("_usage")) usage += n;
    }
    if (total > 0) cpuSample = { total, usage };
  }

  // 5. Parse Memory usage (KiB -> MB)
  let memUsedMb: number | null = null;
  let memTotalMb: number | null = null;
  let memPct: number | null = null;
  if (bundle.memoryUsage && typeof bundle.memoryUsage === "object") {
    const totalKb = Number(bundle.memoryUsage.mem_total);
    const usedKb = Number(bundle.memoryUsage.mem_used);
    if (Number.isFinite(totalKb) && totalKb > 0 && Number.isFinite(usedKb) && usedKb >= 0) {
      memTotalMb = Math.round(totalKb / 1024);
      memUsedMb = Math.round(usedKb / 1024);
      memPct = Math.round((usedKb / totalKb) * 1000) / 10;
    }
  }

  // 6. Parse WAN hex byte counters
  let wanCounters: { rxBytes: number; txBytes: number } | null = null;
  if (bundle.netdev && typeof bundle.netdev === "object") {
    const rx = parseHexBytes(bundle.netdev.INTERNET_rx);
    const tx = parseHexBytes(bundle.netdev.INTERNET_tx);
    if (rx !== null && tx !== null) {
      wanCounters = { rxBytes: rx, txBytes: tx };
    }
  }

  return {
    clients,
    meshNodes,
    model,
    cpuSample,
    memUsedMb,
    memTotalMb,
    memPct,
    wanCounters,
  };
}

export class AsusRouterCollector {
  private config: StoredRouterConfig | null = null;
  private token: string | null = null;
  private clientsByMac = new Map<string, AsusClientInfo>();
  private clientsByIp = new Map<string, AsusClientInfo>();
  private prevCpu: { total: number; usage: number } | null = null;
  private prevWan: { ts: number; rx: number; tx: number } | null = null;
  private wanRxHistory: number[] = [];
  private wanTxHistory: number[] = [];
  private status: RouterStatus = {
    configured: false,
    connected: false,
    host: null,
    model: null,
    clientCount: 0,
    meshNodes: [],
    cpuPct: null,
    memPct: null,
    memUsedMb: null,
    memTotalMb: null,
    wanRxBps: 0,
    wanTxBps: 0,
    wanRxHistory: [],
    wanTxHistory: [],
    lastPollTs: null,
    lastError: null,
  };

  constructor(private configPath: string = DEFAULT_CONFIG_PATH) {
    this.loadConfig();
  }

  private loadConfig(): void {
    const envHost = (
      process.env.AETHERMESH_ROUTER_HOST ?? process.env.STRANGELAND_ROUTER_HOST
    )?.trim();
    const envUser = (
      process.env.AETHERMESH_ROUTER_USER ?? process.env.STRANGELAND_ROUTER_USER
    )?.trim();
    const envPass =
      process.env.AETHERMESH_ROUTER_PASS ?? process.env.STRANGELAND_ROUTER_PASS;
    if (envHost && envUser && envPass !== undefined) {
      const useHttps =
        (process.env.AETHERMESH_ROUTER_HTTPS ?? process.env.STRANGELAND_ROUTER_HTTPS) === "1";
      const port =
        Number(process.env.AETHERMESH_ROUTER_PORT ?? process.env.STRANGELAND_ROUTER_PORT) ||
        (useHttps ? 8443 : 80);
      this.config = { host: envHost, port, useHttps, username: envUser, password: envPass };
      this.status.configured = true;
      this.status.host = envHost;
      return;
    }

    if (!existsSync(this.configPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.configPath, "utf8")) as Partial<StoredRouterConfig>;
      if (parsed.host && parsed.username && typeof parsed.password === "string") {
        const useHttps = Boolean(parsed.useHttps);
        this.config = {
          host: parsed.host.trim(),
          port: Number(parsed.port) || (useHttps ? 8443 : 80),
          useHttps,
          username: parsed.username.trim(),
          password: parsed.password,
        };
        this.status.configured = true;
        this.status.host = this.config.host;
      }
    } catch {
      this.status.lastError = "Failed to read router config";
    }
  }

  isConfigured(): boolean {
    return this.config !== null;
  }

  getStatus(): RouterStatus {
    return {
      ...this.status,
      meshNodes: [...this.status.meshNodes],
      wanRxHistory: [...this.wanRxHistory],
      wanTxHistory: [...this.wanTxHistory],
    };
  }

  getClientByMac(mac: string | null | undefined): AsusClientInfo | null {
    const norm = normalizeMac(mac);
    if (!norm) return null;
    return this.clientsByMac.get(norm) ?? null;
  }

  getClientByIp(ip: string | null | undefined): AsusClientInfo | null {
    if (!ip) return null;
    return this.clientsByIp.get(ip.trim()) ?? null;
  }

  getAllClients(): AsusClientInfo[] {
    return Array.from(this.clientsByMac.values());
  }

  private baseUrl(cfg: StoredRouterConfig): string {
    const proto = cfg.useHttps ? "https" : "http";
    return `${proto}://${cfg.host}:${cfg.port}`;
  }

  private async asusFetch(
    url: string,
    init: RequestInit,
    useHttps: boolean,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const opts: RequestInit & { tls?: { rejectUnauthorized: boolean } } = {
        ...init,
        signal: controller.signal,
      };
      if (useHttps) {
        opts.tls = { rejectUnauthorized: false };
      }
      return await fetch(url, opts);
    } finally {
      clearTimeout(timer);
    }
  }

  private async login(cfg: StoredRouterConfig): Promise<string> {
    const auth = Buffer.from(`${cfg.username}:${cfg.password}`).toString("base64");
    const res = await this.asusFetch(
      `${this.baseUrl(cfg)}/login.cgi`,
      {
        method: "POST",
        headers: {
          "User-Agent": ASUS_UA,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: `login_authorization=${encodeURIComponent(auth)}`,
      },
      cfg.useHttps,
    );
    if (!res.ok) {
      throw new Error(`Router login HTTP ${res.status}`);
    }
    const text = await res.text();
    let data: { asus_token?: string; error_status?: string } = {};
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("Unexpected login response from router");
    }
    if (!data.asus_token) {
      throw new Error(
        data.error_status
          ? `Auth rejected (error_status=${data.error_status})`
          : "Router did not return asus_token (check username/password)",
      );
    }
    return data.asus_token;
  }

  private async queryHook(
    cfg: StoredRouterConfig,
    token: string,
    hook: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      const res = await this.asusFetch(
        `${this.baseUrl(cfg)}/appGet.cgi`,
        {
          method: "POST",
          headers: {
            "User-Agent": ASUS_UA,
            Cookie: `asus_token=${token}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: `hook=${hook}`,
        },
        cfg.useHttps,
      );
      if (!res.ok) return null;
      const data = (await res.json()) as Record<string, unknown>;
      if ("error_status" in data && Object.keys(data).length <= 2) {
        throw new Error("AUTH_EXPIRED");
      }
      return data;
    } catch (err) {
      if (err instanceof Error && err.message === "AUTH_EXPIRED") throw err;
      return null;
    }
  }

  /**
   * ASUSWRT firmware executes only the FIRST hook when semicolon-chained in a single POST,
   * so we fire all 6 hooks in parallel using the cached `asus_token`.
   */
  private async fetchAllHooks(
    cfg: StoredRouterConfig,
    token: string,
  ): Promise<AsusHookBundle> {
    const [cl, cfgCl, allCl, cpu, mem, net] = await Promise.all([
      this.queryHook(cfg, token, "get_clientlist()"),
      this.queryHook(cfg, token, "get_cfg_clientlist()"),
      this.queryHook(cfg, token, "get_allclientlist()"),
      this.queryHook(cfg, token, "cpu_usage(appobj)"),
      this.queryHook(cfg, token, "memory_usage(appobj)"),
      this.queryHook(cfg, token, "netdev(appobj)"),
    ]);

    if (!cl && !cfgCl && !allCl) {
      throw new Error("Router returned no client telemetry");
    }

    return {
      clientlist: (cl?.get_clientlist as Record<string, unknown>) ?? null,
      cfgClientlist: Array.isArray(cfgCl?.get_cfg_clientlist)
        ? (cfgCl!.get_cfg_clientlist as unknown[])
        : null,
      allClientlist: (allCl?.get_allclientlist as Record<string, unknown>) ?? null,
      cpuUsage: (cpu?.cpu_usage as Record<string, unknown>) ?? null,
      memoryUsage: (mem?.memory_usage as Record<string, unknown>) ?? null,
      netdev: (net?.netdev as Record<string, unknown>) ?? null,
    };
  }

  private applyParsed(host: string, parsed: ParsedAsusSnapshot): void {
    const now = Date.now();
    const byMac = new Map<string, AsusClientInfo>();
    const byIp = new Map<string, AsusClientInfo>();
    for (const c of parsed.clients) {
      byMac.set(c.mac, c);
      if (c.ip) byIp.set(c.ip, c);
    }
    this.clientsByMac = byMac;
    this.clientsByIp = byIp;

    // CPU delta %
    let cpuPct = this.status.cpuPct;
    if (parsed.cpuSample && this.prevCpu) {
      const dTotal = parsed.cpuSample.total - this.prevCpu.total;
      const dUsage = parsed.cpuSample.usage - this.prevCpu.usage;
      if (dTotal > 0 && dUsage >= 0) {
        cpuPct = Math.min(100, Math.round((dUsage / dTotal) * 1000) / 10);
      }
    } else if (parsed.cpuSample) {
      cpuPct = Math.min(
        100,
        Math.round((parsed.cpuSample.usage / parsed.cpuSample.total) * 1000) / 10,
      );
    }
    this.prevCpu = parsed.cpuSample;

    // WAN byte rate delta
    let wanRxBps = 0;
    let wanTxBps = 0;
    if (parsed.wanCounters && this.prevWan) {
      const dtSec = (now - this.prevWan.ts) / 1000;
      if (dtSec > 0.5) {
        wanRxBps = Math.max(0, Math.round((parsed.wanCounters.rxBytes - this.prevWan.rx) / dtSec));
        wanTxBps = Math.max(0, Math.round((parsed.wanCounters.txBytes - this.prevWan.tx) / dtSec));
      }
      this.wanRxHistory.push(wanRxBps);
      if (this.wanRxHistory.length > HISTORY_LEN) this.wanRxHistory.shift();
      this.wanTxHistory.push(wanTxBps);
      if (this.wanTxHistory.length > HISTORY_LEN) this.wanTxHistory.shift();
    }
    if (parsed.wanCounters) {
      this.prevWan = {
        ts: now,
        rx: parsed.wanCounters.rxBytes,
        tx: parsed.wanCounters.txBytes,
      };
    }

    this.status = {
      configured: true,
      connected: true,
      host,
      model: parsed.model ?? this.status.model ?? "ASUS Router",
      clientCount: parsed.clients.filter((c) => c.online).length,
      meshNodes: parsed.meshNodes,
      cpuPct,
      memPct: parsed.memPct ?? this.status.memPct,
      memUsedMb: parsed.memUsedMb ?? this.status.memUsedMb,
      memTotalMb: parsed.memTotalMb ?? this.status.memTotalMb,
      wanRxBps,
      wanTxBps,
      wanRxHistory: [...this.wanRxHistory],
      wanTxHistory: [...this.wanTxHistory],
      lastPollTs: now,
      lastError: null,
    };
  }

  async collect(): Promise<RouterStatus> {
    const cfg = this.config;
    if (!cfg) {
      this.status = {
        configured: false,
        connected: false,
        host: null,
        model: null,
        clientCount: 0,
        meshNodes: [],
        cpuPct: null,
        memPct: null,
        memUsedMb: null,
        memTotalMb: null,
        wanRxBps: 0,
        wanTxBps: 0,
        wanRxHistory: [],
        wanTxHistory: [],
        lastPollTs: null,
        lastError: null,
      };
      return this.getStatus();
    }

    try {
      if (!this.token) {
        this.token = await this.login(cfg);
      }
      let bundle: AsusHookBundle;
      try {
        bundle = await this.fetchAllHooks(cfg, this.token);
      } catch (err) {
        if (err instanceof Error && err.message === "AUTH_EXPIRED") {
          this.token = await this.login(cfg);
          bundle = await this.fetchAllHooks(cfg, this.token);
        } else {
          throw err;
        }
      }
      const parsed = parseAsusPayloads(bundle);
      this.applyParsed(cfg.host, parsed);
    } catch (err) {
      this.status = {
        ...this.status,
        configured: true,
        connected: false,
        host: cfg.host,
        lastPollTs: Date.now(),
        lastError: err instanceof Error ? err.message : String(err),
      };
    }
    return this.getStatus();
  }

  async testAndSaveConfig(
    input: RouterConfigInput,
  ): Promise<{ ok: boolean; status: RouterStatus; error?: string }> {
    const host = input.host?.trim();
    const username = input.username?.trim();
    const password = input.password ?? "";
    if (!host || !username) {
      return {
        ok: false,
        status: this.getStatus(),
        error: "Host and username are required",
      };
    }
    const useHttps = Boolean(input.useHttps);
    const port =
      typeof input.port === "number" && Number.isFinite(input.port) && input.port > 0
        ? Math.round(input.port)
        : useHttps
          ? 8443
          : 80;
    const candidate: StoredRouterConfig = { host, port, useHttps, username, password };

    try {
      const token = await this.login(candidate);
      const bundle = await this.fetchAllHooks(candidate, token);
      const parsed = parseAsusPayloads(bundle);

      this.config = candidate;
      this.token = token;
      this.prevCpu = null;
      this.prevWan = null;
      this.wanRxHistory = [];
      this.wanTxHistory = [];

      mkdirSync(dirname(this.configPath), { recursive: true });
      writeFileSync(this.configPath, JSON.stringify(candidate, null, 2), { mode: 0o600 });
      try {
        chmodSync(this.configPath, 0o600);
      } catch {
        // ignore fs chmod edge cases
      }

      this.applyParsed(host, parsed);
      return { ok: true, status: this.getStatus() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, status: this.getStatus(), error: msg };
    }
  }

  clearConfig(): RouterStatus {
    this.config = null;
    this.token = null;
    this.prevCpu = null;
    this.prevWan = null;
    this.wanRxHistory = [];
    this.wanTxHistory = [];
    this.clientsByMac.clear();
    this.clientsByIp.clear();
    if (existsSync(this.configPath)) {
      try {
        unlinkSync(this.configPath);
      } catch {
        // ignore
      }
    }
    this.status = {
      configured: false,
      connected: false,
      host: null,
      model: null,
      clientCount: 0,
      meshNodes: [],
      cpuPct: null,
      memPct: null,
      memUsedMb: null,
      memTotalMb: null,
      wanRxBps: 0,
      wanTxBps: 0,
      wanRxHistory: [],
      wanTxHistory: [],
      lastPollTs: null,
      lastError: null,
    };
    return this.getStatus();
  }
}
