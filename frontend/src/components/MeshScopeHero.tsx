import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AlertEvent, DeviceRecord, HostTelemetry, RouterStatus } from "../../../shared/types.ts";
import {
  connectivityMeta,
  fmtAge,
  fmtBytes,
  fmtRate,
  fmtRtt,
  fmtSpeed,
  fmtUptime,
  latencyTone,
  rssiMeta,
} from "../lib/format.ts";
import { readCanvasPalette, subscribeTheme, withAlpha } from "../theme.ts";
import type { ViewMode } from "./TopBar.tsx";

interface TopoNodePos {
  device: DeviceRecord;
  x: number;
  y: number;
  r: number;
  ring: "core" | "lan" | "tailnet";
}

function drawBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  col: string,
): void {
  const s = 4.5;
  ctx.strokeStyle = col;
  ctx.lineWidth = 1.1;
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

const WanSparkline = React.memo(function WanSparkline({
  rx,
  tx,
}: {
  rx: readonly number[];
  tx: readonly number[];
}): React.JSX.Element {
  const W = 220;
  const H = 30;
  const sRx = rx.length >= 2 ? rx : [0, 0];
  const sTx = tx.length >= 2 ? tx : [0, 0];
  const maxVal = Math.max(1024, ...sRx, ...sTx);
  const toPts = (arr: readonly number[]) =>
    arr
      .map((v, i) => {
        const x = (i / Math.max(1, arr.length - 1)) * W;
        const y = H - 3 - (v / maxVal) * (H - 6);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  const rxPts = toPts(sRx);
  const txPts = toPts(sTx);
  return (
    <svg className="sl-wan-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-label="Router WAN throughput history">
      <line x1={0} y1={H - 2} x2={W} y2={H - 2} stroke="var(--line)" strokeWidth={0.8} />
      <line x1={0} y1={H * 0.5} x2={W} y2={H * 0.5} stroke="var(--line)" strokeDasharray="2 3" strokeWidth={0.7} />
      <polygon points={`0,${H - 2} ${rxPts} ${W},${H - 2}`} fill="var(--bull)" opacity={0.12} />
      <polyline points={rxPts} fill="none" stroke="var(--bull)" strokeWidth={1.5} strokeLinejoin="round" />
      <polyline points={txPts} fill="none" stroke="var(--bear)" strokeWidth={1.35} strokeLinejoin="round" opacity={0.9} />
    </svg>
  );
});

export const MeshScopeHero = React.memo(function MeshScopeHero({
  host,
  gateway,
  gatewayIp,
  router,
  devices,
  alerts,
  viewMode,
  selectedDeviceId,
  onSelectDevice,
  onOpenAtlas,
}: {
  host: HostTelemetry;
  gateway: DeviceRecord | null;
  gatewayIp: string | null;
  router: RouterStatus;
  devices: readonly DeviceRecord[];
  alerts: readonly AlertEvent[];
  viewMode: ViewMode;
  selectedDeviceId: string | null;
  onSelectDevice: (device: DeviceRecord) => void;
  onOpenAtlas?: () => void;
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const nodesRef = useRef<TopoNodePos[]>([]);
  const [hoveredDevice, setHoveredDevice] = useState<DeviceRecord | null>(null);
  const [spotlight, setSpotlight] = useState<string>("all");
  const hoveredRef = useRef<DeviceRecord | null>(null);
  hoveredRef.current = hoveredDevice;

  const visibleDevices = useMemo(() => devices.filter((d) => !d.hidden), [devices]);
  const propsRef = useRef({ visibleDevices, selectedDeviceId, viewMode, spotlight, router });
  propsRef.current = { visibleDevices, selectedDeviceId, viewMode, spotlight, router };

  const wakeRef = useRef<() => void>(() => {});

  const totalTsRx = useMemo(
    () =>
      visibleDevices
        .filter((d) => d.sources.includes("tailscale") && !d.isSelf)
        .reduce((a, d) => a + d.rxBytes, 0),
    [visibleDevices],
  );
  const totalTsTx = useMemo(
    () =>
      visibleDevices
        .filter((d) => d.sources.includes("tailscale") && !d.isSelf)
        .reduce((a, d) => a + d.txBytes, 0),
    [visibleDevices],
  );
  const tsOnline = useMemo(
    () =>
      visibleDevices.filter((d) => d.sources.includes("tailscale") && d.online && !d.isSelf)
        .length,
    [visibleDevices],
  );
  const tsTotal = useMemo(
    () => visibleDevices.filter((d) => d.sources.includes("tailscale") && !d.isSelf).length,
    [visibleDevices],
  );

  const deviceById = useMemo(() => new Map(devices.map((d) => [d.id, d])), [devices]);

  const meshBalance = useMemo(() => {
    if (router.meshNodes.length === 0) return [];
    const totalAssigned = Math.max(
      1,
      router.meshNodes.reduce(
        (acc, m) => acc + visibleDevices.filter((d) => d.meshNode === m.name).length,
        0,
      ),
    );
    return router.meshNodes.map((m) => {
      const count = visibleDevices.filter((d) => d.meshNode === m.name).length;
      return { node: m, count, pct: Math.round((count / totalAssigned) * 100) };
    });
  }, [router.meshNodes, visibleDevices]);

  const rfWatch = useMemo(() => {
    const withRssi = visibleDevices
      .filter((d) => d.online && d.rssiDbm !== null)
      .sort((a, b) => (a.rssiDbm ?? 0) - (b.rssiDbm ?? 0))
      .slice(0, 3);
    if (withRssi.length > 0) return { mode: "rssi" as const, items: withRssi };
    const withRtt = visibleDevices
      .filter((d) => d.online && !d.isSelf && d.rttMs !== null)
      .sort((a, b) => (b.rttMs ?? 0) - (a.rttMs ?? 0))
      .slice(0, 3);
    return { mode: "rtt" as const, items: withRtt };
  }, [visibleDevices]);

  const tailnetPeers = useMemo(
    () =>
      visibleDevices
        .filter((d) => d.sources.includes("tailscale") && !d.isSelf)
        .sort((a, b) => {
          if (a.online !== b.online) return a.online ? -1 : 1;
          return (a.rttMs ?? 9999) - (b.rttMs ?? 9999);
        })
        .slice(0, 4),
    [visibleDevices],
  );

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
    let widthCss = 0;
    let heightCss = 260;
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      widthCss = Math.max(200, Math.round(r.width || 560));
      heightCss = Math.max(220, Math.round(r.height || 260));
      const pw = Math.round(widthCss * dpr);
      const ph = Math.round(heightCss * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
    };

    const schedule = () => {
      if (stopped || rafId !== 0) return;
      if (document.visibilityState === "hidden") return;
      rafId = requestAnimationFrame(render);
    };

    const wake = () => schedule();
    wakeRef.current = wake;

    const render = (ts: number) => {
      rafId = 0;
      if (stopped || document.visibilityState === "hidden") return;
      const minInterval = hoveredRef.current ? 33 : 66;
      if (lastDraw && ts - lastDraw < minInterval) {
        schedule();
        return;
      }
      const dt = lastTs ? Math.min(0.06, (ts - lastTs) / 1000) : 0.033;
      lastTs = ts;
      lastDraw = ts;
      if (!reducedMotion) simT += dt;

      if (widthCss <= 1) resize();
      const W = widthCss;
      const H = heightCss;
      const cx = W * 0.5;
      const cy = H * 0.52;
      const { visibleDevices: devs, selectedDeviceId: selId, viewMode: vm, spotlight: spot, router: rt } = propsRef.current;
      const hov = hoveredRef.current;

      const matchesSpot = (d: DeviceRecord): boolean => {
        if (spot === "all" || vm !== "atlas") return true;
        if (spot === "wired") return d.linkMedium === "wired" || d.isGateway;
        if (spot === "wifi") return d.linkMedium === "wifi" || d.isGateway;
        if (spot === "tailnet") return d.sources.includes("tailscale") || d.isSelf;
        if (spot === "weak") return (d.rssiDbm !== null && d.rssiDbm <= -74) || d.isGateway;
        return d.meshNode === spot || d.isGateway || d.name === spot;
      };

      const coreNode = devs.find((d) => d.isGateway) ?? devs.find((d) => d.isSelf) ?? null;
      const satMeta = rt.meshNodes.find((m) => !m.isMain) ?? null;
      const meshSatellite =
        (satMeta &&
          devs.find(
            (d) =>
              d.id !== coreNode?.id &&
              ((satMeta.mac && d.mac === satMeta.mac) ||
                (satMeta.ip && d.lanIp === satMeta.ip)),
          )) ??
        devs.find((d) => d.role === "network" && d.id !== coreNode?.id) ??
        null;
      const selfNode =
        devs.find((d) => d.isSelf && d.id !== coreNode?.id && d.id !== meshSatellite?.id) ?? null;
      const lanNodes = devs.filter(
        (d) =>
          d.id !== coreNode?.id &&
          d.id !== selfNode?.id &&
          d.id !== meshSatellite?.id &&
          !d.sources.includes("tailscale"),
      );
      const tsNodes = devs.filter(
        (d) =>
          d.id !== coreNode?.id &&
          d.id !== selfNode?.id &&
          d.id !== meshSatellite?.id &&
          d.sources.includes("tailscale"),
      );

      const minDim = Math.min(W, H);
      const lanR = vm === "atlas" ? minDim * 0.25 : minDim * 0.24;
      const tsR = vm === "atlas" ? minDim * 0.41 : minDim * 0.4;

      const placed: TopoNodePos[] = [];
      if (coreNode) {
        placed.push({
          device: coreNode,
          x: meshSatellite ? cx - lanR * 0.34 : cx,
          y: cy,
          r: vm === "atlas" ? 13 : 10,
          ring: "core",
        });
      }
      if (meshSatellite) {
        placed.push({
          device: meshSatellite,
          x: cx + lanR * 0.56,
          y: cy + lanR * 0.08,
          r: vm === "atlas" ? 11 : 8.5,
          ring: "lan",
        });
      }
      if (selfNode) {
        placed.push({
          device: selfNode,
          x: cx - lanR * 0.82,
          y: cy - lanR * 0.22,
          r: vm === "atlas" ? 10 : 8,
          ring: "lan",
        });
      }

      const maxLan = vm === "atlas" ? 40 : 20;
      const shownLan = lanNodes.slice(0, maxLan);
      const satPos = placed.find((p) => p.device.id === meshSatellite?.id) ?? null;
      const corePos = placed[0] ?? null;

      let mainIdx = 0;
      let satIdx = 0;
      const satTotal = satMeta
        ? shownLan.filter((d) => d.meshNode === satMeta.name).length
        : 0;
      const mainTotal = Math.max(1, shownLan.length - satTotal);

      shownLan.forEach((d) => {
        const onSat = Boolean(satMeta && satPos && d.meshNode === satMeta.name);
        if (onSat && satPos) {
          const angle = (satIdx / Math.max(1, satTotal)) * Math.PI * 1.4 - Math.PI * 0.7;
          const dist = (vm === "atlas" ? minDim * 0.16 : minDim * 0.14) + (satIdx % 2) * 14;
          satIdx++;
          placed.push({
            device: d,
            x: Math.max(18, Math.min(W - 18, satPos.x + Math.cos(angle) * dist)),
            y: Math.max(24, Math.min(H - 28, satPos.y + Math.sin(angle) * dist)),
            r: d.online ? 5 : 4,
            ring: "lan",
          });
        } else {
          const baseX = corePos ? corePos.x : cx;
          const baseY = corePos ? corePos.y : cy;
          const angle = (mainIdx / mainTotal) * Math.PI * 1.55 + Math.PI * 0.35;
          const jitter = (mainIdx % 2 === 0 ? 1 : -1) * (lanR * 0.1);
          mainIdx++;
          placed.push({
            device: d,
            x: Math.max(18, Math.min(W - 18, baseX + Math.cos(angle) * (lanR + jitter))),
            y: Math.max(24, Math.min(H - 28, baseY + Math.sin(angle) * (lanR * 0.85 + jitter * 0.5))),
            r: d.online ? 5 : 4,
            ring: "lan",
          });
        }
      });

      const shownTs = tsNodes.slice(0, 18);
      shownTs.forEach((d, i) => {
        const span = Math.PI * 2;
        const angle = (i / Math.max(1, shownTs.length)) * span - Math.PI * 0.2;
        placed.push({
          device: d,
          x: cx + Math.cos(angle) * tsR * (W > H * 1.45 ? 1.25 : 1),
          y: cy + Math.sin(angle) * tsR * 0.86,
          r: d.online ? 7 : 5.5,
          ring: "tailnet",
        });
      });

      nodesRef.current = placed;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Background + ambient radial glow
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, W, H);
      const glow = ctx.createRadialGradient(cx, cy, 8, cx, cy, minDim * 0.55);
      glow.addColorStop(0, withAlpha(pal.cyan, 0.14));
      glow.addColorStop(0.55, withAlpha(pal.purple, 0.05));
      glow.addColorStop(1, withAlpha(pal.bg, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);

      // Concentric orbital rings
      ctx.strokeStyle = withAlpha(pal.muted, 0.16);
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.ellipse(cx, cy, lanR, lanR * 0.85, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(pal.purple, 0.24);
      ctx.beginPath();
      ctx.ellipse(cx, cy, tsR * (W > H * 1.45 ? 1.25 : 1), tsR * 0.86, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Subtle crosshair ticks
      ctx.strokeStyle = withAlpha(pal.muted, 0.1);
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(W, cy);
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, H);
      ctx.stroke();

      // Anchor point for Tailnet links (prefer self host node, else core)
      const selfPlaced = placed.find((p) => p.device.isSelf) ?? placed[0];
      const corePlaced = placed[0];
      const satPlaced = meshSatellite
        ? placed.find((p) => p.device.id === meshSatellite.id) ?? null
        : null;

      // Draw edges (2-hop AiMesh backhaul + Wired solid vs Wi-Fi dotted vs Direct/DERP arcs)
      for (let i = 0; i < placed.length; i++) {
        const n = placed[i];
        if (n.ring === "core") continue;
        const d = n.device;
        const isSat = satPlaced && d.id === satPlaced.device.id;
        const attachToSat =
          satPlaced &&
          !isSat &&
          n.ring === "lan" &&
          Boolean(d.meshNode && satMeta && d.meshNode === satMeta.name);
        const anchor =
          n.ring === "tailnet" && selfPlaced
            ? selfPlaced
            : attachToSat
              ? satPlaced
              : corePlaced;
        if (!anchor || anchor === n) continue;

        const spotHit = matchesSpot(d);
        const isFocus = hov?.id === d.id || selId === d.id;
        const edgeCol = !d.online
          ? pal.bear
          : isSat
            ? pal.purple
            : d.connectivity === "tailscale_relay"
              ? pal.amber
              : d.connectivity === "tailscale_direct" || d.connectivity === "tailscale_lan"
                ? pal.cyan
                : d.isSelf || d.linkMedium === "wired"
                  ? pal.cyan
                  : d.linkMedium === "wifi"
                    ? pal.purple
                    : pal.bull;

        ctx.save();
        ctx.globalAlpha = spotHit ? 1 : 0.12;
        ctx.strokeStyle = withAlpha(
          edgeCol,
          isFocus ? 0.94 : isSat ? 0.78 : d.online ? (n.ring === "tailnet" ? 0.5 : 0.34) : 0.12,
        );
        ctx.lineWidth = isFocus ? 2 : isSat ? 2.2 : n.ring === "tailnet" ? 1.3 : d.linkMedium === "wired" ? 1.3 : 1;
        if (d.connectivity === "tailscale_relay" || !d.online) {
          ctx.setLineDash([4, 3]);
        } else if (n.ring === "lan" && d.linkMedium === "wifi" && !isSat) {
          ctx.setLineDash([2, 3]);
        }

        const mx = (anchor.x + n.x) * 0.5;
        const my = (anchor.y + n.y) * 0.5 + (n.ring === "tailnet" ? -18 : 0);
        ctx.beginPath();
        ctx.moveTo(anchor.x, anchor.y);
        if (n.ring === "tailnet") {
          ctx.quadraticCurveTo(mx, my, n.x, n.y);
        } else {
          ctx.lineTo(n.x, n.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Label AiMesh backhaul link with clean dark pill backdrop so it never collides with node dots
        if (isSat && satMeta && (satMeta.backhaul || satMeta.backhaulRssiDbm !== null)) {
          const bhLabel = `${satMeta.backhaul ?? "MESH"}${satMeta.backhaulRssiDbm !== null ? ` · ${satMeta.backhaulRssiDbm} dBm` : ""}`;
          ctx.font = "700 8.5px 'IBM Plex Mono', ui-monospace, monospace";
          ctx.textAlign = "center";
          const tw = ctx.measureText(bhLabel).width;
          const pw = tw + 10;
          const ph = 14;
          const lx = (anchor.x + n.x) / 2;
          const ly = (anchor.y + n.y) / 2 - 18;
          ctx.fillStyle = withAlpha(pal.bg, 0.9);
          ctx.strokeStyle = withAlpha(pal.purple, 0.52);
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.roundRect(lx - pw / 2, ly - ph / 2, pw, ph, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = pal.purple;
          ctx.fillText(bhLabel, lx, ly + 3);
        }

        // Animated packet pulse along active Tailscale / backhaul / host links
        if (!reducedMotion && d.online && (n.ring === "tailnet" || d.isSelf || isSat || isFocus)) {
          const speed = d.connectivity === "tailscale_relay" ? 0.26 : isSat ? 0.34 : 0.42;
          const t = (simT * speed + i * 0.23) % 1;
          const inv = 1 - t;
          const px =
            n.ring === "tailnet"
              ? inv * inv * anchor.x + 2 * inv * t * mx + t * t * n.x
              : anchor.x + (n.x - anchor.x) * t;
          const py =
            n.ring === "tailnet"
              ? inv * inv * anchor.y + 2 * inv * t * my + t * t * n.y
              : anchor.y + (n.y - anchor.y) * t;
          ctx.fillStyle = withAlpha(edgeCol, 0.35);
          ctx.beginPath();
          ctx.arc(px, py, 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = pal.bright;
          ctx.beginPath();
          ctx.arc(px, py, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Draw nodes (2-layer zero-blur glow)
      ctx.font =
        vm === "atlas"
          ? "600 10px 'IBM Plex Mono', ui-monospace, monospace"
          : "600 9px 'IBM Plex Mono', ui-monospace, monospace";
      ctx.textAlign = "center";

      for (const n of placed) {
        const d = n.device;
        const isSel = selId === d.id;
        const isHov = hov?.id === d.id;
        const spotHit = matchesSpot(d);
        const col = !d.online
          ? pal.bear
          : d.connectivity === "tailscale_relay"
            ? pal.amber
            : d.isGateway || d.isSelf || d.connectivity === "tailscale_direct" || d.connectivity === "tailscale_lan"
              ? pal.cyan
              : pal.bull;

        ctx.save();
        ctx.globalAlpha = spotHit ? 1 : 0.16;

        // Halo
        ctx.fillStyle = withAlpha(col, isHov || isSel ? 0.36 : d.online ? 0.2 : 0.1);
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r + (isHov || isSel ? 8 : 5), 0, Math.PI * 2);
        ctx.fill();

        // Core dot
        ctx.fillStyle = d.online ? pal.panel : pal.bg;
        ctx.strokeStyle = col;
        ctx.lineWidth = isHov || isSel ? 2.2 : 1.6;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Inner bright pip
        ctx.fillStyle = d.online ? (d.isSelf || d.isGateway ? pal.bright : col) : withAlpha(pal.bear, 0.5);
        ctx.beginPath();
        ctx.arc(n.x, n.y, Math.max(2, n.r * 0.42), 0, Math.PI * 2);
        ctx.fill();

        if (isHov || isSel) {
          drawBrackets(ctx, n.x, n.y, n.r + 6, pal.bright);
        }

        // Labels: always for core, self, tailnet peers, hovered/selected, or in atlas mode
        if (n.ring === "core" || d.isSelf || n.ring === "tailnet" || isHov || isSel || d.id === meshSatellite?.id || (vm === "atlas" && spotHit)) {
          const label = d.name.length > 16 ? `${d.name.slice(0, 15)}…` : d.name;
          ctx.fillStyle = isHov || isSel || n.ring === "core" ? pal.bright : withAlpha(pal.text, 0.85);
          ctx.fillText(label, n.x, n.y + n.r + 12);
        }
        ctx.restore();
      }

      ctx.restore();
      if (!reducedMotion) schedule();
    };

    const offTheme = subscribeTheme(() => {
      pal = readCanvasPalette();
      wake();
    });
    const onVis = () => {
      if (document.visibilityState === "visible") wake();
    };
    document.addEventListener("visibilitychange", onVis);

    const ro = new ResizeObserver(() => {
      resize();
      wake();
    });
    ro.observe(canvas);
    resize();
    wake();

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
  }, [visibleDevices, selectedDeviceId, viewMode, spotlight, router]);

  const hitTest = (clientX: number, clientY: number): DeviceRecord | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const r = canvas.getBoundingClientRect();
    const mx = clientX - r.left;
    const my = clientY - r.top;
    let best: TopoNodePos | null = null;
    let bestDist = 20;
    for (const n of nodesRef.current) {
      const dist = Math.hypot(mx - n.x, my - n.y);
      if (dist < bestDist) {
        bestDist = dist;
        best = n;
      }
    }
    return best?.device ?? null;
  };

  const latestAlert = alerts[0] ?? null;

  return (
    <section
      className={`sl-hero${viewMode === "atlas" ? " atlas-mode" : ""}`}
      aria-label="AetherMesh Scope"
    >
      {/* Left Wing: Local Host & Gateway Telemetry */}
      <div className="sl-wing sl-wing-left">
        <div className="sl-wing-head">
          <span>HOST CORE</span>
          <b>{host.hostname}</b>
        </div>

        <div className="sl-gauge-grid">
          <div className="sl-gauge tone-cyan">
            <div className="sl-gauge-top">
              <span>CPU</span>
              <b>{host.cpuPct.toFixed(1)}%</b>
            </div>
            <div className="sl-bar-track">
              <div className="sl-bar-fill" style={{ width: `${Math.min(100, host.cpuPct)}%` }} />
            </div>
          </div>

          <div className="sl-gauge tone-bull">
            <div className="sl-gauge-top">
              <span>RAM</span>
              <b>{Math.round(host.memPct)}%</b>
            </div>
            <div className="sl-bar-track">
              <div className="sl-bar-fill" style={{ width: `${Math.min(100, host.memPct)}%` }} />
            </div>
          </div>

          <div className="sl-gauge tone-pur">
            <div className="sl-gauge-top">
              <span>DISK</span>
              <b>{Math.round(host.diskPct)}%</b>
            </div>
            <div className="sl-bar-track">
              <div className="sl-bar-fill" style={{ width: `${Math.min(100, host.diskPct)}%` }} />
            </div>
          </div>

          <div className="sl-gauge tone-amb">
            <div className="sl-gauge-top">
              <span>TEMP</span>
              <b>{host.tempC !== null ? `${host.tempC.toFixed(0)}°C` : "—"}</b>
            </div>
            <div className="sl-bar-track">
              <div
                className="sl-bar-fill"
                style={{ width: `${host.tempC !== null ? Math.min(100, (host.tempC / 95) * 100) : 0}%` }}
              />
            </div>
          </div>
        </div>

        <div>
          <div className="sl-mini-kv">
            <span>MEM</span>
            <b>
              {host.memUsedGb} / {host.memTotalGb} GB
            </b>
          </div>
          <div className="sl-mini-kv">
            <span>
              NIC {host.iface ?? ""}
            </span>
            <b style={{ color: host.nicMedium === "wired" ? "var(--accent-2)" : "var(--accent-1)" }}>
              {host.nicMedium.toUpperCase()}
              {host.nicSpeedMbps ? ` ${fmtSpeed(host.nicSpeedMbps)}` : ""}
            </b>
          </div>
          <div className="sl-mini-kv">
            <span>NET</span>
            <b>
              ↓ {fmtRate(host.netRxBps)} · ↑ {fmtRate(host.netTxBps)}
            </b>
          </div>
          <div className="sl-mini-kv">
            <span>UPTIME / LOAD</span>
            <b>
              {fmtUptime(host.uptimeSec)} · {host.loadAvg[0].toFixed(2)}
            </b>
          </div>
        </div>

        {router.connected && (
          <div className="sl-gt6-vitals">
            <div className="sl-gt6-row">
              <span>{router.model ?? "ROUTER"} CPU / RAM</span>
              <b>
                {router.cpuPct !== null ? `${router.cpuPct.toFixed(1)}%` : "—"} ·{" "}
                {router.memPct !== null ? `${Math.round(router.memPct)}%` : "—"}
              </b>
            </div>
            <div className="sl-gt6-row">
              <span>WAN ↓ / ↑</span>
              <b>
                <span style={{ color: "var(--bull)" }}>↓ {fmtRate(router.wanRxBps)}</span>{" "}
                <span style={{ color: "var(--bear)" }}>↑ {fmtRate(router.wanTxBps)}</span>
              </b>
            </div>
            <WanSparkline rx={router.wanRxHistory} tx={router.wanTxHistory} />

            {meshBalance.length > 0 && (
              <div className="sl-mesh-bal">
                {meshBalance.map(({ node, count, pct }) => (
                  <div key={node.mac || node.name} className={`sl-mesh-bal-row tone-${node.isMain ? "cyan" : "pur"}`}>
                    <div className="sl-mesh-bal-top">
                      <span>{node.name}</span>
                      <b>
                        {count}
                        {!node.isMain && node.backhaulRssiDbm !== null ? ` · ${node.backhaulRssiDbm}dBm` : ""}
                      </b>
                    </div>
                    <div className="sl-bar-track" style={{ height: 3 }}>
                      <div className="sl-bar-fill" style={{ width: `${Math.max(4, pct)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {rfWatch.items.length > 0 && (
          <div className="sl-mini-list" aria-label={rfWatch.mode === "rssi" ? "Weakest RF signal devices" : "Highest latency nodes"}>
            <div className="sl-mini-list-hd">
              <span>{rfWatch.mode === "rssi" ? "RF SIGNAL WATCH" : "LATENCY WATCH"}</span>
              <span>{rfWatch.mode === "rssi" ? "WEAKEST" : "HIGHEST"}</span>
            </div>
            {rfWatch.items.map((d) => {
              const rMeta = rssiMeta(d.rssiDbm);
              const lTone = latencyTone(d.rttMs);
              return (
                <button
                  key={d.id}
                  type="button"
                  className="sl-mini-row"
                  onClick={() => onSelectDevice(d)}
                >
                  <span className="sl-mini-row-name">{d.name}</span>
                  <span className={`sl-mini-row-val tone-${rfWatch.mode === "rssi" ? rMeta.tone : lTone}`}>
                    {rfWatch.mode === "rssi" ? `${d.rssiDbm} dBm` : fmtRtt(d.rttMs)}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="sl-gw-card"
          onClick={() => gateway && onSelectDevice(gateway)}
          disabled={!gateway}
        >
          <div style={{ textAlign: "left", minWidth: 0 }}>
            <div className="sl-gw-title">{gateway?.name ?? "Router Gateway"}</div>
            <div className="sl-gw-sub">{gatewayIp ?? gateway?.lanIp ?? "Gateway"}</div>
          </div>
          <span className="ahud-col-pill tone-cyan">
            {gateway?.rttMs != null ? fmtRtt(gateway.rttMs) : "GW"}
          </span>
        </button>
      </div>

      {/* Center Core: Interactive Topology Constellation */}
      <div className="sl-topo-core">
        <canvas
          ref={canvasRef}
          onPointerMove={(e) => {
            const hit = hitTest(e.clientX, e.clientY);
            if (hit?.id !== hoveredDevice?.id) setHoveredDevice(hit);
          }}
          onPointerLeave={() => setHoveredDevice(null)}
          onClick={(e) => {
            const hit = hitTest(e.clientX, e.clientY);
            if (hit) onSelectDevice(hit);
          }}
          aria-label="Interactive LAN and Tailscale topology map"
        />
        <div className="sl-topo-overlay">
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, pointerEvents: "auto" }}>
            <span className="sl-topo-tag">
              <b>{viewMode === "atlas" ? "ATLAS" : "CONSTELLATION"}</b> · {visibleDevices.filter((d) => d.online).length}/{visibleDevices.length} UP
            </span>
            {onOpenAtlas && (
              <button
                type="button"
                className="sl-spot-pill"
                onClick={onOpenAtlas}
                title="Open full-viewport Interactive Tactical Atlas"
              >
                ATLAS ⤢
              </button>
            )}
          </div>
          <span className="sl-topo-legend">
            <span><i style={{ background: "var(--accent-2)" }} />WIRED/DIR</span>
            <span><i style={{ background: "var(--accent-1)" }} />WI-FI/MESH</span>
            <span><i style={{ background: "var(--accent-3)" }} />DERP</span>
            <span><i style={{ background: "var(--bear)" }} />OFF</span>
          </span>
        </div>

        {viewMode === "atlas" && !hoveredDevice && (
          <div className="sl-spot-bar" role="group" aria-label="Atlas spotlight filter">
            {["all", ...router.meshNodes.map((m) => m.name), "wired", "wifi", "tailnet", "weak"].map(
              (s) => (
                <button
                  key={s}
                  type="button"
                  className={`sl-spot-pill${spotlight === s ? " active" : ""}`}
                  onClick={() => setSpotlight(s)}
                >
                  {s === "all" ? "ALL" : s === "weak" ? "WEAK RF" : s.toUpperCase()}
                </button>
              ),
            )}
          </div>
        )}

        {hoveredDevice && (
          <div className="sl-topo-tip">
            <span>
              <strong>{hoveredDevice.name}</strong>
              {hoveredDevice.vendor ? ` · ${hoveredDevice.vendor}` : ""}
            </span>
            <span>
              {hoveredDevice.tailscaleIp || hoveredDevice.lanIp || "no IP"} · {fmtRtt(hoveredDevice.rttMs)} · click to inspect
            </span>
          </div>
        )}
      </div>

      {/* Right Wing: Tailnet Vector & Floating Alert Strip */}
      {viewMode !== "atlas" && (
        <div className="sl-wing sl-wing-right">
          <div className="sl-wing-head">
            <span>TAILNET VECTOR</span>
            <b>
              {tsOnline}/{tsTotal} PEERS
            </b>
          </div>

          <div className="sl-gauge-grid">
            <div className="sl-gauge tone-bull">
              <div className="sl-gauge-top">
                <span>RX TOTAL</span>
                <b>{fmtBytes(totalTsRx)}</b>
              </div>
              <div className="sl-bar-track">
                <div
                  className="sl-bar-fill"
                  style={{
                    width: `${totalTsRx + totalTsTx > 0 ? (totalTsRx / (totalTsRx + totalTsTx)) * 100 : 12}%`,
                  }}
                />
              </div>
            </div>
            <div className="sl-gauge tone-bear">
              <div className="sl-gauge-top">
                <span>TX TOTAL</span>
                <b>{fmtBytes(totalTsTx)}</b>
              </div>
              <div className="sl-bar-track">
                <div
                  className="sl-bar-fill"
                  style={{
                    width: `${totalTsRx + totalTsTx > 0 ? (totalTsTx / (totalTsRx + totalTsTx)) * 100 : 12}%`,
                  }}
                />
              </div>
            </div>
          </div>

          {tailnetPeers.length > 0 && (
            <div className="sl-mini-list" aria-label="Live Tailnet peer pulse">
              <div className="sl-mini-list-hd">
                <span>PEER PULSE</span>
                <span>PATH / RTT</span>
              </div>
              {tailnetPeers.map((peer) => {
                const cMeta = connectivityMeta(peer.connectivity);
                return (
                  <button
                    key={peer.id}
                    type="button"
                    className={`sl-mini-row tone-${cMeta.tone}`}
                    onClick={() => onSelectDevice(peer)}
                  >
                    <span className="sl-mini-row-left">
                      <i className={`sl-mini-dot${peer.online ? " on" : ""}`} />
                      <span className="sl-mini-row-name">{peer.name}</span>
                    </span>
                    <span className="sl-mini-row-val">
                      {peer.online
                        ? peer.rttMs !== null
                          ? `${fmtRtt(peer.rttMs)} · ${peer.connectivity === "tailscale_relay" ? "DERP" : "DIR"}`
                          : peer.connectivity === "tailscale_relay"
                            ? peer.relay?.toUpperCase() || "DERP"
                            : "DIRECT"
                        : fmtAge(peer.lastSeen)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {latestAlert ? (
            <div className={`sl-alert-strip tone-${latestAlert.tone}`}>
              <div className="sl-alert-top">
                <span>{latestAlert.title}</span>
                <span style={{ color: "var(--text-muted)" }}>{fmtAge(latestAlert.ts)}</span>
              </div>
              <div className="sl-alert-detail">{latestAlert.detail}</div>
            </div>
          ) : (
            <div className="sl-alert-strip tone-cyan">
              <div className="sl-alert-top">
                <span>MESH NOMINAL</span>
                <span style={{ color: "var(--text-muted)" }}>IDLE</span>
              </div>
              <div className="sl-alert-detail">Watching LAN &amp; Tailnet state transitions</div>
            </div>
          )}

          <div className="sl-alert-list" aria-label="Recent network events">
            {alerts.slice(0, 16).map((a) => {
              const target = a.deviceId ? deviceById.get(a.deviceId) : undefined;
              return target ? (
                <button
                  key={a.id}
                  type="button"
                  className={`sl-alert-row clickable tone-${a.tone}`}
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
    </section>
  );
});
