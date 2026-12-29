export type DeviceRole =
  | "network"
  | "compute"
  | "mobile"
  | "cameras"
  | "gaming"
  | "other";

export type ConnectivityKind =
  | "self"
  | "lan"
  | "tailscale_lan"
  | "tailscale_direct"
  | "tailscale_relay"
  | "offline";

export type DeviceSource = "tailscale" | "lan" | "host" | "router";

export type AlertTone = "cyan" | "bull" | "amb" | "bear" | "pur";

export type LinkMedium = "wired" | "wifi" | "cellular" | "unknown";

export type LinkMediumSource = "router" | "host" | "inferred" | "user";

export type WifiBand = "2.4G" | "5G" | "5G-2" | "6G";

export interface ServiceBookmark {
  label: string;
  url: string;
  protocol?: string;
  port?: number;
}

export interface RouterMeshNode {
  name: string;
  mac: string | null;
  ip: string | null;
  isMain: boolean;
  backhaul: string | null;
  backhaulRssiDbm: number | null;
}

export interface RouterStatus {
  configured: boolean;
  connected: boolean;
  host: string | null;
  model: string | null;
  clientCount: number;
  meshNodes: RouterMeshNode[];
  cpuPct: number | null;
  memPct: number | null;
  memUsedMb: number | null;
  memTotalMb: number | null;
  wanRxBps: number;
  wanTxBps: number;
  wanRxHistory: number[];
  wanTxHistory: number[];
  lastPollTs: number | null;
  lastError: string | null;
}

export interface WeatherTelemetry {
  gatewayRttMs: number | null;
  ispRttMs: number | null;
  ispJitterMs: number | null;
  ispLossPct: number | null;
  ispTarget: string;
  tailnetAvgRttMs: number | null;
  gatewayHistory: number[];
  ispHistory: number[];
  tailnetHistory: number[];
  ispAvailability: number[];
  ispUptimePct: number | null;
}

export interface RouterConfigInput {
  host: string;
  port?: number;
  useHttps?: boolean;
  username: string;
  password: string;
}

export interface DeviceRecord {
  id: string;
  name: string;
  hostname: string | null;
  alias: string | null;
  role: DeviceRole;
  roleSource: "auto" | "user";
  location: string | null;
  connectivity: ConnectivityKind;
  online: boolean;
  isSelf: boolean;
  isGateway: boolean;
  os: string | null;
  vendor: string | null;
  mac: string | null;
  lanIp: string | null;
  tailscaleIp: string | null;
  dnsName: string | null;
  curAddr: string | null;
  relay: string | null;
  relayRegionName: string | null;
  linkMedium: LinkMedium;
  linkMediumSource: LinkMediumSource;
  wifiBand: WifiBand | null;
  rssiDbm: number | null;
  linkSpeedMbps: number | null;
  meshNode: string | null;
  rttMs: number | null;
  jitterMs: number | null;
  lossPct: number | null;
  availabilityHistory: number[];
  uptimePct: number | null;
  rxBytes: number;
  txBytes: number;
  rxRateBps: number;
  txRateBps: number;
  rxHistory: number[];
  txHistory: number[];
  rttHistory: number[];
  lastSeen: number;
  lastHandshake: number | null;
  exitNode: boolean;
  exitNodeOption: boolean;
  tags: string[];
  openPorts: number[];
  mdnsServices: string[];
  bookmarks: ServiceBookmark[];
  notes: string | null;
  pinned: boolean;
  hidden: boolean;
  trusted: boolean;
  linkedIds: string[];
  mergeCandidates: Array<{ id: string; name: string; reason: string }>;
  atlasX: number | null;
  atlasY: number | null;
  sources: DeviceSource[];
}

export interface HostTelemetry {
  hostname: string;
  cpuPct: number;
  memUsedGb: number;
  memTotalGb: number;
  memPct: number;
  diskUsedGb: number;
  diskTotalGb: number;
  diskPct: number;
  loadAvg: [number, number, number];
  uptimeSec: number;
  tempC: number | null;
  netRxBps: number;
  netTxBps: number;
  cpuHistory: number[];
  ramHistory: number[];
  iface: string | null;
  nicSpeedMbps: number | null;
  nicDuplex: string | null;
  nicMedium: LinkMedium;
  nicMac: string | null;
}

export interface AlertEvent {
  id: string;
  ts: number;
  tone: AlertTone;
  title: string;
  detail: string;
  deviceId?: string;
}

export interface RoleSummary {
  role: DeviceRole;
  online: number;
  total: number;
  direct: number;
  relay: number;
  avgRttMs: number | null;
  totalRxBps: number;
  totalTxBps: number;
}

export type ServiceCategory = "media" | "downloads" | "infra" | "app" | "other";

export type ServiceStatusKind = "up" | "degraded" | "down" | "unknown";

export interface MonitoredService {
  id: string;
  name: string;
  category: ServiceCategory;
  deviceId: string | null;
  deviceName: string | null;
  url: string;
  healthUrl: string | null;
  checkMode: "http" | "tcp";
  enabled: boolean;
  status: ServiceStatusKind;
  httpStatus: number | null;
  latencyMs: number | null;
  latencyHistory: number[];
  uptimePct: number | null;
  lastCheckTs: number | null;
  lastError: string | null;
  createdAt: number;
}

export interface MonitoredServiceInput {
  name: string;
  category?: ServiceCategory;
  deviceId?: string | null;
  url: string;
  healthUrl?: string | null;
  checkMode?: "http" | "tcp";
  enabled?: boolean;
}

export interface SpeedtestResult {
  id: string;
  ts: number;
  provider: "cloudflare";
  downloadMbps: number;
  uploadMbps: number;
  idleLatencyMs: number;
  idleJitterMs: number;
  loadedDownLatencyMs: number | null;
  loadedUpLatencyMs: number | null;
  bufferbloatGrade: "A+" | "A" | "B" | "C" | "D" | "F";
  serverLocation: string | null;
  durationMs: number;
}

export interface SpeedtestState {
  running: boolean;
  phase: "idle" | "latency" | "download" | "upload";
  progressPct: number;
  latest: SpeedtestResult | null;
  history: SpeedtestResult[];
  lastError: string | null;
}

export interface TraceVantage {
  id: string;
  label: string;
  kind: "local" | "ssh";
  sshTarget: string | null;
  sshPort: number | null;
  tripPath: string | null;
  createdAt: number;
}

export interface TraceVantageInput {
  label: string;
  sshTarget: string;
  sshPort?: number | null;
  tripPath?: string | null;
}

export interface TrippyHop {
  ttl: number;
  hosts: Array<{ ip: string; hostname: string | null }>;
  sent: number;
  recv: number;
  lossPct: number;
  lastMs: number | null;
  avgMs: number | null;
  bestMs: number | null;
  worstMs: number | null;
  jitterMs: number | null;
  stddevMs: number | null;
  deltaFromPrevMs: number | null;
  lastHistory?: number[];
}

export interface TrippyTraceResult {
  ok: boolean;
  vantageId: string;
  vantageLabel: string;
  target: string;
  resolvedIp: string | null;
  protocol: "icmp" | "udp" | "tcp";
  cycles: number;
  durationMs: number;
  hops: TrippyHop[];
  worstJumpTtl: number | null;
  maxAvgMs: number;
  streaming?: boolean;
  rounds?: number;
  error?: string;
}

export interface TrippyTraceRequest {
  target: string;
  protocol?: "icmp" | "udp" | "tcp";
  cycles?: number;
  vantageIds?: string[];
}

export interface AetherMeshSnapshot {
  ts: number;
  host: HostTelemetry;
  gatewayId: string | null;
  gatewayIp: string | null;
  lanCidr: string | null;
  tailnetName: string | null;
  tailscaleRunning: boolean;
  router: RouterStatus;
  weather: WeatherTelemetry;
  devices: DeviceRecord[];
  roleSummaries: RoleSummary[];
  alerts: AlertEvent[];
  services: MonitoredService[];
  speedtest: SpeedtestState;
  traceVantages: TraceVantage[];
  demoMode: boolean;
  lastLanScanTs: number | null;
  scanning: boolean;
}

export interface PingHop {
  seq: number;
  via: string;
  isDirect: boolean;
  relay?: string;
  rttMs: number;
}

export interface PingResult {
  deviceId: string;
  ok: boolean;
  kind: "tailscale" | "icmp" | "combined";
  target: string;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  lossPct: number;
  hops: PingHop[];
  rawLines: string[];
  error?: string;
}

export interface PortProbeEntry {
  port: number;
  service: string;
  protocol: string;
  suggestedUrl?: string;
  suggestedHealthUrl?: string;
}

export interface PortProbeResult {
  deviceId: string;
  ip: string;
  ok: boolean;
  openPorts: PortProbeEntry[];
  durationMs: number;
  error?: string;
}

export interface DeviceOverridePatch {
  alias?: string | null;
  role?: DeviceRole | null;
  location?: string | null;
  notes?: string | null;
  mac?: string | null;
  bookmarks?: ServiceBookmark[] | null;
  pinned?: boolean;
  hidden?: boolean;
  trusted?: boolean;
  linkMedium?: LinkMedium | null;
  wifiBand?: WifiBand | null;
  linkSpeedMbps?: number | null;
  meshNode?: string | null;
  mergedInto?: string | null;
  atlasX?: number | null;
  atlasY?: number | null;
}

export interface WolResult {
  deviceId: string;
  ok: boolean;
  mac?: string;
  broadcastIp?: string;
  error?: string;
}

export const ROLE_ORDER: readonly DeviceRole[] = [
  "network",
  "compute",
  "mobile",
  "cameras",
  "gaming",
  "other",
];

export const ROLE_LABELS: Record<DeviceRole, string> = {
  network: "Network",
  compute: "Compute",
  mobile: "Mobile",
  cameras: "Cameras",
  gaming: "Gaming",
  other: "Other",
};
