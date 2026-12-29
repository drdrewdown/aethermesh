import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AetherMeshSnapshot, DeviceRecord } from "../../../shared/types.ts";
import { fmtAge, fmtJitter, fmtRate, fmtRtt, fmtSpeed, latencyTone, rssiMeta } from "../lib/format.ts";
import { readCanvasPalette, subscribeTheme, withAlpha, type CanvasPalette } from "../theme.ts";

export type AtlasLens = "topology" | "rf" | "latency";

interface WorldPos {
  x: number;
  y: number;
  pinned: boolean;
  ring: "core" | "sat" | "lan" | "tailnet";
}

function drawBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  col: string,
): void {
  const s = 5.5;
  ctx.strokeStyle = col;
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(x - size, y - size + s);
  ctx.lineTo(x - size, y - size);
  ctx.lineTo(x - size + s, y - size);
  ctx.moveTo(x + size - s, y - size);
  ctx.lineTo(x + size, y - size);
  ctx.lineTo(x + size, y - size + s);
  ctx.moveTo(x - size, y + size - s);
  ctx.lineTo(x - size, y + size);
  ctx.lineTo(x - size + s, y + size);
  ctx.moveTo(x + size - s, y + size);
  ctx.lineTo(x + size, y + size);
  ctx.lineTo(x + size, y + size - s);
  ctx.stroke();
}

function computeDefaultPositions(
  devices: readonly DeviceRecord[],
  gateway: DeviceRecord | null,
  satellite: DeviceRecord | null,
  satName: string | null,
): Map<string, WorldPos> {
  const map = new Map<string, WorldPos>();
  const coreX = satellite ? -160 : 0;
  const coreY = 0;
  const satX = 165;
  const satY = 12;

  if (gateway) {
    map.set(gateway.id, { x: coreX, y: coreY, pinned: false, ring: "core" });
  }
  if (satellite) {
    map.set(satellite.id, { x: satX, y: satY, pinned: false, ring: "sat" });
  }

  const selfDev = devices.find(
    (d) => d.isSelf && d.id !== gateway?.id && d.id !== satellite?.id,
  );
  if (selfDev) {
    map.set(selfDev.id, { x: coreX - 135, y: -120, pinned: false, ring: "lan" });
  }

  const lanRest = devices.filter(
    (d) =>
      d.id !== gateway?.id &&
      d.id !== satellite?.id &&
      d.id !== selfDev?.id &&
      !d.sources.includes("tailscale"),
  );
  const tsRest = devices.filter(
    (d) =>
      d.id !== gateway?.id &&
      d.id !== satellite?.id &&
      d.id !== selfDev?.id &&
      d.sources.includes("tailscale"),
  );

  const satClients = satName ? lanRest.filter((d) => d.meshNode === satName) : [];
  const mainClients = lanRest.filter((d) => !satName || d.meshNode !== satName);

  // Place main-node clients in two concentric clean rings to avoid label collisions
  mainClients.forEach((d, i) => {
    const innerCount = Math.min(9, mainClients.length);
    const isOuter = i >= innerCount;
    const idx = isOuter ? i - innerCount : i;
    const count = isOuter ? Math.max(1, mainClients.length - innerCount) : innerCount;
    const r = isOuter ? 190 : 122;
    const angle = (idx / count) * Math.PI * 1.65 + Math.PI * 0.42;
    map.set(d.id, {
      x: coreX + Math.cos(angle) * r,
      y: coreY + Math.sin(angle) * (r * 0.88),
      pinned: false,
      ring: "lan",
    });
  });

  // Place satellite-node clients in two concentric clean arcs
  satClients.forEach((d, i) => {
    const innerCount = Math.min(10, satClients.length);
    const isOuter = i >= innerCount;
    const idx = isOuter ? i - innerCount : i;
    const count = isOuter ? Math.max(1, satClients.length - innerCount) : innerCount;
    const r = isOuter ? 192 : 122;
    const angle = (idx / count) * Math.PI * 1.75 - Math.PI * 0.82;
    map.set(d.id, {
      x: satX + Math.cos(angle) * r,
      y: satY + Math.sin(angle) * (r * 0.9),
      pinned: false,
      ring: "lan",
    });
  });

  // Place remote Tailnet peers in a wide outer orbital halo
  tsRest.forEach((d, i) => {
    const angle = (i / Math.max(1, tsRest.length)) * Math.PI * 2 - Math.PI * 0.35;
    map.set(d.id, {
      x: Math.cos(angle) * 430,
      y: Math.sin(angle) * 290,
      pinned: false,
      ring: "tailnet",
    });
  });

  return map;
}

function toneHex(pal: CanvasPalette, tone: string): string {
  switch (tone) {
    case "cyan":
      return pal.cyan;
    case "bull":
      return pal.bull;
    case "pur":
      return pal.purple;
    case "amb":
      return pal.amber;
    case "bear":
      return pal.bear;
    default:
      return pal.muted;
  }
}

const RfScatterPlot = React.memo(function RfScatterPlot({
  devices,
  satName,
  hoveredId,
  onHover,
  onSelect,
}: {
  devices: readonly DeviceRecord[];
  satName: string | null;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
  onSelect: (d: DeviceRecord) => void;
}): React.JSX.Element {
  const wifi = useMemo(
    () => devices.filter((d) => !d.hidden && d.online && d.rssiDbm !== null),
    [devices],
  );
  const W = 256;
  const H = 188;
  const padL = 32;
  const padR = 10;
  const padT = 12;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxSpeed = useMemo(
    () => Math.max(600, ...wifi.map((d) => d.linkSpeedMbps ?? 0)) * 1.08,
    [wifi],
  );
  const minRssi = -92;
  const maxRssi = -28;
  const xOf = (spd: number | null) => padL + (Math.min(maxSpeed, Math.max(0, spd ?? 72)) / maxSpeed) * plotW;
  const yOf = (dbm: number) => padT + ((maxRssi - Math.min(maxRssi, Math.max(minRssi, dbm))) / (maxRssi - minRssi)) * plotH;
  const dangerY = yOf(-74);

  return (
    <div className="sl-scatter-wrap">
      <svg className="sl-scatter-svg" viewBox={`0 0 ${W} ${H}`} aria-label="Wi-Fi RSSI versus PHY speed scatter plot">
        {/* Horizontal dBm grid */}
        {[-40, -55, -70, -85].map((dbm) => {
          const y = yOf(dbm);
          return (
            <g key={dbm}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="var(--line)" strokeWidth={0.8} />
              <text x={padL - 4} y={y + 3} textAnchor="end" fontSize={7.5} fill="var(--dim)" fontFamily="var(--font-mono)">
                {dbm}
              </text>
            </g>
          );
        })}

        {/* Danger zone below -74 dBm */}
        <rect x={padL} y={dangerY} width={plotW} height={Math.max(0, padT + plotH - dangerY)} fill="var(--bear)" opacity={0.07} />
        <line x1={padL} x2={W - padR} y1={dangerY} y2={dangerY} stroke="var(--bear)" strokeDasharray="3 3" strokeWidth={0.9} opacity={0.75} />
        <text x={W - padR - 2} y={dangerY - 3} textAnchor="end" fontSize={7} fill="var(--bear)" fontFamily="var(--font-mono)">
          -74 dBm WEAK
        </text>

        {/* X-axis label ticks */}
        {[0, 0.5, 1].map((t) => {
          const x = padL + t * plotW;
          const v = Math.round(t * maxSpeed);
          return (
            <text key={t} x={x} y={H - 7} textAnchor={t === 0 ? "start" : t === 1 ? "end" : "middle"} fontSize={7.5} fill="var(--dim)" fontFamily="var(--font-mono)">
              {v >= 1000 ? `${(v / 1000).toFixed(1)}G` : `${v}M`}
            </text>
          );
        })}

        {/* Device points */}
        {wifi.map((d) => {
          const cx = xOf(d.linkSpeedMbps);
          const cy = yOf(d.rssiDbm as number);
          const isSat = Boolean(satName && d.meshNode === satName);
          const isWeak = (d.rssiDbm as number) <= -74;
          const isHov = hoveredId === d.id;
          const col = isWeak ? "var(--bear)" : isSat ? "var(--accent-1)" : "var(--accent-2)";
          return (
            <g
              key={d.id}
              style={{ cursor: "pointer" }}
              onMouseEnter={() => onHover(d.id)}
              onMouseLeave={() => onHover(null)}
              onClick={() => onSelect(d)}
            >
              {(isHov || isWeak) && (
                <circle cx={cx} cy={cy} r={isHov ? 8.5 : 6.5} fill={col} opacity={isHov ? 0.32 : 0.2} />
              )}
              <circle
                cx={cx}
                cy={cy}
                r={isHov ? 4.4 : 3.2}
                fill={isHov ? "var(--text-bright)" : col}
                stroke={isWeak ? "var(--bear)" : "var(--bg)"}
                strokeWidth={1}
              />
            </g>
          );
        })}
      </svg>
      <div className="sl-scatter-legend">
        <span><i style={{ background: "var(--accent-2)" }} />MAIN</span>
        <span><i style={{ background: "var(--accent-1)" }} />{satName ? satName.toUpperCase() : "MESH"}</span>
        <span><i style={{ background: "var(--bear)" }} />≤ -74 dBm</span>
        <span style={{ marginLeft: "auto", color: "var(--dim)" }}>{wifi.length} WI-FI</span>
      </div>
    </div>
  );
});

export function AtlasView({
  snapshot,
  selectedDeviceId,
  demoMode,
  onSelectDevice,
  onSavePosition,
  onResetLayout,
  onExitToDeck,
}: {
  snapshot: AetherMeshSnapshot;
  selectedDeviceId: string | null;
  demoMode: boolean;
  onSelectDevice: (d: DeviceRecord) => void;
  onSavePosition: (deviceId: string, x: number, y: number) => Promise<void>;
  onResetLayout: () => Promise<void>;
  onExitToDeck: () => void;
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [lens, setLens] = useState<AtlasLens>("topology");
  const [spotlight, setSpotlight] = useState<string>("all");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth > 900 : true,
  );
  const [railTab, setRailTab] = useState<"scatter" | "events">("scatter");
  const [localOverrides, setLocalOverrides] = useState<Map<string, { x: number; y: number }>>(
    () => new Map(),
  );

  const visibleDevices = useMemo(
    () => snapshot.devices.filter((d) => !d.hidden),
    [snapshot.devices],
  );
  const deviceById = useMemo(
    () => new Map(visibleDevices.map((d) => [d.id, d])),
    [visibleDevices],
  );
  const gateway = useMemo(
    () =>
      visibleDevices.find((d) => d.id === snapshot.gatewayId) ??
      visibleDevices.find((d) => d.isGateway) ??
      null,
    [visibleDevices, snapshot.gatewayId],
  );
  const satMeta = useMemo(
    () => snapshot.router.meshNodes.find((m) => !m.isMain) ?? null,
    [snapshot.router.meshNodes],
  );
  const satellite = useMemo(
    () =>
      (satMeta &&
        visibleDevices.find(
          (d) =>
            d.id !== gateway?.id &&
            ((satMeta.mac && d.mac === satMeta.mac) || (satMeta.ip && d.lanIp === satMeta.ip)),
        )) ??
      visibleDevices.find((d) => d.role === "network" && d.id !== gateway?.id) ??
      null,
    [satMeta, visibleDevices, gateway],
  );

  const basePositions = useMemo(
    () => computeDefaultPositions(visibleDevices, gateway, satellite, satMeta?.name ?? null),
    [visibleDevices, gateway, satellite, satMeta],
  );

  const worldPosOf = useMemo(() => {
    const out = new Map<string, WorldPos>();
    for (const d of visibleDevices) {
      const base = basePositions.get(d.id) ?? { x: 0, y: 0, pinned: false, ring: "lan" as const };
      const local = localOverrides.get(d.id);
      if (local) {
        out.set(d.id, { ...base, x: local.x, y: local.y, pinned: true });
      } else if (d.atlasX !== null && d.atlasY !== null) {
        out.set(d.id, { ...base, x: d.atlasX, y: d.atlasY, pinned: true });
      } else {
        out.set(d.id, base);
      }
    }
    return out;
  }, [visibleDevices, basePositions, localOverrides]);

  const cameraRef = useRef({ panX: 0, panY: 0, zoom: 0.92 });
  const dragRef = useRef<{
    mode: "none" | "pan" | "node";
    nodeId: string | null;
    startClientX: number;
    startClientY: number;
    startPanX: number;
    startPanY: number;
    startWorldX: number;
    startWorldY: number;
    moved: boolean;
  }>({
    mode: "none",
    nodeId: null,
    startClientX: 0,
    startClientY: 0,
    startPanX: 0,
    startPanY: 0,
    startWorldX: 0,
    startWorldY: 0,
    moved: false,
  });

  const stateRef = useRef({
    visibleDevices,
    gateway,
    satellite,
    satMeta,
    worldPosOf,
    lens,
    spotlight,
    hoveredId,
    selectedDeviceId,
  });
  stateRef.current = {
    visibleDevices,
    gateway,
    satellite,
    satMeta,
    worldPosOf,
    lens,
    spotlight,
    hoveredId,
    selectedDeviceId,
  };

  const wakeRef = useRef<() => void>(() => {});

  const screenToWorld = (sx: number, sy: number, W: number, H: number) => {
    const cam = cameraRef.current;
    return {
      x: (sx - W * 0.5 - cam.panX) / cam.zoom,
      y: (sy - H * 0.5 - cam.panY) / cam.zoom,
    };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let pal = readCanvasPalette();
    let stopped = false;
    let rafId = 0;
    let lastDraw = 0;
    let lastTs = 0;
    let simT = 0;
    let widthCss = 800;
    let heightCss = 560;
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      widthCss = Math.max(240, Math.round(r.width || 800));
      heightCss = Math.max(240, Math.round(r.height || 560));
      const pw = Math.round(widthCss * dpr);
      const ph = Math.round(heightCss * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
    };

    const schedule = () => {
      if (stopped || rafId !== 0 || document.visibilityState === "hidden") return;
      rafId = requestAnimationFrame(render);
    };
    wakeRef.current = schedule;

    const render = (ts: number) => {
      rafId = 0;
      if (stopped || document.visibilityState === "hidden") return;
      const isDragging = dragRef.current.mode !== "none";
      const minInterval = isDragging || stateRef.current.hoveredId ? 24 : 50;
      if (lastDraw && ts - lastDraw < minInterval) {
        schedule();
        return;
      }
      const dt = lastTs ? Math.min(0.06, (ts - lastTs) / 1000) : 0.033;
      lastTs = ts;
      lastDraw = ts;
      if (!reducedMotion) simT += dt;

      const s = stateRef.current;
      const cam = cameraRef.current;
      const W = widthCss;
      const H = heightCss;

      const matchesSpot = (d: DeviceRecord): boolean => {
        if (s.spotlight === "all") return true;
        if (s.spotlight === "wired") return d.linkMedium === "wired" || d.isGateway;
        if (s.spotlight === "wifi") return d.linkMedium === "wifi" || d.isGateway;
        if (s.spotlight === "5g") return d.wifiBand === "5G" || d.wifiBand === "5G-2" || d.wifiBand === "6G" || d.isGateway;
        if (s.spotlight === "24g") return d.wifiBand === "2.4G" || d.isGateway;
        if (s.spotlight === "tailnet") return d.sources.includes("tailscale") || d.isSelf;
        if (s.spotlight === "weak") return (d.online && d.rssiDbm !== null && d.rssiDbm <= -74) || d.isGateway;
        if (s.spotlight === "new") return (!d.trusted && !d.isSelf && !d.isGateway) || d.isGateway;
        return d.meshNode === s.spotlight || d.isGateway || d.name === s.spotlight;
      };

      const selfDev = s.visibleDevices.find((d) => d.isSelf) ?? s.gateway;
      const parentOf = (d: DeviceRecord): DeviceRecord | null => {
        if (s.gateway && d.id === s.gateway.id) return null;
        if (s.satellite && d.id === s.satellite.id) return s.gateway;
        if (d.sources.includes("tailscale") && !d.sources.includes("lan") && !d.isSelf) {
          return selfDev && selfDev.id !== d.id ? selfDev : s.gateway;
        }
        if (s.satellite && s.satMeta && d.meshNode === s.satMeta.name) {
          return s.satellite;
        }
        return s.gateway;
      };

      // Highlight full hop path of hovered or selected node
      const focusId = s.hoveredId ?? s.selectedDeviceId;
      const pathIds = new Set<string>();
      if (focusId) {
        let cur: DeviceRecord | null = s.visibleDevices.find((d) => d.id === focusId) ?? null;
        let guard = 0;
        while (cur && guard++ < 6) {
          pathIds.add(cur.id);
          cur = parentOf(cur);
        }
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // Deep optical glass background
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, W, H);

      // Subtle screen-space tactical grid
      const gridStep = 44 * cam.zoom;
      if (gridStep >= 18) {
        ctx.strokeStyle = withAlpha(pal.line, isDragging ? 0.9 : 0.48);
        ctx.lineWidth = 0.8;
        const ox = ((W * 0.5 + cam.panX) % gridStep + gridStep) % gridStep;
        const oy = ((H * 0.5 + cam.panY) % gridStep + gridStep) % gridStep;
        ctx.beginPath();
        for (let x = ox; x < W; x += gridStep) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, H);
        }
        for (let y = oy; y < H; y += gridStep) {
          ctx.moveTo(0, y);
          ctx.lineTo(W, y);
        }
        ctx.stroke();
      }

      // Enter world space
      ctx.translate(W * 0.5 + cam.panX, H * 0.5 + cam.panY);
      ctx.scale(cam.zoom, cam.zoom);

      // Outer Tailnet orbital ring guide
      ctx.strokeStyle = withAlpha(pal.purple, 0.22);
      ctx.lineWidth = 1 / cam.zoom;
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.ellipse(0, 0, 430, 290, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // RF HEAT coverage auras around AiMesh nodes
      if (s.lens === "rf") {
        for (const ap of [s.gateway, s.satellite]) {
          if (!ap) continue;
          const pos = s.worldPosOf.get(ap.id);
          if (!pos) continue;
          const aura = ctx.createRadialGradient(pos.x, pos.y, 12, pos.x, pos.y, 215);
          const col = ap.id === s.gateway?.id ? pal.cyan : pal.purple;
          aura.addColorStop(0, withAlpha(col, 0.22));
          aura.addColorStop(0.55, withAlpha(col, 0.09));
          aura.addColorStop(1, withAlpha(col, 0));
          ctx.fillStyle = aura;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, 215, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Subtle radar sweep pulse around gateway
      if (s.gateway && !reducedMotion) {
        const gPos = s.worldPosOf.get(s.gateway.id);
        if (gPos) {
          const p = (simT * 0.22) % 1;
          ctx.strokeStyle = withAlpha(s.lens === "rf" ? pal.purple : pal.cyan, (1 - p) * 0.34);
          ctx.lineWidth = 1.4 / cam.zoom;
          ctx.beginPath();
          ctx.arc(gPos.x, gPos.y, 18 + p * 230, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // Edges
      s.visibleDevices.forEach((d, idx) => {
        const parent = parentOf(d);
        if (!parent) return;
        const a = s.worldPosOf.get(parent.id);
        const b = s.worldPosOf.get(d.id);
        if (!a || !b) return;

        const isSat = Boolean(s.satellite && d.id === s.satellite.id);
        const isPath = pathIds.size > 0 && pathIds.has(d.id) && pathIds.has(parent.id);
        const spotOk = matchesSpot(d);
        const alpha = pathIds.size > 0 ? (isPath ? 1 : 0.14) : spotOk ? 1 : 0.12;

        let edgeCol = pal.bull;
        if (!d.online) edgeCol = pal.bear;
        else if (s.lens === "rf") {
          edgeCol = d.rssiDbm !== null ? toneHex(pal, rssiMeta(d.rssiDbm).tone) : withAlpha(pal.muted, 0.45);
        } else if (s.lens === "latency") {
          edgeCol = d.rttMs !== null ? toneHex(pal, latencyTone(d.rttMs)) : pal.muted;
        } else if (isSat) {
          edgeCol = pal.purple;
        } else if (d.connectivity === "tailscale_relay") {
          edgeCol = pal.amber;
        } else if (d.connectivity === "tailscale_direct" || d.connectivity === "tailscale_lan" || d.isSelf || d.linkMedium === "wired") {
          edgeCol = pal.cyan;
        } else if (d.linkMedium === "wifi") {
          edgeCol = pal.purple;
        }

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = withAlpha(edgeCol, isPath || isSat ? 0.92 : d.online ? 0.48 : 0.18);
        ctx.lineWidth = (isPath ? 2.4 : isSat ? 2.6 : d.linkMedium === "wired" ? 1.4 : 1.05) / cam.zoom;
        const isRemoteTs = d.sources.includes("tailscale") && !d.sources.includes("lan") && !d.isSelf;
        if (d.connectivity === "tailscale_relay" || !d.online) ctx.setLineDash([5, 4]);
        else if (d.linkMedium === "wifi" && !isSat && !isRemoteTs) ctx.setLineDash([2.5, 3.5]);

        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5 + (isRemoteTs ? -26 : 0);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        if (isRemoteTs) ctx.quadraticCurveTo(mx, my, b.x, b.y);
        else ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Animated packet dot on path / backhaul / tailnet / self
        if (!reducedMotion && d.online && (isPath || isSat || isRemoteTs || d.isSelf)) {
          const t = (simT * (d.connectivity === "tailscale_relay" ? 0.25 : 0.4) + idx * 0.19) % 1;
          const inv = 1 - t;
          const px = isRemoteTs ? inv * inv * a.x + 2 * inv * t * mx + t * t * b.x : a.x + (b.x - a.x) * t;
          const py = isRemoteTs ? inv * inv * a.y + 2 * inv * t * my + t * t * b.y : a.y + (b.y - a.y) * t;
          ctx.fillStyle = withAlpha(edgeCol, 0.36);
          ctx.beginPath();
          ctx.arc(px, py, 4.5 / Math.sqrt(cam.zoom), 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = pal.bright;
          ctx.beginPath();
          ctx.arc(px, py, 2 / Math.sqrt(cam.zoom), 0, Math.PI * 2);
          ctx.fill();
        }

        // Backhaul pill on AiMesh satellite beam
        if (isSat && s.satMeta) {
          const bhLabel = `${s.satMeta.backhaul ?? "MESH"}${s.satMeta.backhaulRssiDbm !== null ? ` · ${s.satMeta.backhaulRssiDbm} dBm` : ""}`;
          ctx.font = "700 9px 'IBM Plex Mono', ui-monospace, monospace";
          ctx.textAlign = "center";
          const tw = ctx.measureText(bhLabel).width;
          const lx = (a.x + b.x) / 2;
          const ly = (a.y + b.y) / 2 - 20;
          ctx.fillStyle = withAlpha(pal.bg, 0.92);
          ctx.strokeStyle = withAlpha(pal.purple, 0.58);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(lx - tw / 2 - 6, ly - 8, tw + 12, 16, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = pal.purple;
          ctx.fillText(bhLabel, lx, ly + 3);
        }
        ctx.restore();
      });

      // Nodes
      for (const d of s.visibleDevices) {
        const pos = s.worldPosOf.get(d.id);
        if (!pos) continue;
        const isCore = pos.ring === "core";
        const isSat = pos.ring === "sat";
        const isFocus = d.id === s.hoveredId || d.id === s.selectedDeviceId;
        const inPath = pathIds.size === 0 || pathIds.has(d.id);
        const spotOk = matchesSpot(d);
        const nodeAlpha = pathIds.size > 0 ? (inPath ? 1 : 0.2) : spotOk ? 1 : 0.14;

        let col = pal.bull;
        if (!d.online) col = pal.bear;
        else if (s.lens === "rf") {
          col = d.rssiDbm !== null ? toneHex(pal, rssiMeta(d.rssiDbm).tone) : isCore || isSat ? pal.cyan : pal.muted;
        } else if (s.lens === "latency") {
          col = d.rttMs !== null ? toneHex(pal, latencyTone(d.rttMs)) : pal.muted;
        } else if (isCore || d.isSelf || d.connectivity === "tailscale_direct" || d.connectivity === "tailscale_lan") {
          col = pal.cyan;
        } else if (isSat) {
          col = pal.purple;
        } else if (d.connectivity === "tailscale_relay") {
          col = pal.amber;
        }

        const r = isCore ? 14 : isSat ? 12 : d.isSelf ? 11 : pos.ring === "tailnet" ? 8.5 : 6.5;
        const isWeak = d.online && d.rssiDbm !== null && d.rssiDbm <= -74;

        ctx.save();
        ctx.globalAlpha = nodeAlpha;

        // Pulsing danger ring for weak RF nodes in RF Heat lens
        if (s.lens === "rf" && isWeak && !reducedMotion) {
          const pulse = 0.5 + 0.5 * Math.sin(simT * 5);
          ctx.strokeStyle = withAlpha(pal.bear, 0.35 + pulse * 0.5);
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, r + 6 + pulse * 6, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Glow halo
        ctx.fillStyle = withAlpha(col, isFocus ? 0.38 : d.online ? 0.2 : 0.1);
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, r + (isFocus ? 9 : 5.5), 0, Math.PI * 2);
        ctx.fill();

        // Body ring
        ctx.fillStyle = pal.panel;
        ctx.strokeStyle = col;
        ctx.lineWidth = isFocus || isCore || isSat ? 2.2 : 1.6;
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Inner pip
        ctx.fillStyle = d.online ? (isCore || d.isSelf ? pal.bright : col) : withAlpha(pal.bear, 0.55);
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, Math.max(2.2, r * 0.42), 0, Math.PI * 2);
        ctx.fill();

        // Pinned lock indicator dot
        if (pos.pinned) {
          ctx.fillStyle = pal.amber;
          ctx.beginPath();
          ctx.arc(pos.x + r * 0.85, pos.y - r * 0.85, 2.6, 0, Math.PI * 2);
          ctx.fill();
        }

        if (isFocus) {
          drawBrackets(ctx, pos.x, pos.y, r + 7, pal.bright);
        }

        // Crisp label + lens metric badge
        const showLabel = isCore || isSat || d.isSelf || pos.ring === "tailnet" || isFocus || spotOk && s.spotlight !== "all" || cam.zoom >= 0.85;
        if (showLabel) {
          const name = d.name.length > 16 ? `${d.name.slice(0, 15)}…` : d.name;
          ctx.font = isCore || isSat || isFocus ? "700 10px 'IBM Plex Mono', ui-monospace, monospace" : "600 9px 'IBM Plex Mono', ui-monospace, monospace";
          ctx.textAlign = "center";
          ctx.fillStyle = isFocus || isCore || isSat ? pal.bright : withAlpha(pal.text, 0.88);
          ctx.fillText(name, pos.x, pos.y + r + 12);

          if (s.lens === "rf" && d.rssiDbm !== null) {
            ctx.font = "700 8px 'IBM Plex Mono', ui-monospace, monospace";
            ctx.fillStyle = col;
            ctx.fillText(`${d.rssiDbm} dBm`, pos.x, pos.y + r + 22);
          } else if (s.lens === "latency" && d.rttMs !== null) {
            ctx.font = "700 8px 'IBM Plex Mono', ui-monospace, monospace";
            ctx.fillStyle = col;
            ctx.fillText(`${fmtRtt(d.rttMs)}${d.jitterMs !== null ? ` ${fmtJitter(d.jitterMs)}` : ""}`, pos.x, pos.y + r + 22);
          }
        }

        ctx.restore();
      }

      ctx.restore();
      if (!reducedMotion) schedule();
    };

    const offTheme = subscribeTheme(() => {
      pal = readCanvasPalette();
      schedule();
    });
    const onVis = () => {
      if (document.visibilityState === "visible") schedule();
    };
    document.addEventListener("visibilitychange", onVis);
    const ro = new ResizeObserver(() => {
      resize();
      schedule();
    });
    ro.observe(canvas);
    resize();
    schedule();

    return () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      offTheme();
      document.removeEventListener("visibilitychange", onVis);
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    wakeRef.current();
  }, [worldPosOf, lens, spotlight, hoveredId, selectedDeviceId, visibleDevices]);

  const hitNode = (clientX: number, clientY: number): DeviceRecord | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const r = canvas.getBoundingClientRect();
    const w = screenToWorld(clientX - r.left, clientY - r.top, r.width, r.height);
    let best: DeviceRecord | null = null;
    let bestDist = 20 / cameraRef.current.zoom;
    for (const d of visibleDevices) {
      const p = worldPosOf.get(d.id);
      if (!p) continue;
      const dist = Math.hypot(w.x - p.x, w.y - p.y);
      if (dist < bestDist) {
        bestDist = dist;
        best = d;
      }
    }
    return best;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const hit = hitNode(e.clientX, e.clientY);
    if (hit) {
      const p = worldPosOf.get(hit.id)!;
      dragRef.current = {
        mode: "node",
        nodeId: hit.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: cameraRef.current.panX,
        startPanY: cameraRef.current.panY,
        startWorldX: p.x,
        startWorldY: p.y,
        moved: false,
      };
    } else {
      dragRef.current = {
        mode: "pan",
        nodeId: null,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: cameraRef.current.panX,
        startPanY: cameraRef.current.panY,
        startWorldX: 0,
        startWorldY: 0,
        moved: false,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag.mode === "pan") {
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      cameraRef.current.panX = drag.startPanX + dx;
      cameraRef.current.panY = drag.startPanY + dy;
      wakeRef.current();
      return;
    }
    if (drag.mode === "node" && drag.nodeId) {
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;
      if (Math.hypot(dx, dy) > 6) drag.moved = true;
      if (drag.moved) {
        const nx = Math.round(drag.startWorldX + dx / cameraRef.current.zoom);
        const ny = Math.round(drag.startWorldY + dy / cameraRef.current.zoom);
        setLocalOverrides((prev) => {
          const next = new Map(prev);
          next.set(drag.nodeId!, { x: nx, y: ny });
          return next;
        });
      }
      return;
    }
    const hit = hitNode(e.clientX, e.clientY);
    if ((hit?.id ?? null) !== hoveredId) setHoveredId(hit?.id ?? null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag.mode === "node" && drag.nodeId) {
      if (!drag.moved) {
        const dev = deviceById.get(drag.nodeId);
        if (dev) onSelectDevice(dev);
      } else if (!demoMode) {
        const pos = localOverrides.get(drag.nodeId);
        if (pos) void onSavePosition(drag.nodeId, pos.x, pos.y);
      }
    }
    dragRef.current.mode = "none";
    dragRef.current.nodeId = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    const cam = cameraRef.current;
    const before = screenToWorld(sx, sy, r.width, r.height);
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    cam.zoom = Math.max(0.45, Math.min(2.8, cam.zoom * factor));
    cam.panX = sx - r.width * 0.5 - before.x * cam.zoom;
    cam.panY = sy - r.height * 0.5 - before.y * cam.zoom;
    wakeRef.current();
  };

  const zoomBy = (factor: number) => {
    cameraRef.current.zoom = Math.max(0.45, Math.min(2.8, cameraRef.current.zoom * factor));
    wakeRef.current();
  };

  const fitView = () => {
    cameraRef.current = { panX: 0, panY: 0, zoom: 0.92 };
    wakeRef.current();
  };

  const handleReset = async () => {
    setLocalOverrides(new Map());
    fitView();
    if (!demoMode) await onResetLayout();
  };

  const hoveredDev = hoveredId ? deviceById.get(hoveredId) ?? null : null;
  const weakDevices = useMemo(
    () =>
      visibleDevices
        .filter((d) => d.online && d.rssiDbm !== null && d.rssiDbm <= -74)
        .sort((a, b) => (a.rssiDbm ?? 0) - (b.rssiDbm ?? 0)),
    [visibleDevices],
  );

  return (
    <div className="sl-atlas-stage" aria-label="Full-viewport Interactive Tactical Atlas">
      <canvas
        ref={canvasRef}
        className="sl-atlas-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          if (dragRef.current.mode === "none") setHoveredId(null);
        }}
        onWheel={handleWheel}
      />

      {/* Top-Left: Lens Switcher + Back to Deck */}
      <div className="sl-atlas-hud-tl">
        <button type="button" className="sl-btn" onClick={onExitToDeck} title="Return to Command Deck">
          ← DECK
        </button>
        <div className="sl-seg" role="tablist" aria-label="Atlas visual lens">
          {(
            [
              ["topology", "TOPOLOGY"],
              ["rf", "RF HEAT"],
              ["latency", "LATENCY"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={lens === id}
              className={`sl-seg-btn${lens === id ? " active" : ""}`}
              style={{ fontSize: 10.5, padding: "4px 10px" }}
              onClick={() => setLens(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Top-Right: Camera Controls + HUD Toggle */}
      <div className="sl-atlas-hud-tr">
        <div className="sl-atlas-controls">
          <button type="button" className="sl-btn" onClick={() => zoomBy(1.2)} title="Zoom in">+</button>
          <button type="button" className="sl-btn" onClick={() => zoomBy(0.83)} title="Zoom out">−</button>
          <button type="button" className="sl-btn" onClick={fitView} title="Center & fit map">FIT</button>
          <button type="button" className="sl-btn" onClick={handleReset} title="Clear pinned positions and re-orbit">
            AUTO-ORBIT
          </button>
        </div>
        <button
          type="button"
          className={`sl-btn${railOpen ? " linked" : ""}`}
          onClick={() => setRailOpen((v) => !v)}
        >
          HUD {railOpen ? "▾" : "▸"}
        </button>
      </div>

      {/* Bottom-Left: Spotlight Isolation Bar */}
      <div className="sl-atlas-hud-bl" role="group" aria-label="Atlas spotlight filter">
        {[
          "all",
          ...snapshot.router.meshNodes.map((m) => m.name),
          "wired",
          "5g",
          "24g",
          "tailnet",
          "weak",
          "new",
        ].map((s) => (
          <button
            key={s}
            type="button"
            className={`sl-spot-pill${spotlight === s ? " active" : ""}`}
            onClick={() => setSpotlight(s)}
          >
            {s === "all"
              ? "ALL"
              : s === "24g"
                ? "2.4G"
                : s === "weak"
                  ? "WEAK RF"
                  : s === "new"
                    ? "NEW"
                    : s.toUpperCase()}
          </button>
        ))}
      </div>

      {/* Hover Tooltip Bar */}
      {hoveredDev && (
        <div className="sl-atlas-tip">
          <strong>{hoveredDev.name}</strong>
          <span>{hoveredDev.tailscaleIp || hoveredDev.lanIp || "—"}</span>
          <span>{hoveredDev.linkMedium.toUpperCase()}{hoveredDev.wifiBand ? ` ${hoveredDev.wifiBand}` : ""}</span>
          {hoveredDev.rssiDbm !== null && <span>{hoveredDev.rssiDbm} dBm</span>}
          {hoveredDev.rttMs !== null && <span>{fmtRtt(hoveredDev.rttMs)}</span>}
          {hoveredDev.meshNode && <span>{hoveredDev.meshNode}</span>}
          <span style={{ color: "var(--dim)" }}>drag to pin · click to inspect</span>
        </div>
      )}

      {/* Collapsible Floating Right Telemetry Rail */}
      {railOpen && (
        <aside className="sl-atlas-rail" aria-label="Atlas telemetry rail">
          <div className="sl-atlas-vitals">
            <div className="sl-kv-cell">
              <span className="sl-kv-k">GW → ISP</span>
              <span className="sl-kv-v" style={{ fontSize: 10 }}>
                {fmtRtt(snapshot.weather.gatewayRttMs)} → {fmtRtt(snapshot.weather.ispRttMs)}
              </span>
            </div>
            <div className="sl-kv-cell">
              <span className="sl-kv-k">NODES UP</span>
              <span className="sl-kv-v" style={{ fontSize: 10, color: "var(--accent-2)" }}>
                {visibleDevices.filter((d) => d.online).length} / {visibleDevices.length}
              </span>
            </div>
            {snapshot.router.connected && (
              <div className="sl-kv-cell" style={{ gridColumn: "1 / -1" }}>
                <span className="sl-kv-k">{snapshot.router.model ?? "ROUTER"} WAN · CPU {snapshot.router.cpuPct?.toFixed(0) ?? "—"}%</span>
                <span className="sl-kv-v" style={{ fontSize: 10 }}>
                  <span style={{ color: "var(--bull)" }}>↓ {fmtRate(snapshot.router.wanRxBps)}</span>
                  <span style={{ color: "var(--bear)" }}>↑ {fmtRate(snapshot.router.wanTxBps)}</span>
                </span>
              </div>
            )}
          </div>

          <div className="sl-seg" role="tablist" style={{ width: "100%" }}>
            <button
              type="button"
              role="tab"
              aria-selected={railTab === "scatter"}
              className={`sl-seg-btn${railTab === "scatter" ? " active" : ""}`}
              style={{ flex: 1, fontSize: 10, padding: "4px 6px" }}
              onClick={() => setRailTab("scatter")}
            >
              RF SCATTER
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={railTab === "events"}
              className={`sl-seg-btn${railTab === "events" ? " active" : ""}`}
              style={{ flex: 1, fontSize: 10, padding: "4px 6px" }}
              onClick={() => setRailTab("events")}
            >
              EVENTS ({snapshot.alerts.length})
            </button>
          </div>

          {railTab === "scatter" ? (
            <div className="sl-atlas-rail-body">
              <RfScatterPlot
                devices={visibleDevices}
                satName={satMeta?.name ?? null}
                hoveredId={hoveredId}
                onHover={setHoveredId}
                onSelect={onSelectDevice}
              />
              <div className="sl-mini-list">
                <div className="sl-mini-list-hd">
                  <span>WEAK RF (≤ -74 dBm)</span>
                  <span>{weakDevices.length}</span>
                </div>
                {weakDevices.length === 0 ? (
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "var(--text-muted)", padding: "4px 0" }}>
                    All Wi-Fi clients healthy.
                  </div>
                ) : (
                  weakDevices.slice(0, 6).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className="sl-mini-row tone-bear"
                      onMouseEnter={() => setHoveredId(d.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => onSelectDevice(d)}
                    >
                      <span className="sl-mini-row-name">{d.name}</span>
                      <span className="sl-mini-row-val">
                        {d.rssiDbm} dBm{d.linkSpeedMbps ? ` · ${fmtSpeed(d.linkSpeedMbps)}` : ""}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="sl-atlas-rail-body">
              <div className="sl-alert-list" style={{ maxHeight: "none", flex: 1 }}>
                {snapshot.alerts.slice(0, 24).map((a) => {
                  const target = a.deviceId ? deviceById.get(a.deviceId) : undefined;
                  return target ? (
                    <button
                      key={a.id}
                      type="button"
                      className={`sl-alert-row clickable tone-${a.tone}`}
                      onMouseEnter={() => setHoveredId(target.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => onSelectDevice(target)}
                    >
                      <span className="sl-alert-row-txt">{a.detail}</span>
                      <span className="sl-alert-row-ts">{fmtAge(a.ts)}</span>
                    </button>
                  ) : (
                    <div key={a.id} className={`sl-alert-row tone-${a.tone}`}>
                      <span className="sl-alert-row-txt">{a.detail}</span>
                      <span className="sl-alert-row-ts">{fmtAge(a.ts)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
