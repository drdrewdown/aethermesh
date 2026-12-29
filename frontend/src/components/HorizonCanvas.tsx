import React, { useEffect, useRef } from "react";
import type { DeviceRecord, DeviceRole } from "../../../shared/types.ts";
import { readCanvasPalette, subscribeTheme, withAlpha } from "../theme.ts";

export type HudRoleFilter = "all" | DeviceRole | "tailnet";

export interface HorizonCanvasProps {
  columns: readonly HudRoleFilter[];
  devices: readonly DeviceRecord[];
  activeCol: HudRoleFilter;
  hoverCol: HudRoleFilter | null;
  pulseDeviceId: string | null;
  onSelectCol: (col: HudRoleFilter) => void;
  onHoverCol: (col: HudRoleFilter | null) => void;
}

const FRAME_MS = 33; // ~30fps active
const BREATH_FRAME_MS = 100; // ~10fps gentle resonance breath
const IDLE_TIMEOUT_MS = 3000; // pause to 0% GPU after 3s idle

function devicesForCol(devices: readonly DeviceRecord[], col: HudRoleFilter): DeviceRecord[] {
  const vis = devices.filter((d) => !d.hidden);
  if (col === "all") return vis;
  if (col === "tailnet") return vis.filter((d) => d.sources.includes("tailscale"));
  return vis.filter((d) => d.role === col);
}

/** Logarithmic RTT altitude relative to the dashed center latency horizon. */
function rttAltY(d: DeviceRecord, halfH: number): number {
  if (!d.online) return halfH * 0.78;
  if (d.connectivity === "self") return 0;
  if (d.connectivity === "lan" && d.rttMs == null) return -halfH * 0.16;
  const rtt = d.rttMs ?? (d.connectivity === "tailscale_relay" ? 85 : d.connectivity === "tailscale_direct" ? 28 : 4);
  const norm = Math.min(1, Math.log1p(rtt / 4) / Math.log1p(50));
  const sign = d.connectivity === "tailscale_relay" ? 1 : -1;
  return sign * (0.14 + norm * 0.72) * halfH;
}

export const HorizonCanvas = React.memo(function HorizonCanvas(
  props: HorizonCanvasProps,
): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const wakeRef = useRef<() => void>(() => {});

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
    let lastActivity = performance.now();
    let simT = 0;
    let widthCss = 0;
    let heightCss = 68;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let cachedBg: CanvasGradient | null = null;
    let cachedWave: CanvasGradient | null = null;

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const nw = Math.max(1, Math.round(r.width || 640));
      const nh = Math.max(40, Math.round(r.height || 68));
      if (nw !== widthCss) cachedWave = null;
      if (nh !== heightCss) cachedBg = null;
      widthCss = nw;
      heightCss = nh;
      const pw = Math.round(nw * dpr);
      const ph = Math.round(nh * dpr);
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

    const wake = () => {
      lastActivity = performance.now();
      schedule();
    };
    wakeRef.current = wake;

    const render = (ts: number) => {
      rafId = 0;
      if (stopped || document.visibilityState === "hidden") return;

      const p = propsRef.current;
      const idleMs = ts - lastActivity;
      const wantBreath = idleMs < IDLE_TIMEOUT_MS || p.hoverCol != null || p.pulseDeviceId != null;
      const minInterval = idleMs < 650 || p.hoverCol != null ? FRAME_MS : BREATH_FRAME_MS;
      if (lastDraw && ts - lastDraw < minInterval) {
        schedule();
        return;
      }

      const dt = lastTs ? Math.min(0.06, (ts - lastTs) / 1000) : 0.033;
      lastTs = ts;
      lastDraw = ts;
      if (wantBreath) simT += dt;
      const pulse = wantBreath ? 0.5 + 0.5 * Math.sin(simT * 5.2) : 0.65;

      if (widthCss <= 1) resize();
      const W = Math.max(1, widthCss);
      const H = Math.max(40, heightCss);
      const nCols = Math.max(1, p.columns.length);
      const colW = W / nCols;
      const horizonY = H * 0.52;
      const altHalf = H * 0.36;

      ctx.save();
      ctx.scale(dpr, dpr);

      if (!cachedBg) {
        const bg = ctx.createLinearGradient(0, 0, 0, H);
        bg.addColorStop(0, withAlpha(pal.bg, 0.99));
        bg.addColorStop(0.5, withAlpha(pal.panel, 0.96));
        bg.addColorStop(1, withAlpha(pal.bg, 0.99));
        cachedBg = bg;
      }
      ctx.fillStyle = cachedBg;
      ctx.fillRect(0, 0, W, H);

      // 1px specular top glass hairline
      ctx.fillStyle = withAlpha(pal.bright, 0.06);
      ctx.fillRect(0, 0, W, 1);

      // Column spotlights + dashed separators
      for (let i = 0; i < nCols; i++) {
        const col = p.columns[i];
        const x0 = i * colW;
        const isAct = p.activeCol === col;
        const isHov = p.hoverCol === col;
        if (isAct || isHov) {
          const g = ctx.createLinearGradient(x0, 0, x0, H);
          g.addColorStop(0, withAlpha(isAct ? pal.cyan : pal.bull, isAct ? 0.14 : 0.09));
          g.addColorStop(1, withAlpha(pal.cyan, 0.01));
          ctx.fillStyle = g;
          ctx.fillRect(x0, 0, colW, H);
        }
        if (i > 0) {
          ctx.strokeStyle = withAlpha(pal.muted, 0.16);
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(x0, 4);
          ctx.lineTo(x0, H - 4);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Dashed center latency horizon
      ctx.strokeStyle = withAlpha(pal.bright, 0.18);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(W, horizonY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Cubic Bezier contour wave bridging role columns
      const wavePts: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < nCols; i++) {
        const group = devicesForCol(p.devices, p.columns[i]);
        const cx = i * colW + colW / 2;
        if (group.length === 0) {
          wavePts.push({ x: cx, y: horizonY });
          continue;
        }
        const avgY = group.reduce((acc, d) => acc + rttAltY(d, altHalf), 0) / group.length;
        wavePts.push({ x: cx, y: horizonY + avgY });
      }

      if (wavePts.length >= 2) {
        ctx.save();
        if (!cachedWave) {
          const wg = ctx.createLinearGradient(0, 0, W, 0);
          wg.addColorStop(0, pal.cyan);
          wg.addColorStop(0.45, pal.bull);
          wg.addColorStop(0.75, pal.purple);
          wg.addColorStop(1, pal.amber);
          cachedWave = wg;
        }
        ctx.strokeStyle = cachedWave;
        ctx.globalAlpha = 0.34;
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        for (let i = 0; i < wavePts.length; i++) {
          const pt = wavePts[i];
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else {
            const prev = wavePts[i - 1];
            const mx = (prev.x + pt.x) / 2;
            ctx.bezierCurveTo(mx, prev.y, mx, pt.y, pt.x, pt.y);
          }
        }
        ctx.stroke();
        ctx.restore();
      }

      // Per-column plasma device pins + resonance rings
      for (let i = 0; i < nCols; i++) {
        const col = p.columns[i];
        const group = devicesForCol(p.devices, col);
        const x0 = i * colW;
        const pad = Math.min(16, colW * 0.14);
        const maxPins = Math.min(group.length, 10);

        for (let s = 0; s < maxPins; s++) {
          const d = group[s];
          const px =
            maxPins === 1
              ? x0 + colW / 2
              : x0 + pad + (s / (maxPins - 1)) * (colW - pad * 2);
          const py = horizonY + rttAltY(d, altHalf);
          const isPulse = d.id === p.pulseDeviceId || d.isSelf || d.isGateway;
          const pinCol = !d.online
            ? pal.bear
            : d.connectivity === "tailscale_relay"
              ? pal.amber
              : d.connectivity === "tailscale_direct" ||
                  d.connectivity === "tailscale_lan" ||
                  d.connectivity === "self"
                ? pal.cyan
                : pal.bull;

          // Stem
          ctx.save();
          ctx.strokeStyle = pinCol;
          ctx.globalAlpha = isPulse ? 0.78 : d.online ? 0.38 : 0.2;
          ctx.lineWidth = isPulse ? 1.6 : 1.1;
          ctx.beginPath();
          ctx.moveTo(px, horizonY);
          ctx.lineTo(px, py);
          ctx.stroke();
          ctx.restore();

          // Resonance ring on active / pulsed nodes
          if (isPulse && d.online) {
            ctx.save();
            ctx.globalAlpha = 0.28 + pulse * 0.42;
            ctx.strokeStyle = pinCol;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(px, py, 4.2 + pulse * 4.2, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }

          // 2-layer zero-blur glow pin
          const pw = isPulse ? 8 : 5.5;
          ctx.fillStyle = withAlpha(pinCol, d.online ? 0.3 : 0.14);
          ctx.fillRect(px - pw / 2 - 2, py - 3.4, pw + 4, 6.8);
          ctx.fillStyle = isPulse ? pal.bright : pinCol;
          ctx.fillRect(px - pw / 2, py - 1.5, pw, 3);
        }
      }

      // Watermark
      ctx.font = "700 8px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = withAlpha(pal.bright, 0.36);
      ctx.textAlign = "left";
      ctx.fillText("RTT HORIZON · DIRECT ↑ / RELAY ↓", 8, 12);

      ctx.restore();

      // Smart idle-pause: stop scheduling frames once settled
      if (wantBreath) {
        schedule();
      }
    };

    const offTheme = subscribeTheme(() => {
      pal = readCanvasPalette();
      cachedBg = null;
      cachedWave = null;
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

  // Wake canvas whenever data/selection changes
  useEffect(() => {
    wakeRef.current();
  }, [props.devices, props.activeCol, props.hoverCol, props.pulseDeviceId]);

  const handleMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const idx = Math.floor(((e.clientX - r.left) / Math.max(1, r.width)) * props.columns.length);
    const col = props.columns[Math.max(0, Math.min(props.columns.length - 1, idx))];
    if (col !== props.hoverCol) props.onHoverCol(col);
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const idx = Math.floor(((e.clientX - r.left) / Math.max(1, r.width)) * props.columns.length);
    const col = props.columns[Math.max(0, Math.min(props.columns.length - 1, idx))];
    props.onSelectCol(col);
  };

  return (
    <div className="ahud-canvas-wrap">
      <canvas
        ref={canvasRef}
        onPointerMove={handleMove}
        onPointerLeave={() => props.onHoverCol(null)}
        onClick={handleClick}
        aria-label="Network RTT horizon strip"
      />
    </div>
  );
});
