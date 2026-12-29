import React from "react";
import type { LinkMedium, LinkMediumSource, WifiBand } from "../../../shared/types.ts";
import { fmtSpeed, rssiMeta } from "../lib/format.ts";

export const MediumBadge = React.memo(function MediumBadge({
  medium,
  source,
  band,
  speedMbps,
}: {
  medium: LinkMedium;
  source: LinkMediumSource;
  band?: WifiBand | null;
  speedMbps?: number | null;
}): React.JSX.Element | null {
  if (medium === "unknown") return null;

  const isInferred = source === "inferred";
  const prefix = isInferred ? "~" : "";
  const speedLabel = fmtSpeed(speedMbps ?? null);
  const label =
    medium === "wired"
      ? `${prefix}WIRED${speedLabel ? ` ${speedLabel}` : ""}`
      : medium === "wifi"
        ? `${prefix}WI-FI${band ? ` ${band}` : ""}`
        : `${prefix}CELL`;
  const tone =
    medium === "wired" ? "cyan" : medium === "wifi" ? "pur" : "amb";
  const title = isInferred
    ? "Inferred from latency / device profile (connect Router Link or override in inspector for exact link)"
    : source === "router"
      ? "Reported live by router API"
      : source === "host"
        ? "Read directly from host NIC sysfs"
        : "Set manually";

  return (
    <span className={`sl-medium-pill tone-${tone}${isInferred ? " inferred" : ""}`} title={title}>
      {medium === "wired" ? (
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <rect x="2.5" y="2.5" width="11" height="9" rx="1.5" />
          <path d="M5.5 11.5v2.5M10.5 11.5v2.5M5.5 6h5M8 4v4" />
        </svg>
      ) : medium === "wifi" ? (
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M1.8 6.2a9 9 0 0 1 12.4 0" />
          <path d="M4.2 8.9a5.6 5.6 0 0 1 7.6 0" />
          <circle cx="8" cy="12" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      ) : (
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M3 12v-2M7 12V7.5M11 12V5M14.5 12V3" />
        </svg>
      )}
      <span>{label}</span>
    </span>
  );
});

export const RssiBars = React.memo(function RssiBars({
  dbm,
  showValue = true,
}: {
  dbm: number | null;
  showValue?: boolean;
}): React.JSX.Element | null {
  if (dbm === null || !Number.isFinite(dbm)) return null;
  const meta = rssiMeta(dbm);
  return (
    <span className={`sl-rssi tone-${meta.tone}`} title={`Wi-Fi signal: ${dbm} dBm (${meta.label})`}>
      <span className="sl-rssi-bars" aria-hidden="true">
        {[1, 2, 3, 4].map((b) => (
          <i
            key={b}
            className={b <= meta.bars ? "on" : ""}
            style={{ height: `${b * 2.5 + 1.5}px` }}
          />
        ))}
      </span>
      {showValue && <span>{dbm} dBm</span>}
    </span>
  );
});

export const AvailabilityStrip = React.memo(function AvailabilityStrip({
  history,
  uptimePct,
}: {
  history: readonly number[];
  uptimePct: number | null;
}): React.JSX.Element {
  const slots = history.slice(-24);
  const padCount = Math.max(0, 24 - slots.length);
  return (
    <div className="sl-avail-wrap">
      <div className="sl-avail-strip" role="img" aria-label={`Availability ${uptimePct ?? 0}%`}>
        {Array.from({ length: padCount }).map((_, i) => (
          <i key={`p-${i}`} className="empty" />
        ))}
        {slots.map((v, i) => (
          <i key={`s-${i}`} className={v === 1 ? "up" : "down"} />
        ))}
      </div>
      <span className="sl-avail-pct">
        {uptimePct !== null ? `${uptimePct.toFixed(uptimePct === 100 ? 0 : 1)}% UP` : "—"}
      </span>
    </div>
  );
});
