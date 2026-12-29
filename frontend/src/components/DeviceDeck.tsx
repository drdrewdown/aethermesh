import React, { useState } from "react";
import type { DeviceRecord, DeviceRole } from "../../../shared/types.ts";
import { ROLE_LABELS, ROLE_ORDER } from "../../../shared/types.ts";
import {
  connectivityMeta,
  deviceTone,
  fmtAge,
  fmtJitter,
  fmtRate,
  fmtRtt,
  latencyTone,
  roleTone,
} from "../lib/format.ts";
import { DeviceGlyph } from "./DeviceGlyph.tsx";
import { MediumBadge, RssiBars } from "./SignalGlyphs.tsx";

const MicroSpark = React.memo(function MicroSpark({
  rx,
  tx,
}: {
  rx: readonly number[];
  tx: readonly number[];
}): React.JSX.Element {
  const W = 132;
  const H = 22;
  const seriesA = rx.length >= 2 ? rx : [0, 0];
  const seriesB = tx.length >= 2 ? tx : [0, 0];
  const maxVal = Math.max(1, ...seriesA, ...seriesB);

  const toPoints = (arr: readonly number[]) =>
    arr
      .map((v, i) => {
        const x = (i / Math.max(1, arr.length - 1)) * W;
        const y = H - 2 - (v / maxVal) * (H - 4);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  return (
    <svg
      width="100%"
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line x1={0} y1={H - 2} x2={W} y2={H - 2} stroke="var(--line)" strokeWidth={1} />
      <polyline
        points={toPoints(seriesA)}
        fill="none"
        stroke="var(--bull)"
        strokeWidth={1.4}
        strokeLinejoin="round"
        opacity={0.9}
      />
      <polyline
        points={toPoints(seriesB)}
        fill="none"
        stroke="var(--bear)"
        strokeWidth={1.25}
        strokeLinejoin="round"
        opacity={0.78}
      />
    </svg>
  );
});

const LatencySpark = React.memo(function LatencySpark({
  samples,
}: {
  samples: readonly number[];
}): React.JSX.Element {
  const W = 132;
  const H = 22;
  const arr = samples.length >= 2 ? samples : samples.length === 1 ? [samples[0], samples[0]] : [0, 0];
  const minV = Math.min(...arr);
  const maxV = Math.max(...arr);
  const span = Math.max(0.5, maxV - minV);
  const pts = arr.map((v, i) => {
    const x = (i / Math.max(1, arr.length - 1)) * W;
    const y = H - 3 - ((v - minV) / span) * (H - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const last = arr[arr.length - 1];
  const lastPt = pts[pts.length - 1].split(",");
  const tone = latencyTone(samples.length ? last : null);

  return (
    <svg
      width="100%"
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className={`tone-${tone}`}
      aria-hidden="true"
    >
      <line x1={0} y1={H - 2} x2={W} y2={H - 2} stroke="var(--line)" strokeWidth={1} />
      <line
        x1={0}
        y1={H * 0.5}
        x2={W}
        y2={H * 0.5}
        stroke="var(--line)"
        strokeDasharray="2 3"
        strokeWidth={0.8}
      />
      <polyline
        points={pts.join(" ")}
        fill="none"
        stroke="var(--tone, var(--accent-2))"
        strokeWidth={1.5}
        strokeLinejoin="round"
        opacity={samples.length ? 0.92 : 0.25}
      />
      {samples.length > 0 && (
        <circle cx={lastPt[0]} cy={lastPt[1]} r={2.2} fill="var(--text-bright)" />
      )}
    </svg>
  );
});

const DeviceCard = React.memo(function DeviceCard({
  device,
  rich,
  selected,
  demoMode,
  onSelect,
  onQuickPing,
}: {
  device: DeviceRecord;
  rich: boolean;
  selected: boolean;
  demoMode: boolean;
  onSelect: (d: DeviceRecord) => void;
  onQuickPing: (d: DeviceRecord) => Promise<void>;
}): React.JSX.Element {
  const [pinging, setPinging] = useState(false);
  const meta = connectivityMeta(device.connectivity);
  const tone = deviceTone(device);
  const rttTone = latencyTone(device.rttMs);
  const primaryIp = device.tailscaleIp || device.lanIp || "—";
  const secondaryIp =
    device.tailscaleIp && device.lanIp
      ? `LAN ${device.lanIp}`
      : device.relay
        ? `DERP · ${device.relayRegionName || device.relay.toUpperCase()}`
        : device.location || "";

  const hasTraffic =
    device.rxHistory.some((v) => v > 0) ||
    device.txHistory.some((v) => v > 0) ||
    device.rxRateBps > 0 ||
    device.txRateBps > 0;

  const canQuickPing =
    !demoMode && !device.isSelf && Boolean(device.lanIp || device.tailscaleIp);

  const handleQuickPing = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (pinging || !canQuickPing) return;
    setPinging(true);
    try {
      await onQuickPing(device);
    } finally {
      setPinging(false);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`sl-card tone-${tone}${rich ? "" : " compact"}${selected ? " selected" : ""}${!device.online ? " is-offline" : ""}`}
      onClick={() => onSelect(device)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(device);
        }
      }}
    >
      <span className="ahud-ret tl" aria-hidden="true" />
      <span className="ahud-ret tr" aria-hidden="true" />
      <span className="ahud-ret bl" aria-hidden="true" />
      <span className="ahud-ret br" aria-hidden="true" />

      <div className="sl-card-top">
        <span className={`sl-status-badge tone-${meta.tone}`}>
          <span className="sl-status-dot" />
          {meta.short}
        </span>
        <span className={`sl-rtt-pill tone-${device.online ? rttTone : "muted"}`}>
          {device.online ? fmtRtt(device.rttMs) : fmtAge(device.lastSeen)}
          {rich && device.online && device.jitterMs !== null && (
            <span className="sl-rtt-jitter">{fmtJitter(device.jitterMs)}</span>
          )}
        </span>
      </div>

      <div className="sl-card-id">
        <div className="sl-glyph-box">
          <DeviceGlyph device={device} size={rich ? 20 : 17} />
        </div>
        <div className="sl-card-names">
          <div className="sl-card-title">
            {device.pinned ? "★ " : ""}
            {device.name}
          </div>
          <div className="sl-card-sub">
            {device.os ? `${device.os.toUpperCase()}` : ""}
            {device.os && (device.vendor || device.location) ? " · " : ""}
            {device.vendor || device.location || device.dnsName || "Unclassified"}
          </div>
        </div>
      </div>

      {/* Link Medium, Signal Bars & Mesh Node Strip */}
      <div className="sl-meta-strip">
        <div className="sl-meta-left">
          <MediumBadge
            medium={device.linkMedium}
            source={device.linkMediumSource}
            band={device.wifiBand}
            speedMbps={device.linkSpeedMbps}
          />
          <RssiBars dbm={device.rssiDbm} showValue={rich} />
          {device.meshNode && (
            <span className="sl-mini-tag" style={{ color: "var(--accent-1)" }}>
              {device.meshNode}
            </span>
          )}
          {device.online && device.rssiDbm !== null && device.rssiDbm <= -74 && (
            <span className="sl-mini-tag" style={{ color: "var(--bear)", borderColor: "color-mix(in srgb, var(--bear) 45%, var(--line))" }}>
              WEAK
            </span>
          )}
          {!device.trusted && !device.isSelf && !device.isGateway && (
            <span className="sl-mini-tag" style={{ color: "var(--accent-3)", borderColor: "color-mix(in srgb, var(--accent-3) 45%, var(--line))" }}>
              NEW
            </span>
          )}
        </div>
        {canQuickPing && (
          <button
            type="button"
            className={`sl-qping${pinging ? " busy" : ""}`}
            onClick={handleQuickPing}
            disabled={pinging}
            title="Run instant ping check"
          >
            {pinging ? "···" : "PING"}
          </button>
        )}
      </div>

      <div className="sl-ip-row">
        <span>{primaryIp}</span>
        <span>{secondaryIp}</span>
      </div>

      {rich && (
        <div className="sl-spark-row">
          {hasTraffic ? (
            <>
              <MicroSpark rx={device.rxHistory} tx={device.txHistory} />
              <div className="sl-spark-stats">
                <span className="rx">↓ {fmtRate(device.rxRateBps)}</span>
                <span className="tx">↑ {fmtRate(device.txRateBps)}</span>
              </div>
            </>
          ) : (
            <>
              <LatencySpark samples={device.rttHistory} />
              <div className="sl-spark-stats">
                <span style={{ color: `var(--${rttTone === "cyan" ? "accent-2" : rttTone === "bull" ? "bull" : rttTone === "pur" ? "accent-1" : rttTone === "amb" ? "accent-3" : rttTone === "bear" ? "bear" : "text-muted"})` }}>
                  {fmtRtt(device.rttMs)}
                </span>
                <span style={{ color: "var(--text-muted)" }}>
                  {device.lossPct !== null && device.lossPct > 0
                    ? `${device.lossPct}% loss`
                    : fmtJitter(device.jitterMs)}
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {(device.bookmarks.length > 0 || device.openPorts.length > 0 || device.exitNodeOption) && (
        <div className="sl-card-foot">
          <div className="sl-port-chips">
            {device.exitNodeOption && (
              <span className="sl-mini-tag" style={{ color: "var(--accent-1)" }}>
                EXIT
              </span>
            )}
            {device.bookmarks.slice(0, 2).map((b) => (
              <a
                key={b.url}
                href={b.url}
                target="_blank"
                rel="noreferrer"
                className="sl-mini-tag"
                onClick={(e) => e.stopPropagation()}
              >
                {b.label} ↗
              </a>
            ))}
            {device.openPorts
              .filter((p) => !device.bookmarks.some((b) => b.port === p))
              .slice(0, rich ? 4 : 2)
              .map((p) => (
                <span key={p} className="sl-mini-tag">
                  :{p}
                </span>
              ))}
          </div>
        </div>
      )}
    </div>
  );
});

export type DeckGroupBy = "role" | "mesh" | "band" | "signal";

export const DeviceDeck = React.memo(function DeviceDeck({
  devices,
  selectedDeviceId,
  demoMode,
  groupBy = "role",
  onSelectDevice,
  onQuickPing,
}: {
  devices: readonly DeviceRecord[];
  selectedDeviceId: string | null;
  demoMode: boolean;
  groupBy?: DeckGroupBy;
  onSelectDevice: (d: DeviceRecord) => void;
  onQuickPing: (d: DeviceRecord) => Promise<void>;
}): React.JSX.Element {
  if (devices.length === 0) {
    return (
      <div className="sl-empty">
        No nodes match the current filter. Try clearing search or running a LAN scan.
      </div>
    );
  }

  let sections: Array<{ key: string; title: string; tone: string; rich: boolean; items: DeviceRecord[] }> = [];

  if (groupBy === "role") {
    for (const role of ROLE_ORDER) {
      const items = devices.filter((d) => d.role === role);
      if (items.length > 0) {
        sections.push({
          key: role,
          title: ROLE_LABELS[role],
          tone: roleTone(role),
          rich: role === "network" || role === "compute",
          items,
        });
      }
    }
  } else if (groupBy === "mesh") {
    const map = new Map<string, DeviceRecord[]>();
    for (const d of devices) {
      const label = d.meshNode
        ? d.meshNode
        : d.isGateway
          ? d.name
          : d.sources.includes("tailscale") && !d.lanIp
            ? "Remote Tailnet"
            : "Unassigned LAN";
      const list = map.get(label) ?? [];
      list.push(d);
      map.set(label, list);
    }
    sections = Array.from(map.entries()).map(([label, items]) => ({
      key: label,
      title: label,
      tone: label.includes("Remote") ? "pur" : label.includes("Unassigned") ? "muted" : "cyan",
      rich: true,
      items,
    }));
  } else if (groupBy === "band") {
    const buckets: Array<{ key: string; title: string; tone: string; pred: (d: DeviceRecord) => boolean }> = [
      { key: "wired", title: "Wired Ethernet", tone: "cyan", pred: (d) => d.linkMedium === "wired" },
      { key: "5g2", title: "Wi-Fi 5G-2 / 6G", tone: "pur", pred: (d) => d.linkMedium === "wifi" && (d.wifiBand === "5G-2" || d.wifiBand === "6G") },
      { key: "5g", title: "Wi-Fi 5G", tone: "bull", pred: (d) => d.linkMedium === "wifi" && d.wifiBand === "5G" },
      { key: "24g", title: "Wi-Fi 2.4G", tone: "amb", pred: (d) => d.linkMedium === "wifi" && d.wifiBand === "2.4G" },
      { key: "other", title: "Cellular / Remote / Other", tone: "muted", pred: (d) => d.linkMedium !== "wired" && !(d.linkMedium === "wifi" && d.wifiBand) },
    ];
    for (const b of buckets) {
      const items = devices.filter(b.pred);
      if (items.length > 0) {
        sections.push({
          key: b.key,
          title: b.title,
          tone: b.tone,
          rich: b.key === "wired",
          items,
        });
      }
    }
  } else {
    const sorted = [...devices].sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      const aRssi = a.rssiDbm ?? 0;
      const bRssi = b.rssiDbm ?? 0;
      if (aRssi !== bRssi) return aRssi - bRssi; // weakest (most negative) first
      return (b.rttMs ?? -1) - (a.rttMs ?? -1);
    });
    sections = [
      {
        key: "signal",
        title: "Signal Health Priority (Weakest / Highest RTT First)",
        tone: "bear",
        rich: true,
        items: sorted,
      },
    ];
  }

  return (
    <div className="sl-sections">
      {sections.map((sec) => {
        const online = sec.items.filter((d) => d.online).length;
        return (
          <section key={sec.key} aria-label={sec.title}>
            <div className="sl-section-hd">
              <div className={`sl-section-title tone-${sec.tone}`}>
                <span className="sl-section-bar" />
                <span>{sec.title}</span>
              </div>
              <span className="sl-section-meta">
                {online} / {sec.items.length} ONLINE
              </span>
            </div>

            <div className={sec.rich ? "sl-grid-rich" : "sl-grid-compact"}>
              {sec.items.map((d) => (
                <DeviceCard
                  key={d.id}
                  device={d}
                  rich={sec.rich}
                  selected={d.id === selectedDeviceId}
                  demoMode={demoMode}
                  onSelect={onSelectDevice}
                  onQuickPing={onQuickPing}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
});
