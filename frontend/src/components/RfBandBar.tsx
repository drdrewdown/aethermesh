import React from "react";
import type { DeviceRecord } from "../../../shared/types.ts";

export type RfQuickFilter = "wired" | "5g" | "5g2" | "24g" | "weak" | "untrusted" | null;

export const RfBandBar = React.memo(function RfBandBar({
  devices,
  activeFilter,
  onToggleFilter,
  onTrustAll,
  demoMode,
}: {
  devices: readonly DeviceRecord[];
  activeFilter: RfQuickFilter;
  onToggleFilter: (f: RfQuickFilter) => void;
  onTrustAll: () => void;
  demoMode: boolean;
}): React.JSX.Element {
  const vis = devices.filter((d) => !d.hidden);
  const wired = vis.filter((d) => d.linkMedium === "wired").length;
  const g5 = vis.filter((d) => d.linkMedium === "wifi" && d.wifiBand === "5G").length;
  const g52 = vis.filter(
    (d) => d.linkMedium === "wifi" && (d.wifiBand === "5G-2" || d.wifiBand === "6G"),
  ).length;
  const g24 = vis.filter((d) => d.linkMedium === "wifi" && d.wifiBand === "2.4G").length;
  const weak = vis.filter(
    (d) => d.online && d.rssiDbm !== null && d.rssiDbm <= -74,
  ).length;
  const untrusted = vis.filter(
    (d) => !d.isSelf && !d.isGateway && !d.trusted,
  ).length;

  const totalMix = Math.max(1, wired + g5 + g52 + g24);

  const pills: Array<{
    id: Exclude<RfQuickFilter, null>;
    label: string;
    count: number;
    tone: string;
    showIfZero?: boolean;
  }> = [
    { id: "wired", label: "WIRED", count: wired, tone: "cyan", showIfZero: true },
    { id: "5g", label: "5G", count: g5, tone: "bull", showIfZero: true },
    { id: "5g2", label: "5G-2 / 6G", count: g52, tone: "pur", showIfZero: g52 > 0 },
    { id: "24g", label: "2.4G", count: g24, tone: "amb", showIfZero: true },
    { id: "weak", label: "WEAK RF", count: weak, tone: "bear", showIfZero: weak > 0 },
    { id: "untrusted", label: "NEW / WATCH", count: untrusted, tone: "amb", showIfZero: untrusted > 0 },
  ];

  return (
    <section className="sl-rf-bar" aria-label="RF Band Distribution and Watchtower">
      <div className="sl-rf-top">
        <div className="sl-rf-pills">
          <span className="sl-rf-title">RF LENS</span>
          {pills
            .filter((p) => p.showIfZero || p.count > 0 || activeFilter === p.id)
            .map((p) => {
              const active = activeFilter === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`sl-rf-pill tone-${p.tone}${active ? " active" : ""}`}
                  onClick={() => onToggleFilter(active ? null : p.id)}
                >
                  <span>{p.label}</span>
                  <b>{p.count}</b>
                </button>
              );
            })}
        </div>

        {untrusted > 0 && !demoMode && (
          <button
            type="button"
            className="sl-btn"
            style={{ height: 24, padding: "0 9px", fontSize: 9 }}
            onClick={onTrustAll}
            title="Mark all currently visible devices as trusted baseline"
          >
            TRUST ALL ({untrusted})
          </button>
        )}
      </div>

      <div className="sl-rf-ratio" aria-hidden="true">
        {wired > 0 && (
          <i className="tone-cyan" style={{ width: `${(wired / totalMix) * 100}%` }} />
        )}
        {g5 > 0 && (
          <i className="tone-bull" style={{ width: `${(g5 / totalMix) * 100}%` }} />
        )}
        {g52 > 0 && (
          <i className="tone-pur" style={{ width: `${(g52 / totalMix) * 100}%` }} />
        )}
        {g24 > 0 && (
          <i className="tone-amb" style={{ width: `${(g24 / totalMix) * 100}%` }} />
        )}
      </div>
    </section>
  );
});
