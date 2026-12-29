import { existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import type {
  AetherMeshSnapshot,
  DeviceOverridePatch,
  MonitoredServiceInput,
  RouterConfigInput,
  TraceVantageInput,
  TrippyTraceRequest,
} from "../shared/types.ts";
import { AetherMeshAggregator, redactSnapshot } from "./aggregator.ts";
import { probePorts, sendWakeOnLan } from "./collectors/actions.ts";
import {
  buildDemoStreamTick,
  buildDemoTrace,
  runTrippyTrace,
  spawnTrippyStream,
  testTraceVantage,
  validateSshTarget,
  validateTraceTarget,
  validateTripPath,
} from "./collectors/trippy.ts";
import { StateStore } from "./state.ts";

const DIST_DIR = resolve(import.meta.dir, "../frontend/dist");
const STARTED_AT = Date.now();

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function isDemoParam(url: URL): boolean {
  return url.searchParams.get("demo") === "1" || url.searchParams.get("demo") === "true";
}

export function createApp(options?: {
  dbPath?: string;
  distDir?: string;
  store?: StateStore;
  aggregator?: AetherMeshAggregator;
}) {
  const store = options?.store ?? new StateStore(options?.dbPath);
  const aggregator = options?.aggregator ?? new AetherMeshAggregator(store);
  const distDir = options?.distDir ?? DIST_DIR;

  const handleRequest = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method.toUpperCase();

    // API routes
    if (path === "/api/health" && method === "GET") {
      const snap = aggregator.getSnapshot(false);
      return json({
        ok: true,
        uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
        clients: aggregator.getClientCount(),
        tailscaleRunning: snap.tailscaleRunning,
        deviceCount: snap.devices.length,
        lanCidr: snap.lanCidr,
        memoryMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      });
    }

    if (path === "/api/snapshot" && method === "GET") {
      return json(aggregator.getSnapshot(isDemoParam(url)));
    }

    if (path === "/api/stream" && method === "GET") {
      const demo = isDemoParam(url);
      const encoder = new TextEncoder();
      let unsubscribe: (() => void) | null = null;
      let heartbeat: Timer | null = null;
      let closed = false;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (chunk: string) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              cleanup();
            }
          };

          const cleanup = () => {
            if (closed) return;
            closed = true;
            if (heartbeat) clearInterval(heartbeat);
            heartbeat = null;
            if (unsubscribe) unsubscribe();
            unsubscribe = null;
            try {
              controller.close();
            } catch {
              // ignore
            }
          };

          const sendSnap = (snap: AetherMeshSnapshot) => {
            const payload = demo ? redactSnapshot(snap) : snap;
            send(`event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`);
          };

          // Initial burst
          sendSnap(aggregator.getSnapshot(false));

          unsubscribe = aggregator.subscribe((snap) => sendSnap(snap));
          heartbeat = setInterval(() => {
            send(`: heartbeat ${Date.now()}\n\n`);
          }, 15_000);

          req.signal.addEventListener("abort", cleanup, { once: true });
        },
        cancel() {
          closed = true;
          if (heartbeat) clearInterval(heartbeat);
          if (unsubscribe) unsubscribe();
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    if (path === "/api/router/status" && method === "GET") {
      return json(aggregator.getRouterStatus());
    }

    if (path === "/api/router/config" && method === "POST") {
      let body: RouterConfigInput;
      try {
        body = (await req.json()) as RouterConfigInput;
      } catch {
        return json({ ok: false, error: "Invalid JSON body" }, 400);
      }
      const res = await aggregator.configureRouter(body);
      return json(
        {
          ok: res.ok,
          status: res.status,
          error: res.error,
          snapshot: isDemoParam(url) ? redactSnapshot(res.snapshot) : res.snapshot,
        },
        res.ok ? 200 : 400,
      );
    }

    if (path === "/api/router/config" && method === "DELETE") {
      const res = aggregator.clearRouterConfig();
      return json({
        ok: true,
        status: res.status,
        snapshot: isDemoParam(url) ? redactSnapshot(res.snapshot) : res.snapshot,
      });
    }

    if (path === "/api/devices/trust-all" && method === "POST") {
      const res = aggregator.trustAllVisible();
      return json({
        ok: true,
        count: res.count,
        snapshot: isDemoParam(url) ? redactSnapshot(res.snapshot) : res.snapshot,
      });
    }

    if (path === "/api/atlas/reset" && method === "POST") {
      const snap = aggregator.resetAtlasLayout();
      return json({
        ok: true,
        snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
      });
    }

    // ── Monitored Services ────────────────────────────────
    if (path === "/api/services" && method === "POST") {
      let body: MonitoredServiceInput;
      try {
        body = (await req.json()) as MonitoredServiceInput;
      } catch {
        return json({ ok: false, error: "Invalid JSON body" }, 400);
      }
      try {
        const service = store.upsertService(body);
        const snap = await aggregator.runServiceChecks();
        return json({
          ok: true,
          service,
          snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
        });
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
      }
    }

    if (path === "/api/services/check" && method === "POST") {
      const snap = await aggregator.runServiceChecks();
      return json({
        ok: true,
        snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
      });
    }

    const serviceIdMatch = /^\/api\/services\/([^/]+)$/.exec(path);
    if (serviceIdMatch) {
      const svcId = decodeURIComponent(serviceIdMatch[1]);
      if (method === "PUT") {
        let body: MonitoredServiceInput;
        try {
          body = (await req.json()) as MonitoredServiceInput;
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }
        try {
          const service = store.upsertService(body, svcId);
          const snap = await aggregator.runServiceChecks();
          return json({
            ok: true,
            service,
            snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
          });
        } catch (err) {
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (method === "DELETE") {
        const deleted = store.deleteService(svcId);
        const snap = aggregator.notifyOverrideChanged();
        return json(
          {
            ok: deleted,
            snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
          },
          deleted ? 200 : 404,
        );
      }
    }

    // ── On-Demand Cloudflare Speedtest ────────────────────
    if (path === "/api/speedtest/run" && method === "POST") {
      if (isDemoParam(url)) {
        return json({ ok: false, error: "Exit demo mode to run live speedtest" }, 400);
      }
      const res = aggregator.startSpeedtest();
      return json({ ok: true, started: res.started, state: res.state }, res.started ? 202 : 200);
    }

    // ── Trippy Multi-Vantage Traceroute ───────────────────
    if (path === "/api/trace/stream" && method === "GET") {
      const target = validateTraceTarget(url.searchParams.get("target") ?? "");
      if (!target) {
        return json({ ok: false, error: "Valid target hostname or IP address required" }, 400);
      }
      const rawProto = url.searchParams.get("protocol");
      const protocol: "icmp" | "udp" | "tcp" =
        rawProto === "udp" || rawProto === "tcp" ? rawProto : "icmp";
      const rawVantages = url.searchParams.get("vantages") ?? "local";
      const requestedIds = Array.from(
        new Set(rawVantages.split(",").map((s) => s.trim()).filter(Boolean)),
      ).slice(0, 2);
      const allVantages = aggregator.getTraceVantages();
      const selected = requestedIds
        .map((id) => allVantages.find((v) => v.id === id))
        .filter((v): v is NonNullable<typeof v> => Boolean(v));
      if (selected.length === 0) {
        return json({ ok: false, error: "No matching vantage host found" }, 404);
      }

      const demo = isDemoParam(url);
      const encoder = new TextEncoder();
      const MAX_STREAM_MS = 5 * 60_000;
      let closed = false;
      let heartbeat: Timer | null = null;
      let maxTimer: Timer | null = null;
      let demoTimer: Timer | null = null;
      const stoppers: Array<() => void> = [];

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (chunk: string) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              cleanup();
            }
          };

          const cleanup = () => {
            if (closed) return;
            closed = true;
            if (heartbeat) clearInterval(heartbeat);
            if (maxTimer) clearTimeout(maxTimer);
            if (demoTimer) clearInterval(demoTimer);
            heartbeat = null;
            maxTimer = null;
            demoTimer = null;
            for (const stop of stoppers) {
              try {
                stop();
              } catch {
                // ignore
              }
            }
            stoppers.length = 0;
            try {
              controller.close();
            } catch {
              // ignore
            }
          };

          if (demo) {
            const demoHist = selected.map(() => new Map<number, number[]>());
            let tick = 0;
            const emitDemo = () => {
              tick++;
              selected.forEach((v, idx) => {
                const labelV =
                  v.kind === "local" ? v : { ...v, label: `REMOTE-VANTAGE-0${idx + 1}` };
                const payload = buildDemoStreamTick(
                  labelV,
                  { target: "demo.example", protocol },
                  tick,
                  demoHist[idx],
                );
                send(`event: trace\ndata: ${JSON.stringify(payload)}\n\n`);
              });
            };
            emitDemo();
            demoTimer = setInterval(emitDemo, 1000);
          } else {
            let active = selected.length;
            for (const v of selected) {
              const handle = spawnTrippyStream(
                v,
                { target, protocol, intervalMs: 1000 },
                {
                  onUpdate: (res) => {
                    send(`event: trace\ndata: ${JSON.stringify(res)}\n\n`);
                  },
                  onError: (res) => {
                    send(`event: trace\ndata: ${JSON.stringify(res)}\n\n`);
                    active--;
                    if (active <= 0) {
                      send(`event: ended\ndata: ${JSON.stringify({ reason: "error" })}\n\n`);
                      cleanup();
                    }
                  },
                  onClose: () => {
                    active--;
                    if (active <= 0) {
                      send(`event: ended\ndata: ${JSON.stringify({ reason: "complete" })}\n\n`);
                      cleanup();
                    }
                  },
                },
              );
              stoppers.push(handle.stop);
            }
          }

          heartbeat = setInterval(() => {
            send(`: heartbeat ${Date.now()}\n\n`);
          }, 15_000);

          maxTimer = setTimeout(() => {
            send(`event: ended\ndata: ${JSON.stringify({ reason: "max_duration" })}\n\n`);
            cleanup();
          }, MAX_STREAM_MS);

          req.signal.addEventListener("abort", cleanup, { once: true });
        },
        cancel() {
          closed = true;
          if (heartbeat) clearInterval(heartbeat);
          if (maxTimer) clearTimeout(maxTimer);
          if (demoTimer) clearInterval(demoTimer);
          for (const stop of stoppers) {
            try {
              stop();
            } catch {
              // ignore
            }
          }
          stoppers.length = 0;
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    if (path === "/api/trace/run" && method === "POST") {
      let body: TrippyTraceRequest;
      try {
        body = (await req.json()) as TrippyTraceRequest;
      } catch {
        return json({ ok: false, error: "Invalid JSON body" }, 400);
      }
      const target = validateTraceTarget(body?.target ?? "");
      if (!target) {
        return json({ ok: false, error: "Valid target hostname or IP address required" }, 400);
      }
      const protocol: "icmp" | "udp" | "tcp" =
        body.protocol === "udp" || body.protocol === "tcp" ? body.protocol : "icmp";
      const cycles = Math.max(1, Math.min(10, Math.round(Number(body.cycles) || 4)));
      const requestedIds = Array.isArray(body.vantageIds) && body.vantageIds.length > 0
        ? Array.from(new Set(body.vantageIds.map(String))).slice(0, 2)
        : ["local"];

      const allVantages = aggregator.getTraceVantages();
      const selected = requestedIds
        .map((id) => allVantages.find((v) => v.id === id))
        .filter((v): v is NonNullable<typeof v> => Boolean(v));

      if (selected.length === 0) {
        return json({ ok: false, error: "No matching vantage host found" }, 404);
      }

      if (isDemoParam(url)) {
        const results = selected.map((v, i) =>
          buildDemoTrace(
            v.kind === "local" ? v : { ...v, label: `REMOTE-VANTAGE-0${i + 1}` },
            { target: "demo.example", protocol, cycles },
          ),
        );
        return json({ ok: true, results });
      }

      const results = await Promise.all(
        selected.map((v) => runTrippyTrace(v, { target, protocol, cycles })),
      );
      return json({ ok: true, results });
    }

    if (path === "/api/trace/vantages" && method === "POST") {
      let body: TraceVantageInput;
      try {
        body = (await req.json()) as TraceVantageInput;
      } catch {
        return json({ ok: false, error: "Invalid JSON body" }, 400);
      }
      const label = (body?.label ?? "").trim();
      if (!label) return json({ ok: false, error: "Label is required" }, 400);
      const sshTarget = validateSshTarget(body?.sshTarget ?? "");
      if (!sshTarget) {
        return json({ ok: false, error: "Invalid SSH target (use user@host or hostname)" }, 400);
      }
      const tripPath = validateTripPath(body?.tripPath);
      if (!tripPath) {
        return json({ ok: false, error: "Invalid trip binary path" }, 400);
      }
      const sshPort =
        body?.sshPort !== undefined && body?.sshPort !== null && String(body.sshPort).trim() !== ""
          ? Number(body.sshPort)
          : null;
      if (sshPort !== null && (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535)) {
        return json({ ok: false, error: "SSH port must be between 1 and 65535" }, 400);
      }

      try {
        const vantage = store.upsertTraceVantage({
          label,
          sshTarget,
          sshPort,
          tripPath,
        });
        const snap = aggregator.notifyOverrideChanged();
        return json({
          ok: true,
          vantage,
          snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
        });
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
      }
    }

    const vantageTestMatch = /^\/api\/trace\/vantages\/([^/]+)\/test$/.exec(path);
    if (vantageTestMatch && method === "POST") {
      const id = decodeURIComponent(vantageTestMatch[1]);
      const vantage = aggregator.getTraceVantages().find((v) => v.id === id);
      if (!vantage) return json({ ok: false, error: "Vantage not found" }, 404);
      const res = await testTraceVantage(vantage);
      return json(res, res.ok ? 200 : 400);
    }

    const vantageIdMatch = /^\/api\/trace\/vantages\/([^/]+)$/.exec(path);
    if (vantageIdMatch && method === "DELETE") {
      const id = decodeURIComponent(vantageIdMatch[1]);
      if (id === "local") {
        return json({ ok: false, error: "Cannot delete built-in local vantage" }, 400);
      }
      const deleted = store.deleteTraceVantage(id);
      const snap = aggregator.notifyOverrideChanged();
      return json(
        {
          ok: deleted,
          snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
        },
        deleted ? 200 : 404,
      );
    }

    if (path === "/api/devices/merge" && method === "POST") {
      let body: { sourceId?: string; targetId?: string };
      try {
        body = (await req.json()) as { sourceId?: string; targetId?: string };
      } catch {
        return json({ ok: false, error: "Invalid JSON body" }, 400);
      }
      const sourceId = body?.sourceId?.trim();
      const targetId = body?.targetId?.trim();
      if (!sourceId || !targetId || sourceId === targetId) {
        return json({ ok: false, error: "Valid distinct sourceId and targetId required" }, 400);
      }
      const snap = aggregator.mergeDeviceNodes(sourceId, targetId);
      return json({
        ok: true,
        snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
      });
    }

    const unlinkMatch = /^\/api\/devices\/([^/]+)\/unlink$/.exec(path);
    if (unlinkMatch && method === "POST") {
      const deviceId = decodeURIComponent(unlinkMatch[1]);
      const snap = aggregator.unlinkDeviceNodes(deviceId);
      return json({
        ok: true,
        snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
      });
    }

    if (path === "/api/scan" && method === "POST") {
      const res = await aggregator.runLanScan();
      return json({
        ran: res.ran,
        cooldownRemainingMs: res.cooldownRemainingMs,
        snapshot: isDemoParam(url) ? redactSnapshot(res.snapshot) : res.snapshot,
      });
    }

    const deviceMatch = /^\/api\/devices\/([^/]+)\/(override|ping|ports|wol)$/.exec(path);
    if (deviceMatch && method === "POST") {
      const deviceId = decodeURIComponent(deviceMatch[1]);
      const action = deviceMatch[2];

      if (action === "override") {
        let body: DeviceOverridePatch;
        try {
          body = (await req.json()) as DeviceOverridePatch;
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }
        const saved = store.upsertOverride(deviceId, body);
        const snap = aggregator.notifyOverrideChanged();
        return json({
          ok: true,
          override: saved,
          snapshot: isDemoParam(url) ? redactSnapshot(snap) : snap,
        });
      }

      if (action === "ping") {
        const res = await aggregator.pingDevice(deviceId);
        if (!res) return json({ ok: false, error: "Device not found" }, 404);
        return json(res);
      }

      if (action === "ports") {
        const dev = aggregator.getSnapshot(false).devices.find((d) => d.id === deviceId);
        if (!dev) return json({ ok: false, error: "Device not found" }, 404);
        const ip = dev.lanIp || dev.tailscaleIp;
        if (!ip) {
          return json({ ok: false, error: "Device has no reachable IP" }, 400);
        }
        let customPorts: number[] | undefined;
        try {
          const maybe = (await req.json()) as { ports?: number[] };
          if (Array.isArray(maybe?.ports)) customPorts = maybe.ports;
        } catch {
          // optional body
        }
        const res = await probePorts(deviceId, ip, customPorts);
        if (res.ok) {
          aggregator.recordOpenPorts(
            deviceId,
            res.openPorts.map((p) => p.port),
          );
        }
        return json(res);
      }

      if (action === "wol") {
        const dev = aggregator.getSnapshot(false).devices.find((d) => d.id === deviceId);
        if (!dev) return json({ ok: false, error: "Device not found" }, 404);
        let mac = dev.mac;
        try {
          const maybe = (await req.json()) as { mac?: string };
          if (maybe?.mac) mac = maybe.mac;
        } catch {
          // optional body
        }
        if (!mac) {
          return json({ deviceId, ok: false, error: "No MAC address configured for this device" }, 400);
        }
        const res = await sendWakeOnLan(deviceId, mac, aggregator.getLanCidr());
        if (res.ok) {
          store.addAlert({
            tone: "cyan",
            title: "WAKE-ON-LAN SENT",
            detail: `Magic packet broadcast for ${dev.name} (${res.mac})`,
            deviceId: dev.id,
          });
          aggregator.notifyOverrideChanged();
        }
        return json(res, res.ok ? 200 : 400);
      }
    }

    if (path.startsWith("/api/")) {
      return json({ ok: false, error: "Not found" }, 404);
    }

    // Static asset serving + SPA fallback
    const safeRel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
    const candidate = join(distDir, safeRel);
    // Prevent directory traversal
    if (!candidate.startsWith(distDir)) {
      return new Response("Forbidden", { status: 403 });
    }

    const serveFile = (filePath: string) => {
      const file = Bun.file(filePath);
      const ext = extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
      const isImmutable = filePath.includes("/assets/");
      return new Response(file, {
        headers: {
          "Content-Type": contentType,
          "Cache-Control": isImmutable
            ? "public, max-age=31536000, immutable"
            : ext === ".html" || filePath.endsWith("sw.js")
              ? "no-cache"
              : "public, max-age=3600",
        },
      });
    };

    if (existsSync(candidate) && !candidate.endsWith("/")) {
      return serveFile(candidate);
    }

    const fallback = join(distDir, "index.html");
    if (existsSync(fallback)) {
      return serveFile(fallback);
    }

    return new Response(
      "AetherMesh API is running. Run `bun run build` to build the frontend UI.",
      { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  };

  return { store, aggregator, handleRequest };
}

if (import.meta.main) {
  const port = Number(process.env.AETHERMESH_PORT ?? process.env.STRANGELAND_PORT ?? 7742);
  const hostname = process.env.AETHERMESH_HOST ?? process.env.STRANGELAND_HOST ?? "127.0.0.1";
  const app = createApp();
  await app.aggregator.warmStart();

  const server = Bun.serve({
    hostname,
    port,
    fetch: app.handleRequest,
    idleTimeout: 120,
  });

  console.log(
    `[aethermesh] listening on http://${server.hostname}:${server.port} (clients=demand-driven)`,
  );

  const shutdown = () => {
    app.aggregator.shutdown();
    app.store.close();
    server.stop(true);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
