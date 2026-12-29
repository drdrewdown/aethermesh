import React, { useMemo } from "react";
import type { DeviceRecord, MonitoredService } from "../../../shared/types.ts";

export const ServiceLaunchpad = React.memo(function ServiceLaunchpad({
  services,
  devices,
  demoMode,
  checking,
  onAddService,
  onEditService,
  onCheckNow,
}: {
  services: readonly MonitoredService[];
  devices: readonly DeviceRecord[];
  demoMode: boolean;
  checking: boolean;
  onAddService: () => void;
  onEditService: (svc: MonitoredService) => void;
  onCheckNow: () => void;
}): React.JSX.Element {
  const bookmarkLinks = useMemo(() => {
    const seen = new Set<string>(services.map((s) => s.url));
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
  }, [services, devices]);

  const upCount = useMemo(
    () => services.filter((s) => s.status === "up" || s.status === "degraded").length,
    [services],
  );

  return (
    <div className="sl-launchpad" aria-label="Service Launchpad & Health">
      <div className="sl-launch-head">
        <span className="sl-rf-title">SERVICES</span>
        {services.length > 0 && (
          <span className="sl-launch-count">
            {upCount}/{services.length}
          </span>
        )}
      </div>

      <div className="sl-launchpad-list">
        {services.map((svc) => {
          const dotClass =
            svc.status === "up"
              ? "on"
              : svc.status === "degraded"
                ? "warn"
                : svc.status === "down"
                  ? "down"
                  : "unk";
          return (
            <div key={svc.id} className={`sl-launch-chip is-${svc.status}`}>
              <a
                href={svc.url}
                target="_blank"
                rel="noreferrer"
                className="sl-launch-link"
                title={`${svc.name}${svc.deviceName ? ` · ${svc.deviceName}` : ""}${svc.httpStatus ? ` · HTTP ${svc.httpStatus}` : ""}${svc.lastError ? ` · ${svc.lastError}` : ""}`}
              >
                <i className={`sl-launch-dot ${dotClass}`} />
                <span>{svc.name}</span>
                {svc.latencyMs !== null && (
                  <span className="sl-launch-ms">{Math.round(svc.latencyMs)}ms</span>
                )}
                {svc.deviceName && (
                  <span className="sl-launch-dev">{svc.deviceName}</span>
                )}
                <span aria-hidden="true">↗</span>
              </a>
              {!demoMode && (
                <button
                  type="button"
                  className="sl-launch-edit"
                  onClick={() => onEditService(svc)}
                  aria-label={`Edit ${svc.name}`}
                  title={`Edit ${svc.name}`}
                >
                  ✎
                </button>
              )}
            </div>
          );
        })}

        {bookmarkLinks.map((item) => (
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

        {services.length === 0 && bookmarkLinks.length === 0 && (
          <span className="sl-launch-empty">
            No services pinned yet — monitor web apps locally (never committed to git)
          </span>
        )}
      </div>

      {!demoMode && (
        <div className="sl-launch-actions">
          {services.length > 0 && (
            <button
              type="button"
              className="sl-btn"
              style={{ height: 24, padding: "0 7px", fontSize: 9 }}
              onClick={onCheckNow}
              disabled={checking}
              title="Run live health check on all services"
            >
              {checking ? "…" : "↻"}
            </button>
          )}
          <button
            type="button"
            className="sl-btn primary"
            style={{ height: 24, padding: "0 8px", fontSize: 9 }}
            onClick={onAddService}
          >
            + SERVICE
          </button>
        </div>
      )}
    </div>
  );
});
