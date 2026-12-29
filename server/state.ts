import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type {
  AlertEvent,
  AlertTone,
  DeviceOverridePatch,
  DeviceRole,
  LinkMedium,
  MonitoredServiceInput,
  ServiceBookmark,
  ServiceCategory,
  SpeedtestResult,
  TraceVantageInput,
  WifiBand,
} from "../shared/types.ts";

export interface StoredService {
  id: string;
  name: string;
  category: ServiceCategory;
  deviceId: string | null;
  url: string;
  healthUrl: string | null;
  checkMode: "http" | "tcp";
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface StoredTraceVantage {
  id: string;
  label: string;
  sshTarget: string;
  sshPort: number | null;
  tripPath: string | null;
  createdAt: number;
}

export interface StoredOverride {
  deviceId: string;
  alias: string | null;
  role: DeviceRole | null;
  location: string | null;
  notes: string | null;
  mac: string | null;
  bookmarks: ServiceBookmark[] | null;
  pinned: boolean;
  hidden: boolean;
  trusted: boolean;
  linkMedium: LinkMedium | null;
  wifiBand: WifiBand | null;
  linkSpeedMbps: number | null;
  meshNode: string | null;
  mergedInto: string | null;
  atlasX: number | null;
  atlasY: number | null;
  updatedAt: number;
}

export interface SeenDevice {
  deviceId: string;
  firstSeen: number;
  lastSeen: number;
  lastIp: string | null;
  lastMac: string | null;
  lastHostname: string | null;
  vendor: string | null;
}

const DEFAULT_DB_PATH = resolve(
  import.meta.dir,
  "../data/aethermesh.db",
);

const MAX_ALERTS = 100;

export class StateStore {
  private db: Database;

  constructor(
    dbPath: string =
      process.env.AETHERMESH_DB_PATH ??
      process.env.STRANGELAND_DB_PATH ??
      DEFAULT_DB_PATH,
  ) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.init();
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS device_overrides (
        device_id TEXT PRIMARY KEY,
        alias TEXT,
        role TEXT,
        location TEXT,
        notes TEXT,
        mac TEXT,
        bookmarks_json TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        trusted INTEGER NOT NULL DEFAULT 0,
        link_medium TEXT,
        wifi_band TEXT,
        link_speed_mbps INTEGER,
        mesh_node TEXT,
        merged_into TEXT,
        atlas_x REAL,
        atlas_y REAL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS device_seen (
        device_id TEXT PRIMARY KEY,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        last_ip TEXT,
        last_mac TEXT,
        last_hostname TEXT,
        vendor TEXT
      );

      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        tone TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        device_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_alerts_ts ON alerts(ts DESC);

      CREATE TABLE IF NOT EXISTS monitored_services (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        device_id TEXT,
        url TEXT NOT NULL,
        health_url TEXT,
        check_mode TEXT NOT NULL DEFAULT 'http',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS speedtests (
        id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        provider TEXT NOT NULL,
        download_mbps REAL NOT NULL,
        upload_mbps REAL NOT NULL,
        idle_latency_ms REAL NOT NULL,
        idle_jitter_ms REAL NOT NULL,
        loaded_down_ms REAL,
        loaded_up_ms REAL,
        bufferbloat_grade TEXT NOT NULL,
        server_location TEXT,
        duration_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_speedtests_ts ON speedtests(ts DESC);

      CREATE TABLE IF NOT EXISTS trace_vantages (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        ssh_target TEXT NOT NULL,
        ssh_port INTEGER,
        trip_path TEXT,
        created_at INTEGER NOT NULL
      );
    `);

    // Non-destructive migration for existing v1 databases
    const cols = this.db
      .query("PRAGMA table_info(device_overrides)")
      .all() as Array<{ name: string }>;
    const existing = new Set(cols.map((c) => c.name));
    const additions: Array<[string, string]> = [
      ["trusted", "INTEGER NOT NULL DEFAULT 0"],
      ["link_medium", "TEXT"],
      ["wifi_band", "TEXT"],
      ["link_speed_mbps", "INTEGER"],
      ["mesh_node", "TEXT"],
      ["merged_into", "TEXT"],
      ["atlas_x", "REAL"],
      ["atlas_y", "REAL"],
    ];
    for (const [name, type] of additions) {
      if (!existing.has(name)) {
        this.db.exec(`ALTER TABLE device_overrides ADD COLUMN ${name} ${type}`);
      }
    }
  }

  loadOverrides(): Map<string, StoredOverride> {
    const rows = this.db
      .query(
        `SELECT device_id, alias, role, location, notes, mac, bookmarks_json, pinned, hidden,
                trusted, link_medium, wifi_band, link_speed_mbps, mesh_node, merged_into,
                atlas_x, atlas_y, updated_at
         FROM device_overrides`,
      )
      .all() as Array<{
      device_id: string;
      alias: string | null;
      role: string | null;
      location: string | null;
      notes: string | null;
      mac: string | null;
      bookmarks_json: string | null;
      pinned: number;
      hidden: number;
      trusted: number;
      link_medium: string | null;
      wifi_band: string | null;
      link_speed_mbps: number | null;
      mesh_node: string | null;
      merged_into: string | null;
      atlas_x: number | null;
      atlas_y: number | null;
      updated_at: number;
    }>;

    const map = new Map<string, StoredOverride>();
    for (const r of rows) {
      let bookmarks: ServiceBookmark[] | null = null;
      if (r.bookmarks_json) {
        try {
          const parsed = JSON.parse(r.bookmarks_json);
          if (Array.isArray(parsed)) bookmarks = parsed;
        } catch {
          bookmarks = null;
        }
      }
      map.set(r.device_id, {
        deviceId: r.device_id,
        alias: r.alias,
        role: (r.role as DeviceRole) || null,
        location: r.location,
        notes: r.notes,
        mac: r.mac,
        bookmarks,
        pinned: Boolean(r.pinned),
        hidden: Boolean(r.hidden),
        trusted: Boolean(r.trusted),
        linkMedium: (r.link_medium as LinkMedium) || null,
        wifiBand: (r.wifi_band as WifiBand) || null,
        linkSpeedMbps:
          typeof r.link_speed_mbps === "number" && Number.isFinite(r.link_speed_mbps)
            ? r.link_speed_mbps
            : null,
        meshNode: r.mesh_node ?? null,
        mergedInto: r.merged_into ?? null,
        atlasX: typeof r.atlas_x === "number" && Number.isFinite(r.atlas_x) ? r.atlas_x : null,
        atlasY: typeof r.atlas_y === "number" && Number.isFinite(r.atlas_y) ? r.atlas_y : null,
        updatedAt: r.updated_at,
      });
    }
    return map;
  }

  getOverride(deviceId: string): StoredOverride | null {
    return this.loadOverrides().get(deviceId) ?? null;
  }

  upsertOverride(deviceId: string, patch: DeviceOverridePatch): StoredOverride {
    const existing = this.db
      .query(
        `SELECT alias, role, location, notes, mac, bookmarks_json, pinned, hidden,
                trusted, link_medium, wifi_band, link_speed_mbps, mesh_node, merged_into,
                atlas_x, atlas_y
         FROM device_overrides WHERE device_id = ?`,
      )
      .get(deviceId) as {
      alias: string | null;
      role: string | null;
      location: string | null;
      notes: string | null;
      mac: string | null;
      bookmarks_json: string | null;
      pinned: number;
      hidden: number;
      trusted: number;
      link_medium: string | null;
      wifi_band: string | null;
      link_speed_mbps: number | null;
      mesh_node: string | null;
      merged_into: string | null;
      atlas_x: number | null;
      atlas_y: number | null;
    } | null;

    const alias =
      patch.alias !== undefined
        ? (patch.alias?.trim() || null)
        : (existing?.alias ?? null);
    const role =
      patch.role !== undefined ? (patch.role || null) : (existing?.role ?? null);
    const location =
      patch.location !== undefined
        ? (patch.location?.trim() || null)
        : (existing?.location ?? null);
    const notes =
      patch.notes !== undefined
        ? (patch.notes?.trim() || null)
        : (existing?.notes ?? null);
    const mac =
      patch.mac !== undefined
        ? (normalizeMac(patch.mac) ?? null)
        : (existing?.mac ?? null);
    const bookmarksJson =
      patch.bookmarks !== undefined
        ? patch.bookmarks
          ? JSON.stringify(patch.bookmarks)
          : null
        : (existing?.bookmarks_json ?? null);
    const pinned =
      patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : (existing?.pinned ?? 0);
    const hidden =
      patch.hidden !== undefined ? (patch.hidden ? 1 : 0) : (existing?.hidden ?? 0);
    const trusted =
      patch.trusted !== undefined ? (patch.trusted ? 1 : 0) : (existing?.trusted ?? 0);
    const linkMedium =
      patch.linkMedium !== undefined
        ? (patch.linkMedium && patch.linkMedium !== "unknown" ? patch.linkMedium : null)
        : (existing?.link_medium ?? null);
    const wifiBand =
      patch.wifiBand !== undefined
        ? (patch.wifiBand || null)
        : (existing?.wifi_band ?? null);
    const linkSpeedMbps =
      patch.linkSpeedMbps !== undefined
        ? (typeof patch.linkSpeedMbps === "number" &&
            Number.isFinite(patch.linkSpeedMbps) &&
            patch.linkSpeedMbps > 0
            ? Math.round(patch.linkSpeedMbps)
            : null)
        : (existing?.link_speed_mbps ?? null);
    const meshNode =
      patch.meshNode !== undefined
        ? (patch.meshNode?.trim() || null)
        : (existing?.mesh_node ?? null);
    const mergedInto =
      patch.mergedInto !== undefined
        ? (patch.mergedInto?.trim() || null)
        : (existing?.merged_into ?? null);
    const atlasX =
      patch.atlasX !== undefined
        ? (typeof patch.atlasX === "number" && Number.isFinite(patch.atlasX) ? Math.round(patch.atlasX) : null)
        : (existing?.atlas_x ?? null);
    const atlasY =
      patch.atlasY !== undefined
        ? (typeof patch.atlasY === "number" && Number.isFinite(patch.atlasY) ? Math.round(patch.atlasY) : null)
        : (existing?.atlas_y ?? null);
    const updatedAt = Date.now();

    this.db
      .query(
        `INSERT INTO device_overrides (
           device_id, alias, role, location, notes, mac, bookmarks_json, pinned, hidden,
           trusted, link_medium, wifi_band, link_speed_mbps, mesh_node, merged_into,
           atlas_x, atlas_y, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           alias = excluded.alias,
           role = excluded.role,
           location = excluded.location,
           notes = excluded.notes,
           mac = excluded.mac,
           bookmarks_json = excluded.bookmarks_json,
           pinned = excluded.pinned,
           hidden = excluded.hidden,
           trusted = excluded.trusted,
           link_medium = excluded.link_medium,
           wifi_band = excluded.wifi_band,
           link_speed_mbps = excluded.link_speed_mbps,
           mesh_node = excluded.mesh_node,
           merged_into = excluded.merged_into,
           atlas_x = excluded.atlas_x,
           atlas_y = excluded.atlas_y,
           updated_at = excluded.updated_at`,
      )
      .run(
        deviceId,
        alias,
        role,
        location,
        notes,
        mac,
        bookmarksJson,
        pinned,
        hidden,
        trusted,
        linkMedium,
        wifiBand,
        linkSpeedMbps,
        meshNode,
        mergedInto,
        atlasX,
        atlasY,
        updatedAt,
      );

    let bookmarks: ServiceBookmark[] | null = null;
    if (bookmarksJson) {
      try {
        const parsed = JSON.parse(bookmarksJson);
        if (Array.isArray(parsed)) bookmarks = parsed;
      } catch {
        bookmarks = null;
      }
    }

    return {
      deviceId,
      alias,
      role: (role as DeviceRole) || null,
      location,
      notes,
      mac,
      bookmarks,
      pinned: Boolean(pinned),
      hidden: Boolean(hidden),
      trusted: Boolean(trusted),
      linkMedium: (linkMedium as LinkMedium) || null,
      wifiBand: (wifiBand as WifiBand) || null,
      linkSpeedMbps,
      meshNode,
      mergedInto,
      atlasX,
      atlasY,
      updatedAt,
    };
  }

  trustDevices(deviceIds: string[]): number {
    if (deviceIds.length === 0) return 0;
    const now = Date.now();
    const stmt = this.db.query(
      `INSERT INTO device_overrides (device_id, trusted, updated_at)
       VALUES (?, 1, ?)
       ON CONFLICT(device_id) DO UPDATE SET trusted = 1, updated_at = excluded.updated_at`,
    );
    const tx = this.db.transaction((ids: string[]) => {
      for (const id of ids) stmt.run(id, now);
      return ids.length;
    });
    return tx(deviceIds);
  }

  mergeDevice(sourceId: string, targetId: string, sourceMac?: string | null): void {
    const cleanSource = sourceId.trim();
    const cleanTarget = targetId.trim();
    if (!cleanSource || !cleanTarget || cleanSource === cleanTarget) return;
    this.upsertOverride(cleanSource, { mergedInto: cleanTarget });
    const normMac = normalizeMac(sourceMac) ?? (cleanSource.startsWith("lan:") ? normalizeMac(cleanSource.slice(4)) : null);
    if (normMac) {
      const targetOv = this.getOverride(cleanTarget);
      if (!targetOv?.mac) {
        this.upsertOverride(cleanTarget, { mac: normMac });
      }
    }
  }

  unlinkChildrenOf(primaryId: string): number {
    const res = this.db
      .query(`UPDATE device_overrides SET merged_into = NULL, updated_at = ? WHERE merged_into = ?`)
      .run(Date.now(), primaryId);
    // Also clear merged_into on primaryId itself if it was a child
    const selfRes = this.db
      .query(`UPDATE device_overrides SET merged_into = NULL, updated_at = ? WHERE device_id = ? AND merged_into IS NOT NULL`)
      .run(Date.now(), primaryId);
    return (res.changes ?? 0) + (selfRes.changes ?? 0);
  }

  clearAtlasPositions(): number {
    const res = this.db
      .query(
        `UPDATE device_overrides SET atlas_x = NULL, atlas_y = NULL, updated_at = ?
         WHERE atlas_x IS NOT NULL OR atlas_y IS NOT NULL`,
      )
      .run(Date.now());
    return res.changes ?? 0;
  }

  loadSeenDevices(): Map<string, SeenDevice> {
    const rows = this.db
      .query(
        `SELECT device_id, first_seen, last_seen, last_ip, last_mac, last_hostname, vendor
         FROM device_seen`,
      )
      .all() as Array<{
      device_id: string;
      first_seen: number;
      last_seen: number;
      last_ip: string | null;
      last_mac: string | null;
      last_hostname: string | null;
      vendor: string | null;
    }>;

    const map = new Map<string, SeenDevice>();
    for (const r of rows) {
      map.set(r.device_id, {
        deviceId: r.device_id,
        firstSeen: r.first_seen,
        lastSeen: r.last_seen,
        lastIp: r.last_ip,
        lastMac: r.last_mac,
        lastHostname: r.last_hostname,
        vendor: r.vendor,
      });
    }
    return map;
  }

  recordSeen(entry: {
    deviceId: string;
    ts: number;
    ip: string | null;
    mac: string | null;
    hostname: string | null;
    vendor: string | null;
  }): boolean {
    const existing = this.db
      .query(`SELECT first_seen FROM device_seen WHERE device_id = ?`)
      .get(entry.deviceId) as { first_seen: number } | null;

    if (!existing) {
      this.db
        .query(
          `INSERT INTO device_seen (device_id, first_seen, last_seen, last_ip, last_mac, last_hostname, vendor)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.deviceId,
          entry.ts,
          entry.ts,
          entry.ip,
          entry.mac,
          entry.hostname,
          entry.vendor,
        );
      return true;
    }

    this.db
      .query(
        `UPDATE device_seen
         SET last_seen = ?, last_ip = COALESCE(?, last_ip), last_mac = COALESCE(?, last_mac),
             last_hostname = COALESCE(?, last_hostname), vendor = COALESCE(?, vendor)
         WHERE device_id = ?`,
      )
      .run(
        entry.ts,
        entry.ip,
        entry.mac,
        entry.hostname,
        entry.vendor,
        entry.deviceId,
      );
    return false;
  }

  addAlert(input: {
    tone: AlertTone;
    title: string;
    detail: string;
    deviceId?: string;
    ts?: number;
  }): AlertEvent {
    const ts = input.ts ?? Date.now();
    const id = `${ts}-${Math.random().toString(36).slice(2, 8)}`;
    const event: AlertEvent = {
      id,
      ts,
      tone: input.tone,
      title: input.title,
      detail: input.detail,
      deviceId: input.deviceId,
    };

    this.db
      .query(
        `INSERT INTO alerts (id, ts, tone, title, detail, device_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, ts, event.tone, event.title, event.detail, event.deviceId ?? null);

    this.db
      .query(
        `DELETE FROM alerts WHERE id NOT IN (
           SELECT id FROM alerts ORDER BY ts DESC LIMIT ?
         )`,
      )
      .run(MAX_ALERTS);

    return event;
  }

  listAlerts(limit: number = 40): AlertEvent[] {
    const rows = this.db
      .query(
        `SELECT id, ts, tone, title, detail, device_id
         FROM alerts ORDER BY ts DESC LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      ts: number;
      tone: AlertTone;
      title: string;
      detail: string;
      device_id: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      tone: r.tone,
      title: r.title,
      detail: r.detail,
      deviceId: r.device_id ?? undefined,
    }));
  }

  // ── Monitored Services ──────────────────────────────────
  listServices(): StoredService[] {
    const rows = this.db
      .query(
        `SELECT id, name, category, device_id, url, health_url, check_mode, enabled, created_at, updated_at
         FROM monitored_services
         ORDER BY category ASC, name COLLATE NOCASE ASC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      category: string;
      device_id: string | null;
      url: string;
      health_url: string | null;
      check_mode: string;
      enabled: number;
      created_at: number;
      updated_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      category: (["media", "downloads", "infra", "app", "other"].includes(r.category)
        ? r.category
        : "other") as ServiceCategory,
      deviceId: r.device_id ?? null,
      url: r.url,
      healthUrl: r.health_url ?? null,
      checkMode: r.check_mode === "tcp" ? "tcp" : "http",
      enabled: Boolean(r.enabled),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  getService(id: string): StoredService | null {
    return this.listServices().find((s) => s.id === id) ?? null;
  }

  upsertService(input: MonitoredServiceInput, existingId?: string): StoredService {
    const name = input.name.trim();
    const url = input.url.trim();
    if (!name) throw new Error("Service name is required");
    if (!isValidServiceUrl(url)) {
      throw new Error("URL must start with http://, https://, tcp://, or host:port");
    }
    const healthUrl = input.healthUrl?.trim() || null;
    if (healthUrl && !isValidServiceUrl(healthUrl)) {
      throw new Error("Health URL must start with http://, https://, tcp://, or host:port");
    }
    const category: ServiceCategory =
      input.category && ["media", "downloads", "infra", "app", "other"].includes(input.category)
        ? input.category
        : "app";
    const checkMode: "http" | "tcp" =
      input.checkMode === "tcp" || url.startsWith("tcp://") ? "tcp" : "http";
    const enabled = input.enabled !== false;
    const deviceId = input.deviceId?.trim() || null;
    const now = Date.now();
    const id = existingId?.trim() || `svc-${Math.random().toString(36).slice(2, 10)}`;
    const prev = existingId ? this.getService(id) : null;
    const createdAt = prev?.createdAt ?? now;

    this.db
      .query(
        `INSERT INTO monitored_services (
           id, name, category, device_id, url, health_url, check_mode, enabled, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           category = excluded.category,
           device_id = excluded.device_id,
           url = excluded.url,
           health_url = excluded.health_url,
           check_mode = excluded.check_mode,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        name,
        category,
        deviceId,
        url,
        healthUrl,
        checkMode,
        enabled ? 1 : 0,
        createdAt,
        now,
      );

    return {
      id,
      name,
      category,
      deviceId,
      url,
      healthUrl,
      checkMode,
      enabled,
      createdAt,
      updatedAt: now,
    };
  }

  deleteService(id: string): boolean {
    const res = this.db.query(`DELETE FROM monitored_services WHERE id = ?`).run(id);
    return (res.changes ?? 0) > 0;
  }

  // ── Speedtest History ───────────────────────────────────
  addSpeedtest(result: SpeedtestResult): void {
    this.db
      .query(
        `INSERT INTO speedtests (
           id, ts, provider, download_mbps, upload_mbps, idle_latency_ms, idle_jitter_ms,
           loaded_down_ms, loaded_up_ms, bufferbloat_grade, server_location, duration_ms
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        result.id,
        result.ts,
        result.provider,
        result.downloadMbps,
        result.uploadMbps,
        result.idleLatencyMs,
        result.idleJitterMs,
        result.loadedDownLatencyMs,
        result.loadedUpLatencyMs,
        result.bufferbloatGrade,
        result.serverLocation,
        result.durationMs,
      );

    this.db
      .query(
        `DELETE FROM speedtests WHERE id NOT IN (
           SELECT id FROM speedtests ORDER BY ts DESC LIMIT 30
         )`,
      )
      .run();
  }

  listSpeedtests(limit: number = 12): SpeedtestResult[] {
    const rows = this.db
      .query(
        `SELECT id, ts, provider, download_mbps, upload_mbps, idle_latency_ms, idle_jitter_ms,
                loaded_down_ms, loaded_up_ms, bufferbloat_grade, server_location, duration_ms
         FROM speedtests ORDER BY ts DESC LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      ts: number;
      provider: string;
      download_mbps: number;
      upload_mbps: number;
      idle_latency_ms: number;
      idle_jitter_ms: number;
      loaded_down_ms: number | null;
      loaded_up_ms: number | null;
      bufferbloat_grade: string;
      server_location: string | null;
      duration_ms: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      provider: "cloudflare",
      downloadMbps: r.download_mbps,
      uploadMbps: r.upload_mbps,
      idleLatencyMs: r.idle_latency_ms,
      idleJitterMs: r.idle_jitter_ms,
      loadedDownLatencyMs: r.loaded_down_ms,
      loadedUpLatencyMs: r.loaded_up_ms,
      bufferbloatGrade: (["A+", "A", "B", "C", "D", "F"].includes(r.bufferbloat_grade)
        ? r.bufferbloat_grade
        : "C") as SpeedtestResult["bufferbloatGrade"],
      serverLocation: r.server_location,
      durationMs: r.duration_ms,
    }));
  }

  // ── Trippy Trace Vantages ───────────────────────────────
  listTraceVantages(): StoredTraceVantage[] {
    const rows = this.db
      .query(
        `SELECT id, label, ssh_target, ssh_port, trip_path, created_at
         FROM trace_vantages ORDER BY created_at ASC`,
      )
      .all() as Array<{
      id: string;
      label: string;
      ssh_target: string;
      ssh_port: number | null;
      trip_path: string | null;
      created_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      sshTarget: r.ssh_target,
      sshPort: typeof r.ssh_port === "number" ? r.ssh_port : null,
      tripPath: r.trip_path ?? null,
      createdAt: r.created_at,
    }));
  }

  getTraceVantage(id: string): StoredTraceVantage | null {
    return this.listTraceVantages().find((v) => v.id === id) ?? null;
  }

  upsertTraceVantage(input: TraceVantageInput, existingId?: string): StoredTraceVantage {
    const label = input.label.trim();
    const sshTarget = input.sshTarget.trim();
    if (!label) throw new Error("Vantage label is required");
    if (!sshTarget) throw new Error("SSH target is required");
    const sshPort =
      typeof input.sshPort === "number" &&
      Number.isInteger(input.sshPort) &&
      input.sshPort >= 1 &&
      input.sshPort <= 65535
        ? input.sshPort
        : null;
    const tripPath = input.tripPath?.trim() || null;
    const id = existingId?.trim() || `vnt-${Math.random().toString(36).slice(2, 10)}`;
    const prev = existingId ? this.getTraceVantage(id) : null;
    const createdAt = prev?.createdAt ?? Date.now();

    this.db
      .query(
        `INSERT INTO trace_vantages (id, label, ssh_target, ssh_port, trip_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label,
           ssh_target = excluded.ssh_target,
           ssh_port = excluded.ssh_port,
           trip_path = excluded.trip_path`,
      )
      .run(id, label, sshTarget, sshPort, tripPath, createdAt);

    return { id, label, sshTarget, sshPort, tripPath, createdAt };
  }

  deleteTraceVantage(id: string): boolean {
    const res = this.db.query(`DELETE FROM trace_vantages WHERE id = ?`).run(id);
    return (res.changes ?? 0) > 0;
  }

  close(): void {
    this.db.close();
  }
}

export function isValidServiceUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  if (/^(https?|tcp):\/\/[^\s]+$/i.test(s)) return true;
  if (/^[a-zA-Z0-9._-]+:\d{1,5}$/.test(s)) return true;
  return false;
}

export function normalizeMac(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const hex = raw.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g)?.join(":") ?? null;
}
