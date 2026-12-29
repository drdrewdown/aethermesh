import React, { useEffect, useRef, useState } from "react";
import type {
  DeviceOverridePatch,
  DeviceRecord,
  DeviceRole,
  LinkMedium,
  MonitoredServiceInput,
  PingResult,
  PortProbeResult,
  ServiceBookmark,
  ServiceCategory,
  WifiBand,
} from "../../../shared/types.ts";
import { ROLE_LABELS, ROLE_ORDER } from "../../../shared/types.ts";
import { pingDevice, probeDevicePorts, sendWol } from "../lib/api.ts";
import {
  connectivityMeta,
  fmtAge,
  fmtBytes,
  fmtJitter,
  fmtRate,
  fmtRtt,
  fmtSpeed,
  latencyTone,
} from "../lib/format.ts";
import { AvailabilityStrip, MediumBadge, RssiBars } from "./SignalGlyphs.tsx";

const PingOscilloscope = React.memo(function PingOscilloscope({
  samples,
  jitterMs,
  lossPct,
}: {
  samples: readonly number[];
  jitterMs: number | null;
  lossPct: number | null;
}): React.JSX.Element {
  const W = 380;
  const H = 82;
  const padL = 6;
  const padR = 6;
  const padY = 10;
  const plotW = W - padL - padR;
  const plotH = H - padY * 2;

  const valid = samples.length > 0 ? samples : [0];
  const minV = Math.min(...valid);
  const maxV = Math.max(...valid);
  const avgV = valid.reduce((a, b) => a + b, 0) / valid.length;
  const curV = valid[valid.length - 1];
  const span = Math.max(1, maxV - minV);
  const tone = latencyTone(samples.length > 0 ? curV : null);

  const pts = valid.map((v, i) => {
    const x = valid.length === 1 ? W / 2 : padL + (i / (valid.length - 1)) * plotW;
    const y = padY + plotH - ((v - minV) / span) * plotH;
    return { x, y };
  });
  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPath =
    pts.length >= 2
      ? `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(H - padY).toFixed(1)} L${pts[0].x.toFixed(1)},${(H - padY).toFixed(1)} Z`
      : "";
  const last = pts[pts.length - 1];

  return (
    <div className={`sl-scope tone-${tone}`}>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} aria-label="Live ping latency oscilloscope">
        {[0, 0.5, 1].map((t) => {
          const y = padY + t * plotH;
          return (
            <line
              key={t}
              x1={padL}
              x2={W - padR}
              y1={y}
              y2={y}
              stroke="var(--line)"
              strokeDasharray={t === 0.5 ? "3 3" : undefined}
              strokeWidth={0.9}
            />
          );
        })}
        {areaPath && (
          <path d={areaPath} fill="var(--tone, var(--accent-2))" opacity={0.14} />
        )}
        {samples.length >= 2 && (
          <path
            d={linePath}
            fill="none"
            stroke="var(--tone, var(--accent-2))"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {samples.length > 0 && (
          <>
            <circle cx={last.x} cy={last.y} r={5.5} fill="var(--tone, var(--accent-2))" opacity={0.32} />
            <circle cx={last.x} cy={last.y} r={2.8} fill="var(--text-bright)" />
          </>
        )}
      </svg>

      <div className="sl-scope-stats">
        <div>
          <span>CUR</span>
          <b style={{ color: "var(--tone, var(--text-bright))" }}>
            {samples.length ? fmtRtt(curV) : "—"}
          </b>
        </div>
        <div>
          <span>MIN</span>
          <b>{samples.length ? fmtRtt(minV) : "—"}</b>
        </div>
        <div>
          <span>AVG</span>
          <b>{samples.length ? fmtRtt(avgV) : "—"}</b>
        </div>
        <div>
          <span>JITTER</span>
          <b>{fmtJitter(jitterMs)}</b>
        </div>
        <div>
          <span>LOSS</span>
          <b style={{ color: (lossPct ?? 0) > 0 ? "var(--bear)" : "var(--text-bright)" }}>
            {lossPct !== null ? `${lossPct}%` : "—"}
          </b>
        </div>
      </div>
    </div>
  );
});

export function DeviceInspector({
  device,
  allDevices,
  demoMode,
  onClose,
  onSaveOverride,
  onMergeDevices,
  onUnlinkDevice,
  onTraceDevice,
  onMonitorService,
  onToast,
  onPingSuccess,
}: {
  device: DeviceRecord | null;
  allDevices: readonly DeviceRecord[];
  demoMode: boolean;
  onClose: () => void;
  onSaveOverride: (deviceId: string, patch: DeviceOverridePatch) => Promise<void>;
  onMergeDevices: (sourceId: string, targetId: string) => Promise<void>;
  onUnlinkDevice: (deviceId: string) => Promise<void>;
  onTraceDevice: (target: string) => void;
  onMonitorService: (input: MonitoredServiceInput) => Promise<void>;
  onToast: (msg: string) => void;
  onPingSuccess: (deviceId: string) => void;
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const scopeTimerRef = useRef<number | null>(null);
  const [pinging, setPinging] = useState(false);
  const [scopeLive, setScopeLive] = useState(false);
  const [pingRes, setPingRes] = useState<PingResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeRes, setProbeRes] = useState<PortProbeResult | null>(null);
  const [wolBusy, setWolBusy] = useState(false);
  const [saving, setSaving] = useState(false);

  const [alias, setAlias] = useState("");
  const [role, setRole] = useState<DeviceRole>("other");
  const [location, setLocation] = useState("");
  const [macInput, setMacInput] = useState("");
  const [linkMediumOv, setLinkMediumOv] = useState<string>("");
  const [wifiBandOv, setWifiBandOv] = useState<string>("");
  const [speedOv, setSpeedOv] = useState<string>("");
  const [meshNodeOv, setMeshNodeOv] = useState<string>("");
  const [notes, setNotes] = useState("");
  const [pinned, setPinned] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [trusted, setTrusted] = useState(false);
  const [bmLabel, setBmLabel] = useState("");
  const [bmUrl, setBmUrl] = useState("");
  const [mergeTargetId, setMergeTargetId] = useState("");

  const stopScope = () => {
    if (scopeTimerRef.current) {
      window.clearInterval(scopeTimerRef.current);
      scopeTimerRef.current = null;
    }
    setScopeLive(false);
  };

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (device) {
      if (!dlg.open) dlg.showModal();
      stopScope();
      setPingRes(null);
      setProbeRes(null);
      setAlias(device.alias ?? "");
      setRole(device.role);
      setLocation(device.location ?? "");
      setMacInput(device.mac ?? "");
      setLinkMediumOv(device.linkMediumSource === "user" ? device.linkMedium : "");
      setWifiBandOv(device.wifiBand ?? "");
      setSpeedOv(device.linkSpeedMbps ? String(device.linkSpeedMbps) : "");
      setMeshNodeOv(device.meshNode ?? "");
      setNotes(device.notes ?? "");
      setPinned(device.pinned);
      setHidden(device.hidden);
      setTrusted(device.trusted);
      setBmLabel("");
      setBmUrl("");
      setMergeTargetId("");
    } else if (dlg.open) {
      stopScope();
      dlg.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id]);

  // Clean up live oscilloscope interval on unmount
  useEffect(() => () => stopScope(), []);

  // Pointer-outside light-dismiss fallback for browsers without <dialog closedby="any">
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || "closedBy" in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dlg.close();
    };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onToast(`Copied ${label}`);
    } catch {
      onToast("Copy failed");
    }
  };

  const runPing = async () => {
    if (!device) return;
    setPinging(true);
    try {
      const res = await pingDevice(device.id);
      setPingRes(res);
      if (res.ok) onPingSuccess(device.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Ping failed");
    } finally {
      setPinging(false);
    }
  };

  const toggleLiveScope = () => {
    if (!device || demoMode) return;
    if (scopeLive) {
      stopScope();
      return;
    }
    setScopeLive(true);
    const id = device.id;
    const tick = async () => {
      try {
        const res = await pingDevice(id);
        setPingRes(res);
        if (res.ok) onPingSuccess(id);
      } catch {
        // ignore transient error while oscilloscope runs
      }
    };
    void tick();
    scopeTimerRef.current = window.setInterval(() => {
      void tick();
    }, 2200);
  };

  const runPortProbe = async () => {
    if (!device) return;
    setProbing(true);
    try {
      const res = await probeDevicePorts(device.id);
      setProbeRes(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Port probe failed");
    } finally {
      setProbing(false);
    }
  };

  const runWol = async () => {
    if (!device) return;
    setWolBusy(true);
    try {
      const res = await sendWol(device.id, macInput || undefined);
      if (res.ok) onToast(`Wake-on-LAN sent to ${res.mac}`);
      else onToast(res.error || "WOL failed");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "WOL failed");
    } finally {
      setWolBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!device) return;
    setSaving(true);
    try {
      const parsedSpeed = Number(speedOv.trim());
      await onSaveOverride(device.id, {
        alias: alias.trim() || null,
        role,
        location: location.trim() || null,
        mac: macInput.trim() || null,
        linkMedium: linkMediumOv ? (linkMediumOv as LinkMedium) : null,
        wifiBand: wifiBandOv ? (wifiBandOv as WifiBand) : null,
        linkSpeedMbps: Number.isFinite(parsedSpeed) && parsedSpeed > 0 ? parsedSpeed : null,
        meshNode: meshNodeOv.trim() || null,
        notes: notes.trim() || null,
        pinned,
        hidden,
        trusted,
      });
      onToast("Saved node settings");
    } finally {
      setSaving(false);
    }
  };

  const addBookmark = async (bm: ServiceBookmark) => {
    if (!device) return;
    const exists = device.bookmarks.some((b) => b.url === bm.url);
    if (exists) {
      onToast("Bookmark already pinned");
      return;
    }
    await onSaveOverride(device.id, {
      bookmarks: [...device.bookmarks, bm],
    });
    onToast(`Pinned ${bm.label}`);
    setBmLabel("");
    setBmUrl("");
  };

  const removeBookmark = async (url: string) => {
    if (!device) return;
    await onSaveOverride(device.id, {
      bookmarks: device.bookmarks.filter((b) => b.url !== url),
    });
    onToast("Removed bookmark");
  };

  const meta = device ? connectivityMeta(device.connectivity) : null;
  const sshHost = device?.dnsName || device?.tailscaleIp || device?.lanIp;
  const rttTone = latencyTone(device?.rttMs ?? null);

  return (
    <dialog
      ref={dialogRef}
      className="sl-inspector"
      aria-labelledby="sl-inspector-title"
      onClose={() => {
        stopScope();
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
      {...({ closedby: "any" } as Record<string, unknown>)}
    >
      {device && meta && (
        <>
          <div className="sl-ins-head">
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 4 }}>
                <span className={`sl-status-badge tone-${meta.tone}`}>
                  <span className="sl-status-dot" />
                  {meta.label}
                </span>
                <MediumBadge
                  medium={device.linkMedium}
                  source={device.linkMediumSource}
                  band={device.wifiBand}
                  speedMbps={device.linkSpeedMbps}
                />
                <span className={`sl-rtt-pill tone-${device.online ? rttTone : "muted"}`}>
                  {device.online ? fmtRtt(device.rttMs) : `seen ${fmtAge(device.lastSeen)}`}
                </span>
              </div>
              <h1 id="sl-inspector-title" className="sl-ins-title">
                {device.name}
              </h1>
              <div className="sl-ins-sub">
                {device.vendor || device.os || "Network Node"}
                {device.location ? ` · ${device.location}` : ""}
              </div>
            </div>
            <button
              type="button"
              className="sl-btn"
              onClick={() => dialogRef.current?.close()}
              aria-label="Close inspector"
            >
              ✕
            </button>
          </div>

          <div className="sl-ins-body">
            {/* Live Ping Oscilloscope & Diagnostics */}
            <div className="sl-ins-section">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div className="sl-ins-sec-title">Live Ping Oscilloscope</div>
                <button
                  type="button"
                  className={`sl-btn${scopeLive ? " linked" : ""}`}
                  style={{ height: 24, padding: "0 8px", fontSize: 9 }}
                  onClick={toggleLiveScope}
                  disabled={demoMode || device.isSelf}
                >
                  {scopeLive ? "■ STOP SCOPE" : "● LIVE SCOPE"}
                </button>
              </div>

              <PingOscilloscope
                samples={device.rttHistory}
                jitterMs={device.jitterMs}
                lossPct={device.lossPct}
              />

              <div className="sl-action-row">
                <button
                  type="button"
                  className="sl-btn primary"
                  onClick={runPing}
                  disabled={pinging || demoMode}
                >
                  {pinging ? "PINGING…" : device.sources.includes("tailscale") ? "TS / ICMP PING" : "ICMP PING"}
                </button>
                <button
                  type="button"
                  className="sl-btn"
                  onClick={runPortProbe}
                  disabled={probing || demoMode}
                >
                  {probing ? "PROBING…" : "PROBE PORTS"}
                </button>
                <button
                  type="button"
                  className="sl-btn"
                  onClick={runWol}
                  disabled={wolBusy || demoMode || (!device.mac && !macInput)}
                >
                  {wolBusy ? "SENDING…" : "WAKE ON LAN"}
                </button>
                {sshHost && (
                  <button
                    type="button"
                    className="sl-btn"
                    onClick={() => {
                      const target = device.lanIp || device.tailscaleIp || device.dnsName;
                      if (target) onTraceDevice(target);
                    }}
                  >
                    TRACE
                  </button>
                )}
                {sshHost && (
                  <button
                    type="button"
                    className="sl-btn"
                    onClick={() => copy("SSH command", `ssh ${sshHost}`)}
                  >
                    COPY SSH
                  </button>
                )}
              </div>

              {pingRes && (
                <div className="sl-terminal">
                  {pingRes.ok
                    ? `✓ ${pingRes.kind.toUpperCase()} avg ${fmtRtt(pingRes.avgMs)} (min ${fmtRtt(pingRes.minMs)} / max ${fmtRtt(pingRes.maxMs)} · loss ${pingRes.lossPct}%)\n`
                    : `✕ ${pingRes.error || "Ping failed"}\n`}
                  {pingRes.hops.length > 0
                    ? pingRes.hops
                        .map(
                          (h) =>
                            `  #${h.seq}  ${h.isDirect ? "DIRECT" : `DERP(${h.relay})`}  via ${h.via}  ${h.rttMs} ms`,
                        )
                        .join("\n")
                    : pingRes.rawLines.slice(0, 6).join("\n")}
                </div>
              )}

              {probeRes && (
                <div className="sl-ins-section" style={{ padding: 8, background: "var(--panel)" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <div className="sl-ins-sec-title">
                      Open Ports ({probeRes.openPorts.length}) · {probeRes.durationMs}ms
                    </div>
                    {!demoMode && probeRes.openPorts.filter((p) => p.protocol === "http" || p.protocol === "https").length >= 2 && (
                      <button
                        type="button"
                        className="sl-btn primary"
                        style={{ height: 22, padding: "0 7px", fontSize: 8.5 }}
                        onClick={async () => {
                          const webPorts = probeRes.openPorts.filter(
                            (p) => (p.protocol === "http" || p.protocol === "https") && p.suggestedUrl,
                          );
                          for (const p of webPorts) {
                            const cat: ServiceCategory =
                              [32400, 8096, 8181].includes(p.port)
                                ? "media"
                                : [8989, 7878, 8686, 9696, 6767, 8080, 8085].includes(p.port)
                                  ? "downloads"
                                  : "app";
                            await onMonitorService({
                              name: p.service,
                              category: cat,
                              deviceId: device.id,
                              url: p.suggestedUrl!,
                              healthUrl: p.suggestedHealthUrl ?? null,
                              checkMode: "http",
                              enabled: true,
                            });
                          }
                          onToast(`Added ${webPorts.length} services to monitor`);
                        }}
                      >
                        + MONITOR ALL
                      </button>
                    )}
                  </div>
                  {probeRes.openPorts.length === 0 ? (
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      No common service ports responded.
                    </div>
                  ) : (
                    <div className="sl-action-row">
                      {probeRes.openPorts.map((p) => (
                        <button
                          key={p.port}
                          type="button"
                          className="sl-btn"
                          onClick={() => {
                            if (p.suggestedUrl && !demoMode && (p.protocol === "http" || p.protocol === "https")) {
                              const cat: ServiceCategory =
                                [32400, 8096, 8181].includes(p.port)
                                  ? "media"
                                  : [8989, 7878, 8686, 9696, 6767, 8080, 8085].includes(p.port)
                                    ? "downloads"
                                    : "app";
                              void onMonitorService({
                                name: p.service,
                                category: cat,
                                deviceId: device.id,
                                url: p.suggestedUrl,
                                healthUrl: p.suggestedHealthUrl ?? null,
                                checkMode: "http",
                                enabled: true,
                              });
                            } else if (p.suggestedUrl && !demoMode) {
                              void addBookmark({
                                label: `${p.service} :${p.port}`,
                                url: p.suggestedUrl,
                                protocol: p.protocol,
                                port: p.port,
                              });
                            } else {
                              void copy(`port ${p.port}`, `${probeRes.ip}:${p.port}`);
                            }
                          }}
                        >
                          :{p.port} {p.service}{" "}
                          {p.suggestedUrl && !demoMode
                            ? p.protocol === "http" || p.protocol === "https"
                              ? "+ MONITOR"
                              : "+ PIN"
                            : ""}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Link, Signal & Availability Telemetry */}
            <div className="sl-ins-section">
              <div className="sl-ins-sec-title">Link &amp; Signal Telemetry</div>
              <div className="sl-kv-grid">
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">Medium / Source</span>
                  <span className="sl-kv-v">
                    <span>
                      {device.linkMedium.toUpperCase()} · {device.linkMediumSource.toUpperCase()}
                    </span>
                  </span>
                </div>
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">Band / PHY Rate</span>
                  <span className="sl-kv-v">
                    <span>
                      {device.wifiBand || "—"}
                      {device.linkSpeedMbps ? ` · ${fmtSpeed(device.linkSpeedMbps)}` : ""}
                    </span>
                  </span>
                </div>
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">Wi-Fi Signal (RSSI)</span>
                  <span className="sl-kv-v">
                    {device.rssiDbm !== null ? (
                      <RssiBars dbm={device.rssiDbm} />
                    ) : (
                      <span>—</span>
                    )}
                  </span>
                </div>
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">Attached Node</span>
                  <span className="sl-kv-v">
                    <span>{device.meshNode || "—"}</span>
                  </span>
                </div>
                <div className="sl-kv-cell" style={{ gridColumn: "1 / -1" }}>
                  <span className="sl-kv-k">Availability (24 buckets)</span>
                  <AvailabilityStrip
                    history={device.availabilityHistory}
                    uptimePct={device.uptimePct}
                  />
                </div>
              </div>
            </div>

            {/* Identity & Addresses */}
            <div className="sl-ins-section">
              <div className="sl-ins-sec-title">Network Identity</div>
              <div className="sl-kv-grid">
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">Tailscale IP</span>
                  <span className="sl-kv-v">
                    <span>{device.tailscaleIp || "—"}</span>
                    {device.tailscaleIp && (
                      <button type="button" className="sl-copy-btn" onClick={() => copy("TS IP", device.tailscaleIp!)}>
                        COPY
                      </button>
                    )}
                  </span>
                </div>
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">LAN IP</span>
                  <span className="sl-kv-v">
                    <span>{device.lanIp || "—"}</span>
                    {device.lanIp && (
                      <button type="button" className="sl-copy-btn" onClick={() => copy("LAN IP", device.lanIp!)}>
                        COPY
                      </button>
                    )}
                  </span>
                </div>
                <div className="sl-kv-cell" style={{ gridColumn: "1 / -1" }}>
                  <span className="sl-kv-k">MagicDNS</span>
                  <span className="sl-kv-v">
                    <span>{device.dnsName || "—"}</span>
                    {device.dnsName && (
                      <button type="button" className="sl-copy-btn" onClick={() => copy("DNS", device.dnsName!)}>
                        COPY
                      </button>
                    )}
                  </span>
                </div>
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">MAC Address</span>
                  <span className="sl-kv-v">
                    <span>{device.mac || "—"}</span>
                    {device.mac && (
                      <button type="button" className="sl-copy-btn" onClick={() => copy("MAC", device.mac!)}>
                        COPY
                      </button>
                    )}
                  </span>
                </div>
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">Endpoint / DERP</span>
                  <span className="sl-kv-v">
                    <span>
                      {device.curAddr ||
                        (device.relay
                          ? `${device.relayRegionName || device.relay.toUpperCase()} (${device.relay.toUpperCase()})`
                          : "—")}
                    </span>
                  </span>
                </div>
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">RX (Total / Rate)</span>
                  <span className="sl-kv-v">
                    <span>
                      {fmtBytes(device.rxBytes)} · {fmtRate(device.rxRateBps)}
                    </span>
                  </span>
                </div>
                <div className="sl-kv-cell">
                  <span className="sl-kv-k">TX (Total / Rate)</span>
                  <span className="sl-kv-v">
                    <span>
                      {fmtBytes(device.txBytes)} · {fmtRate(device.txRateBps)}
                    </span>
                  </span>
                </div>
              </div>
            </div>

            {/* Linked Identities & Duplicate Merge */}
            {!demoMode && !device.isSelf && !device.isGateway && (
              <div className="sl-ins-section">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <div className="sl-ins-sec-title">Linked Identities / Duplicates</div>
                  {device.linkedIds.length > 0 && (
                    <button
                      type="button"
                      className="sl-btn"
                      style={{ height: 22, padding: "0 7px", fontSize: 8.5 }}
                      onClick={() => onUnlinkDevice(device.id)}
                    >
                      UNLINK
                    </button>
                  )}
                </div>

                {device.linkedIds.length > 0 && (
                  <div className="sl-action-row">
                    {device.linkedIds.map((lid) => (
                      <span key={lid} className="sl-mini-tag" style={{ color: "var(--accent-2)" }}>
                        LINKED · {lid}
                      </span>
                    ))}
                  </div>
                )}

                {device.mergeCandidates.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "var(--accent-3)" }}>
                      Possible duplicate detected:
                    </div>
                    {device.mergeCandidates.map((cand) => {
                      const isCurrentTs = device.sources.includes("tailscale");
                      const srcId = isCurrentTs ? cand.id : device.id;
                      const dstId = isCurrentTs ? device.id : cand.id;
                      return (
                        <div
                          key={cand.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            padding: "6px 8px",
                            borderRadius: 5,
                            background: "var(--panel)",
                            border: "1px solid color-mix(in srgb, var(--accent-3) 38%, var(--line))",
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--text-bright)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {cand.name}
                            </div>
                            <div style={{ fontFamily: "var(--font-mono)", fontSize: 9, color: "var(--text-muted)" }}>
                              {cand.reason}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="sl-btn primary"
                            style={{ height: 24, padding: "0 8px", fontSize: 9, flex: "none" }}
                            onClick={() => onMergeDevices(srcId, dstId)}
                          >
                            MERGE
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div style={{ display: "flex", gap: 6 }}>
                  <select
                    className="sl-select"
                    value={mergeTargetId}
                    onChange={(e) => setMergeTargetId(e.target.value)}
                    aria-label="Merge with another node"
                    style={{ fontSize: 10.5, padding: "5px 7px" }}
                  >
                    <option value="">Merge with another node…</option>
                    {allDevices
                      .filter((d) => d.id !== device.id && !d.isSelf && !d.isGateway)
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.tailscaleIp || d.lanIp || d.id})
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    className="sl-btn"
                    disabled={!mergeTargetId}
                    onClick={() => {
                      const other = allDevices.find((d) => d.id === mergeTargetId);
                      if (!other) return;
                      // Prefer Tailscale record as primary when merging LAN + Tailscale
                      const otherIsTs = other.sources.includes("tailscale");
                      const curIsTs = device.sources.includes("tailscale");
                      if (otherIsTs && !curIsTs) {
                        void onMergeDevices(device.id, other.id);
                      } else {
                        void onMergeDevices(other.id, device.id);
                      }
                      setMergeTargetId("");
                    }}
                  >
                    LINK
                  </button>
                </div>
              </div>
            )}

            {/* Bookmarks */}
            <div className="sl-ins-section">
              <div className="sl-ins-sec-title">Service Bookmarks</div>
              {device.bookmarks.length > 0 && (
                <div className="sl-action-row">
                  {device.bookmarks.map((b) => (
                    <span
                      key={b.url}
                      className="sl-mini-tag"
                      style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 7px" }}
                    >
                      <a href={b.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none", color: "var(--accent-2)" }}>
                        {b.label} ↗
                      </a>
                      {!demoMode && (
                        <button
                          type="button"
                          onClick={() => removeBookmark(b.url)}
                          style={{ border: "none", background: "transparent", cursor: "pointer", color: "var(--dim)" }}
                          aria-label={`Remove ${b.label}`}
                        >
                          ✕
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
              {!demoMode && (
                <div className="sl-form-row">
                  <input
                    className="sl-input"
                    value={bmLabel}
                    onChange={(e) => setBmLabel(e.target.value)}
                    placeholder="Label (e.g. Web UI)"
                  />
                  <div style={{ display: "flex", gap: 5 }}>
                    <input
                      className="sl-input"
                      value={bmUrl}
                      onChange={(e) => setBmUrl(e.target.value)}
                      placeholder="http://..."
                    />
                    <button
                      type="button"
                      className="sl-btn primary"
                      disabled={!bmLabel.trim() || !bmUrl.trim()}
                      onClick={() =>
                        addBookmark({
                          label: bmLabel.trim(),
                          url: bmUrl.trim(),
                        })
                      }
                    >
                      ADD
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Override Metadata Form */}
            {!demoMode && (
              <form className="sl-ins-section" onSubmit={handleSave}>
                <div className="sl-ins-sec-title">Node Classification &amp; Link Overrides</div>
                <div className="sl-form-row">
                  <div className="sl-field">
                    <label htmlFor="sl-ov-alias">Alias</label>
                    <input
                      id="sl-ov-alias"
                      className="sl-input"
                      value={alias}
                      onChange={(e) => setAlias(e.target.value)}
                      placeholder={device.hostname || device.name}
                    />
                  </div>
                  <div className="sl-field">
                    <label htmlFor="sl-ov-role">Role</label>
                    <select
                      id="sl-ov-role"
                      className="sl-select"
                      value={role}
                      onChange={(e) => setRole(e.target.value as DeviceRole)}
                    >
                      {ROLE_ORDER.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="sl-form-row">
                  <div className="sl-field">
                    <label htmlFor="sl-ov-medium">Link Medium</label>
                    <select
                      id="sl-ov-medium"
                      className="sl-select"
                      value={linkMediumOv}
                      onChange={(e) => setLinkMediumOv(e.target.value)}
                    >
                      <option value="">Auto ({device.linkMedium})</option>
                      <option value="wired">Wired Ethernet</option>
                      <option value="wifi">Wi-Fi</option>
                      <option value="cellular">Cellular</option>
                    </select>
                  </div>
                  <div className="sl-field">
                    <label htmlFor="sl-ov-band">Wi-Fi Band</label>
                    <select
                      id="sl-ov-band"
                      className="sl-select"
                      value={wifiBandOv}
                      onChange={(e) => setWifiBandOv(e.target.value)}
                    >
                      <option value="">Auto</option>
                      <option value="2.4G">2.4G</option>
                      <option value="5G">5G</option>
                      <option value="5G-2">5G-2</option>
                      <option value="6G">6G</option>
                    </select>
                  </div>
                </div>

                <div className="sl-form-row">
                  <div className="sl-field">
                    <label htmlFor="sl-ov-speed">Speed (Mbps)</label>
                    <input
                      id="sl-ov-speed"
                      className="sl-input"
                      value={speedOv}
                      onChange={(e) => setSpeedOv(e.target.value)}
                      placeholder="1000 / 2500 / 1201"
                    />
                  </div>
                  <div className="sl-field">
                    <label htmlFor="sl-ov-mesh">Mesh Node</label>
                    <input
                      id="sl-ov-mesh"
                      className="sl-input"
                      value={meshNodeOv}
                      onChange={(e) => setMeshNodeOv(e.target.value)}
                      placeholder="Main Router / Mesh Node"
                    />
                  </div>
                </div>

                <div className="sl-form-row">
                  <div className="sl-field">
                    <label htmlFor="sl-ov-loc">Location</label>
                    <input
                      id="sl-ov-loc"
                      className="sl-input"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder="Home LAN / Office / Remote"
                    />
                  </div>
                  <div className="sl-field">
                    <label htmlFor="sl-ov-mac">MAC (for WOL)</label>
                    <input
                      id="sl-ov-mac"
                      className="sl-input"
                      value={macInput}
                      onChange={(e) => setMacInput(e.target.value)}
                      placeholder="AA:BB:CC:DD:EE:FF"
                    />
                  </div>
                </div>

                <div className="sl-field">
                  <label htmlFor="sl-ov-notes">Notes</label>
                  <textarea
                    id="sl-ov-notes"
                    className="sl-textarea"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Hardware specs, rack position, camera angle..."
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ display: "flex", gap: 12, fontSize: 11.5 }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={pinned}
                        onChange={(e) => setPinned(e.target.checked)}
                      />
                      Pin
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={trusted}
                        onChange={(e) => setTrusted(e.target.checked)}
                      />
                      Trusted
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={hidden}
                        onChange={(e) => setHidden(e.target.checked)}
                      />
                      Hide
                    </label>
                  </div>
                  <button type="submit" className="sl-btn primary" disabled={saving}>
                    {saving ? "SAVING…" : "SAVE CHANGES"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
