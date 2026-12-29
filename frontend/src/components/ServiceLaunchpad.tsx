import React, { useMemo } from "react";
import type { DeviceRecord } from "../../../shared/types.ts";

export const ServiceLaunchpad = React.memo(function ServiceLaunchpad({
  devices,
}: {
  devices: readonly DeviceRecord[];
}): React.JSX.Element | null {
  const links = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ label: string; url: string; deviceName: string; online: boolean }> = [];
    for (const d of devices) {
      if (d.hidden) continue;
      for (const b of d.bookmarks) {
        if (seen.has(b.url)) continue;
        seen.add(b.url);
        out.push({ label: b.label, url: b.url, deviceName: d.name, online: d.online });
      }
    }
    return out;
  }, [devices]);

  if (links.length === 0) return null;

  return (
    <div className="sl-launchpad" aria-label="Pinned Service Launchpad">
      <span className="sl-rf-title">LAUNCHPAD</span>
      <div className="sl-launchpad-list">
        {links.map((item) => (
          <a
            key={item.url}
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className="sl-launch-chip"
            title={`${item.deviceName} — ${item.url}`}
          >
            <i className={`sl-launch-dot${item.online ? " on" : ""}`} />
            <span>{item.label}</span>
            <span className="sl-launch-dev">{item.deviceName}</span>
            <span aria-hidden="true">↗</span>
          </a>
        ))}
      </div>
    </div>
  );
});
