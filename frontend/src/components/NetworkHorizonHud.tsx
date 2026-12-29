import React, { useMemo, useState } from "react";
import type { DeviceRecord, RoleSummary } from "../../../shared/types.ts";
import { ROLE_LABELS, ROLE_ORDER } from "../../../shared/types.ts";
import { fmtRate, fmtRtt, roleTone } from "../lib/format.ts";
import { HorizonCanvas, type HudRoleFilter } from "./HorizonCanvas.tsx";

const HUD_COLUMNS: readonly HudRoleFilter[] = [
  "all",
  ...ROLE_ORDER,
];

function colLabel(col: HudRoleFilter): string {
  if (col === "all") return "ALL NODES";
  if (col === "tailnet") return "TAILNET";
  return ROLE_LABELS[col];
}

function colTone(col: HudRoleFilter): string {
  if (col === "all") return "cyan";
  if (col === "tailnet") return "pur";
  return roleTone(col);
}

export const NetworkHorizonHud = React.memo(function NetworkHorizonHud({
  devices,
  roleSummaries,
  activeRole,
  onSelectRole,
  pulseDeviceId,
}: {
  devices: readonly DeviceRecord[];
  roleSummaries: readonly RoleSummary[];
  activeRole: HudRoleFilter;
  onSelectRole: (r: HudRoleFilter) => void;
  pulseDeviceId: string | null;
}): React.JSX.Element {
  const [hoverCol, setHoverCol] = useState<HudRoleFilter | null>(null);

  const statsByCol = useMemo(() => {
    const visible = devices.filter((d) => !d.hidden);
    const map = new Map<HudRoleFilter, {
      online: number;
      total: number;
      direct: number;
      relay: number;
      avgRtt: number | null;
      rxBps: number;
      txBps: number;
    }>();

    const rtts = visible
      .filter((d) => d.online && d.rttMs !== null)
      .map((d) => d.rttMs as number);
    map.set("all", {
      online: visible.filter((d) => d.online).length,
      total: visible.length,
      direct: visible.filter(
        (d) =>
          d.online &&
          (d.connectivity === "self" ||
            d.connectivity === "tailscale_direct" ||
            d.connectivity === "tailscale_lan"),
      ).length,
      relay: visible.filter((d) => d.online && d.connectivity === "tailscale_relay").length,
      avgRtt: rtts.length ? Math.round((rtts.reduce((a, b) => a + b, 0) / rtts.length) * 10) / 10 : null,
      rxBps: visible.reduce((a, d) => a + d.rxRateBps, 0),
      txBps: visible.reduce((a, d) => a + d.txRateBps, 0),
    });

    for (const s of roleSummaries) {
      map.set(s.role, {
        online: s.online,
        total: s.total,
        direct: s.direct,
        relay: s.relay,
        avgRtt: s.avgRttMs,
        rxBps: s.totalRxBps,
        txBps: s.totalTxBps,
      });
    }
    return map;
  }, [devices, roleSummaries]);

  const focused = hoverCol ?? activeRole;
  const focusedStats = statsByCol.get(focused);
  const tsOnline = devices.filter((d) => !d.hidden && d.sources.includes("tailscale") && d.online).length;
  const tsTotal = devices.filter((d) => !d.hidden && d.sources.includes("tailscale")).length;

  return (
    <section className="sl-deck" aria-label="Network Horizon HUD">
      {/* 4px Segmented Status Spine */}
      <div className="ahud-spine" aria-hidden="true">
        {HUD_COLUMNS.map((col) => {
          const st = statsByCol.get(col);
          const tone = colTone(col);
          const hasOnline = (st?.online ?? 0) > 0;
          const isFocus = col === activeRole;
          return (
            <div
              key={col}
              className={`ahud-spine-seg tone-${tone}${isFocus ? " active" : ""}${!hasOnline ? " dim" : ""}`}
            />
          );
        })}
      </div>

      {/* Clickable Role Columns with Targeting Reticles */}
      <div className="ahud-cols" role="tablist" aria-label="Filter devices by role">
        {HUD_COLUMNS.map((col) => {
          const st = statsByCol.get(col);
          const tone = colTone(col);
          const isActive = activeRole === col;
          return (
            <button
              key={col}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`ahud-col tone-${tone}${isActive ? " active" : ""}`}
              onClick={() => onSelectRole(col === activeRole && col !== "all" ? "all" : col)}
              onMouseEnter={() => setHoverCol(col)}
              onMouseLeave={() => setHoverCol(null)}
            >
              <span className="ahud-ret tl" aria-hidden="true" />
              <span className="ahud-ret tr" aria-hidden="true" />
              <span className="ahud-ret bl" aria-hidden="true" />
              <span className="ahud-ret br" aria-hidden="true" />
              <div className="ahud-col-hd">
                <span className="ahud-col-name">{colLabel(col)}</span>
                <span className="ahud-col-dot" />
              </div>
              <div className="ahud-col-num">
                {st?.online ?? 0}
                <small>/ {st?.total ?? 0}</small>
              </div>
              <div className="ahud-col-meta">
                <span>{fmtRtt(st?.avgRtt ?? null)}</span>
                {(st?.relay ?? 0) > 0 ? (
                  <span className="ahud-col-pill tone-amb">{st?.relay} RELAY</span>
                ) : (st?.direct ?? 0) > 0 ? (
                  <span className="ahud-col-pill tone-cyan">{st?.direct} DIR</span>
                ) : (
                  <span>{(st?.total ?? 0) > 0 ? "LAN" : "IDLE"}</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Unified Retina Horizon Canvas */}
      <HorizonCanvas
        columns={HUD_COLUMNS}
        devices={devices}
        activeCol={activeRole}
        hoverCol={hoverCol}
        pulseDeviceId={pulseDeviceId}
        onSelectCol={(col) => onSelectRole(col === activeRole && col !== "all" ? "all" : col)}
        onHoverCol={setHoverCol}
      />

      {/* Zero-Jump X-Ray Telemetry Ribbon */}
      <div className="ahud-xray">
        <div className="ahud-xray-left">
          <span className="ahud-xray-badge">{colLabel(focused)}</span>
          <span>
            ONLINE <b>{focusedStats?.online ?? 0}/{focusedStats?.total ?? 0}</b>
          </span>
          <span>
            TAILNET <b>{tsOnline}/{tsTotal}</b>
          </span>
          <span>
            DIRECT <b>{focusedStats?.direct ?? 0}</b>
          </span>
          <span>
            RELAY <b>{focusedStats?.relay ?? 0}</b>
          </span>
        </div>
        <div className="ahud-xray-right">
          <span>
            RX <b>{fmtRate(focusedStats?.rxBps ?? 0)}</b>
          </span>
          <span>
            TX <b>{fmtRate(focusedStats?.txBps ?? 0)}</b>
          </span>
          <span>
            AVG RTT <b>{fmtRtt(focusedStats?.avgRtt ?? null)}</b>
          </span>
        </div>
      </div>
    </section>
  );
});
