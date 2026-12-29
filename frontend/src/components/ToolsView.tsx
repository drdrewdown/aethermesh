import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  DeviceRecord,
  MonitoredService,
  ServiceCategory,
  SpeedtestResult,
  SpeedtestState,
  TraceVantage,
  TrippyTraceResult,
} from "../../../shared/types.ts";
import { fmtAge } from "../lib/format.ts";

const CATEGORY_OPTIONS: Array<[ServiceCategory | "all", string]> = [
  ["all", "ALL"],
  ["media", "MEDIA"],
  ["downloads", "DOWNLOADS"],
  ["infra", "INFRA"],
  ["app", "APP"],
  ["other", "OTHER"],
];

function MiniLatencySpark({ samples }: { samples: readonly number[] }): React.JSX.Element {
  if (samples.length < 2) {
    return <span style={{ color: "var(--dim)", fontSize: 9 }}>—</span>;
  }
  const W = 72;
  const H = 18;
  const max = Math.max(5, ...samples);
  const path = samples
    .map((v, i) => {
      const x = (i / (samples.length - 1)) * W;
      const y = H - 2 - (v / max) * (H - 4);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" style={{ display: "block" }}>
      <path d={path} fill="none" stroke="var(--accent-2)" strokeWidth={1.4} strokeLinejoin="round" />
    </svg>
  );
}

function SpeedtestHistoryChart({
  history,
}: {
  history: readonly SpeedtestResult[];
}): React.JSX.Element {
  if (history.length === 0) {
    return (
      <div className="sl-empty" style={{ padding: 14 }}>
        No speedtest history yet — click <strong>RUN SPEEDTEST</strong> for an on-demand Cloudflare measurement.
      </div>
    );
  }
  const items = [...history].reverse();
  const W = 540;
  const H = 76;
  const padX = 8;
  const padY = 8;
  const plotW = W - padX * 2;
  const plotH = H - padY * 2;
  const maxMbps = Math.max(
    50,
    ...items.map((h) => Math.max(h.downloadMbps, h.uploadMbps)),
  );

  const toLine = (getter: (r: SpeedtestResult) => number) =>
    items
      .map((r, i) => {
        const x = items.length === 1 ? W / 2 : padX + (i / (items.length - 1)) * plotW;
        const y = padY + plotH - (getter(r) / maxMbps) * plotH;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  return (
    <div className="sl-spd-chart">
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-label="Speedtest history chart">
        {[0, 0.5, 1].map((t) => (
          <line
            key={t}
            x1={padX}
            x2={W - padX}
            y1={padY + t * plotH}
            y2={padY + t * plotH}
            stroke="var(--line)"
            strokeDasharray={t === 0.5 ? "3 3" : undefined}
            strokeWidth={0.9}
          />
        ))}
        {items.length >= 2 && (
          <>
            <path d={toLine((r) => r.downloadMbps)} fill="none" stroke="var(--bull)" strokeWidth={2} />
            <path d={toLine((r) => r.uploadMbps)} fill="none" stroke="var(--accent-1)" strokeWidth={1.7} />
          </>
        )}
        {items.map((r, i) => {
          const x = items.length === 1 ? W / 2 : padX + (i / (items.length - 1)) * plotW;
          const yd = padY + plotH - (r.downloadMbps / maxMbps) * plotH;
          const yu = padY + plotH - (r.uploadMbps / maxMbps) * plotH;
          return (
            <g key={r.id}>
              <circle cx={x} cy={yd} r={2.5} fill="var(--bull)" />
              <circle cx={x} cy={yu} r={2.2} fill="var(--accent-1)" />
            </g>
          );
        })}
      </svg>
      <div className="sl-spd-chart-legend">
        <span><i style={{ background: "var(--bull)" }} />DOWNLOAD</span>
        <span><i style={{ background: "var(--accent-1)" }} />UPLOAD</span>
        <span style={{ marginLeft: "auto" }}>PEAK {Math.round(maxMbps)} Mbps · {items.length} RUNS</span>
      </div>
    </div>
  );
}

function MiniHopSpark({ samples }: { samples?: readonly number[] }): React.JSX.Element | null {
  if (!samples || samples.length < 2) return null;
  const W = 54;
  const H = 16;
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  const span = Math.max(0.5, max - min);
  const path = samples
    .map((v, i) => {
      const x = (i / (samples.length - 1)) * W;
      const y = H - 2 - ((v - min) / span) * (H - 4);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="sl-hop-spark" aria-hidden="true">
      <path d={path} fill="none" stroke="var(--accent-2)" strokeWidth={1.3} strokeLinejoin="round" />
    </svg>
  );
}

function HopLadderCard({ result }: { result: TrippyTraceResult }): React.JSX.Element {
  const responsiveHops = result.hops.filter((h) => h.avgMs !== null);
  const finalHop = responsiveHops[responsiveHops.length - 1] ?? null;
  const isLive = Boolean(result.streaming);

  return (
    <div className="sl-hop-card">
      <div className="sl-hop-head">
        <div style={{ minWidth: 0 }}>
          <div className="sl-hop-title">
            <span className={`sl-dot-live${result.ok ? (isLive ? " pulse" : "") : " err"}`} />
            <strong>{result.vantageLabel}</strong>
            <span className={`sl-mini-tag${isLive ? " live" : ""}`}>
              {result.protocol.toUpperCase()} ·{" "}
              {isLive
                ? `LIVE · ROUND #${result.rounds ?? result.cycles}`
                : `SNAPSHOT · ${result.cycles}x`}
            </span>
          </div>
          <div className="sl-hop-sub">
            {result.target}
            {result.resolvedIp && result.resolvedIp !== result.target ? ` (${result.resolvedIp})` : ""}
            {` · ${Math.round(result.durationMs / 100) / 10}s`}
          </div>
        </div>
        {result.ok && (
          <div className="sl-hop-summary">
            <span>{result.hops.length} HOPS</span>
            <span>FINAL {finalHop?.avgMs !== null && finalHop?.avgMs !== undefined ? `${finalHop.avgMs} ms` : "—"}</span>
            {result.worstJumpTtl !== null && (
              <span className="warn">BOTTLENECK #{result.worstJumpTtl}</span>
            )}
          </div>
        )}
      </div>

      {!result.ok ? (
        <div className="sl-hop-err" role="alert">
          {result.error || "Trace failed"}
        </div>
      ) : result.hops.length === 0 ? (
        <div className="sl-empty" style={{ padding: 14 }}>No hops reported.</div>
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-label={`Traceroute hops from ${result.vantageLabel}`}
          className="sl-table-wrap"
        >
          <table className="sl-data-table sl-hop-table">
            <thead>
              <tr>
                <th>TTL</th>
                <th>HOST / IP</th>
                <th>LOSS</th>
                <th>LAST</th>
                <th>BEST / AVG / WORST</th>
                <th>JITTER</th>
                <th>Δ JUMP</th>
                <th>PATH</th>
              </tr>
            </thead>
            <tbody>
              {result.hops.map((hop) => {
                const isBottleneck = result.worstJumpTtl === hop.ttl;
                const isUnanswered = hop.recv === 0;
                const pct =
                  hop.avgMs !== null
                    ? Math.max(4, Math.min(100, (hop.avgMs / Math.max(1, result.maxAvgMs)) * 100))
                    : 0;
                const hostLabel =
                  hop.hosts.length === 0
                    ? "* * * (no reply)"
                    : hop.hosts
                        .map((x) => (x.hostname ? `${x.hostname} (${x.ip})` : x.ip))
                        .join(" · ");

                return (
                  <tr
                    key={`${result.vantageId}-${hop.ttl}`}
                    className={`${isBottleneck ? "is-bottleneck" : ""}${isUnanswered ? " is-loss" : ""}`}
                  >
                    <th scope="row" className="mono">
                      #{hop.ttl}
                    </th>
                    <td className="mono sl-hop-host" title={hostLabel}>
                      {hostLabel}
                    </td>
                    <td className={`mono${hop.lossPct > 0 ? " neg" : ""}`}>
                      {hop.lossPct.toFixed(hop.lossPct % 1 === 0 ? 0 : 1)}%
                    </td>
                    <td className="mono" style={{ color: "var(--accent-2)" }}>
                      {hop.lastMs !== null ? `${hop.lastMs} ms` : "—"}
                    </td>
                    <td className="mono">
                      {hop.avgMs !== null
                        ? `${hop.bestMs ?? "—"} / ${hop.avgMs} / ${hop.worstMs ?? "—"}`
                        : "—"}
                    </td>
                    <td className="mono">
                      {hop.jitterMs !== null ? `${hop.jitterMs} ms` : "—"}
                    </td>
                    <td className={`mono${isBottleneck ? " warn" : ""}`}>
                      {hop.deltaFromPrevMs !== null
                        ? `${hop.deltaFromPrevMs >= 0 ? "+" : ""}${hop.deltaFromPrevMs} ms`
                        : "—"}
                    </td>
                    <td className="sl-hop-bar-cell">
                      <div className="sl-hop-path-wrap">
                        <div className="sl-hop-bar-track">
                          <i
                            className={`sl-hop-bar-fill${isBottleneck ? " warn" : hop.lossPct > 0 ? " err" : ""}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <MiniHopSpark samples={hop.lastHistory} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ToolsView({
  devices,
  services,
  speedtest,
  vantages,
  gatewayIp,
  demoMode,
  checkingServices,
  pendingTraceTarget,
  onClearPendingTrace,
  onRunSpeedtest,
  onAddService,
  onEditService,
  onCheckServices,
  onManageVantages,
  onRunTrace,
}: {
  devices: readonly DeviceRecord[];
  services: readonly MonitoredService[];
  speedtest: SpeedtestState;
  vantages: readonly TraceVantage[];
  gatewayIp: string | null;
  demoMode: boolean;
  checkingServices: boolean;
  pendingTraceTarget: string | null;
  onClearPendingTrace: () => void;
  onRunSpeedtest: () => void;
  onAddService: () => void;
  onEditService: (svc: MonitoredService) => void;
  onCheckServices: () => void;
  onManageVantages: () => void;
  onRunTrace: (req: {
    target: string;
    protocol: "icmp" | "udp" | "tcp";
    cycles: number;
    vantageIds: string[];
  }) => Promise<TrippyTraceResult[] | null>;
}): React.JSX.Element {
  const [svcCat, setSvcCat] = useState<ServiceCategory | "all">("all");
  const [target, setTarget] = useState("1.1.1.1");
  const [protocol, setProtocol] = useState<"icmp" | "udp" | "tcp">("icmp");
  const [cycles, setCycles] = useState<number>(4);
  const [compareMode, setCompareMode] = useState(false);
  const [primaryVantage, setPrimaryVantage] = useState("local");
  const [secondaryVantage, setSecondaryVantage] = useState("");
  const [tracing, setTracing] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [traceResults, setTraceResults] = useState<TrippyTraceResult[]>([]);
  const traceInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<EventSource | null>(null);

  const stopLiveStream = () => {
    if (streamRef.current) {
      streamRef.current.close();
      streamRef.current = null;
    }
    setStreaming(false);
    setTraceResults((prev) =>
      prev.map((r) => (r.streaming ? { ...r, streaming: false } : r)),
    );
  };

  // Cleanup active SSE stream on unmount
  useEffect(() => () => {
    if (streamRef.current) {
      streamRef.current.close();
      streamRef.current = null;
    }
  }, []);

  // Keep selected vantages valid if list changes
  useEffect(() => {
    if (!vantages.some((v) => v.id === primaryVantage)) {
      setPrimaryVantage(vantages[0]?.id ?? "local");
    }
    if (secondaryVantage && !vantages.some((v) => v.id === secondaryVantage)) {
      setSecondaryVantage("");
    }
  }, [vantages, primaryVantage, secondaryVantage]);

  const startLiveStream = (overrideTarget?: string) => {
    const t = (overrideTarget ?? target).trim();
    if (!t) return;
    stopLiveStream();
    const ids = [primaryVantage];
    if (compareMode && secondaryVantage && secondaryVantage !== primaryVantage) {
      ids.push(secondaryVantage);
    }

    const qs = new URLSearchParams({
      target: t,
      protocol,
      vantages: ids.join(","),
      ...(demoMode ? { demo: "1" } : {}),
    });

    setStreaming(true);
    setTraceResults([]);
    const es = new EventSource(`/api/trace/stream?${qs.toString()}`);
    streamRef.current = es;

    es.addEventListener("trace", (ev) => {
      try {
        const incoming = JSON.parse((ev as MessageEvent).data) as TrippyTraceResult;
        setTraceResults((prev) => {
          const map = new Map(prev.map((r) => [r.vantageId, r]));
          map.set(incoming.vantageId, incoming);
          const ordered: TrippyTraceResult[] = [];
          for (const id of ids) {
            const hit = map.get(id);
            if (hit) ordered.push(hit);
          }
          for (const [id, r] of map.entries()) {
            if (!ids.includes(id)) ordered.push(r);
          }
          return ordered;
        });
      } catch {
        // ignore malformed frame
      }
    });

    es.addEventListener("ended", () => {
      stopLiveStream();
    });

    es.addEventListener("error", () => {
      stopLiveStream();
    });
  };

  const executeTraceSnapshot = async (overrideTarget?: string) => {
    const t = (overrideTarget ?? target).trim();
    if (!t) return;
    stopLiveStream();
    const ids = [primaryVantage];
    if (compareMode && secondaryVantage && secondaryVantage !== primaryVantage) {
      ids.push(secondaryVantage);
    }
    setTracing(true);
    try {
      const res = await onRunTrace({ target: t, protocol, cycles, vantageIds: ids });
      if (res) setTraceResults(res);
    } finally {
      setTracing(false);
    }
  };

  // Auto-start live stream when invoked from DeviceInspector TRACE button
  useEffect(() => {
    if (!pendingTraceTarget) return;
    setTarget(pendingTraceTarget);
    onClearPendingTrace();
    startLiveStream(pendingTraceTarget);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingTraceTarget]);

  const filteredServices = useMemo(() => {
    if (svcCat === "all") return services;
    return services.filter((s) => s.category === svcCat);
  }, [services, svcCat]);

  const upCount = useMemo(
    () => services.filter((s) => s.status === "up" || s.status === "degraded").length,
    [services],
  );

  const latest = speedtest.latest;
  const gradeClass = latest
    ? `g-${latest.bufferbloatGrade.replace("+", "p").toLowerCase()}`
    : "";

  return (
    <div className="sl-tools-grid">
      {/* ── 1. Cloudflare Speedtest Console ───────────────── */}
      <section className="sl-panel" aria-label="Cloudflare Speedtest Console">
        <div className="sl-panel-hd">
          <div>
            <div className="sl-panel-kicker">ON-DEMAND WAN BENCHMARK</div>
            <h2 className="sl-panel-title">
              Cloudflare Speedtest
              {latest?.serverLocation && (
                <span className="sl-mini-tag" style={{ marginLeft: 8 }}>
                  CF · {latest.serverLocation}
                </span>
              )}
            </h2>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {latest && (
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-muted)" }}>
                {fmtAge(latest.ts)}
              </span>
            )}
            <button
              type="button"
              className="sl-btn primary"
              onClick={onRunSpeedtest}
              disabled={speedtest.running || demoMode}
              title="Manual single-flight WAN speedtest (never runs on a timer)"
            >
              {speedtest.running
                ? `${speedtest.phase.toUpperCase()} ${speedtest.progressPct}%`
                : "RUN SPEEDTEST"}
            </button>
          </div>
        </div>

        {speedtest.running && (
          <div className="sl-spd-progress" aria-label={`Speedtest phase ${speedtest.phase}`}>
            <div className="sl-spd-bar">
              <i style={{ width: `${speedtest.progressPct}%` }} />
            </div>
            <span className="mono">
              {speedtest.phase.toUpperCase()} · {speedtest.progressPct}%
            </span>
          </div>
        )}

        {speedtest.lastError && (
          <div className="sl-hop-err" role="alert">
            Last run error: {speedtest.lastError}
          </div>
        )}

        <div className="sl-spd-kpis">
          <div className="sl-spd-card tone-bull">
            <span className="sl-wx-k">DOWNLOAD</span>
            <b>{latest ? latest.downloadMbps.toFixed(1) : "—"}</b>
            <small>Mbps</small>
          </div>
          <div className="sl-spd-card tone-pur">
            <span className="sl-wx-k">UPLOAD</span>
            <b>{latest ? latest.uploadMbps.toFixed(1) : "—"}</b>
            <small>Mbps</small>
          </div>
          <div className="sl-spd-card tone-cyan">
            <span className="sl-wx-k">IDLE RTT / JITTER</span>
            <b>{latest ? `${latest.idleLatencyMs}` : "—"}</b>
            <small>{latest ? `ms · ±${latest.idleJitterMs} ms` : "ms"}</small>
          </div>
          <div className="sl-spd-card">
            <span className="sl-wx-k">BUFFERBLOAT</span>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <span className={`sl-grade-lg ${gradeClass}`}>
                {latest ? latest.bufferbloatGrade : "—"}
              </span>
              <small style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontSize: 10 }}>
                {latest
                  ? `↓ ${latest.loadedDownLatencyMs ?? "—"} / ↑ ${latest.loadedUpLatencyMs ?? "—"} ms`
                  : "Loaded RTT"}
              </small>
            </div>
          </div>
        </div>

        <SpeedtestHistoryChart history={speedtest.history} />
      </section>

      {/* ── 2. Monitored Network Services Deck ────────────── */}
      <section className="sl-panel" aria-label="Monitored Network Services">
        <div className="sl-panel-hd">
          <div>
            <div className="sl-panel-kicker">
              LOCAL SQLITE REGISTRY · {upCount}/{services.length} ONLINE
            </div>
            <h2 className="sl-panel-title">Monitored Services</h2>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <div className="sl-chips">
              {CATEGORY_OPTIONS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`sl-chip${svcCat === id ? " active" : ""}`}
                  onClick={() => setSvcCat(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            {!demoMode && (
              <>
                <button
                  type="button"
                  className="sl-btn"
                  onClick={onCheckServices}
                  disabled={checkingServices || services.length === 0}
                >
                  {checkingServices ? "CHECKING…" : "CHECK ALL"}
                </button>
                <button
                  type="button"
                  className="sl-btn primary"
                  onClick={onAddService}
                >
                  + ADD SERVICE
                </button>
              </>
            )}
          </div>
        </div>

        {filteredServices.length === 0 ? (
          <div className="sl-empty" style={{ padding: 18 }}>
            {services.length === 0
              ? "No monitored services yet. Click + ADD SERVICE to track your web apps, media stack, or internal APIs privately in data/aethermesh.db."
              : "No services match the selected category."}
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="Monitored services table"
            className="sl-table-wrap"
          >
            <table className="sl-data-table sl-svc-table">
              <thead>
                <tr>
                  <th>SERVICE</th>
                  <th>CATEGORY</th>
                  <th>HOST</th>
                  <th>STATUS</th>
                  <th>LATENCY</th>
                  <th>TREND</th>
                  <th>UPTIME</th>
                  <th>ACTION</th>
                </tr>
              </thead>
              <tbody>
                {filteredServices.map((svc) => {
                  const statusTone =
                    svc.status === "up"
                      ? "ok"
                      : svc.status === "degraded"
                        ? "warn"
                        : svc.status === "down"
                          ? "err"
                          : "muted";
                  return (
                    <tr key={svc.id}>
                      <th scope="row">
                        <a
                          href={svc.url}
                          target="_blank"
                          rel="noreferrer"
                          className="sl-svc-link"
                          title={svc.url}
                        >
                          <span>{svc.name}</span>
                          <span aria-hidden="true">↗</span>
                        </a>
                      </th>
                      <td>
                        <span className="sl-mini-tag">{svc.category.toUpperCase()}</span>
                      </td>
                      <td className="mono">{svc.deviceName || "—"}</td>
                      <td>
                        <span className={`sl-svc-pill is-${statusTone}`}>
                          <i />
                          {svc.status.toUpperCase()}
                          {svc.httpStatus ? ` · ${svc.httpStatus}` : ""}
                        </span>
                      </td>
                      <td className="mono">
                        {svc.latencyMs !== null ? `${svc.latencyMs} ms` : svc.lastError || "—"}
                      </td>
                      <td>
                        <MiniLatencySpark samples={svc.latencyHistory} />
                      </td>
                      <td className="mono">
                        {svc.uptimePct !== null ? `${svc.uptimePct}%` : "—"}
                      </td>
                      <td>
                        {!demoMode ? (
                          <button
                            type="button"
                            className="sl-btn"
                            style={{ height: 22, padding: "0 7px", fontSize: 9 }}
                            onClick={() => onEditService(svc)}
                          >
                            EDIT
                          </button>
                        ) : (
                          <span style={{ color: "var(--dim)", fontSize: 9 }}>MASKED</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ── 3. Multi-Vantage Trippy Traceroute Console ────── */}
      <section className="sl-panel" aria-label="Trippy Multi-Vantage Traceroute">
        <div className="sl-panel-hd">
          <div>
            <div className="sl-panel-kicker">
              TRIPPY JSON ENGINE · {vantages.length} VANTAGE{vantages.length === 1 ? "" : "S"}
            </div>
            <h2 className="sl-panel-title">Path Traceroute</h2>
          </div>
          {!demoMode && (
            <button type="button" className="sl-btn" onClick={onManageVantages}>
              VANTAGES ({vantages.length})
            </button>
          )}
        </div>

        <form
          className="sl-trip-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (streaming) stopLiveStream();
            else startLiveStream();
          }}
        >
          <div className="sl-trip-row">
            <div className="sl-field" style={{ flex: "1 1 220px" }}>
              <label htmlFor="sl-trip-target">Target Hostname / IP</label>
              <input
                ref={traceInputRef}
                id="sl-trip-target"
                name="target"
                className="sl-input"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="1.1.1.1 or peer IP"
                required
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>

            <div className="sl-field" style={{ flex: "0 0 auto" }}>
              <span className="sl-label-txt">Protocol</span>
              <div className="sl-seg" role="group" aria-label="Traceroute protocol">
                {(["icmp", "udp", "tcp"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={`sl-seg-btn${protocol === p ? " active" : ""}`}
                    onClick={() => setProtocol(p)}
                    style={{ fontSize: 10, padding: "5px 9px" }}
                  >
                    {p.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="sl-field" style={{ flex: "0 0 auto" }}>
              <label htmlFor="sl-trip-cycles">Cycles</label>
              <select
                id="sl-trip-cycles"
                className="sl-select"
                value={cycles}
                onChange={(e) => setCycles(Number(e.target.value))}
                style={{ width: 68 }}
              >
                <option value={2}>2x</option>
                <option value={4}>4x</option>
                <option value={6}>6x</option>
              </select>
            </div>

            <button
              type="submit"
              className={`sl-btn${streaming ? " is-streaming" : " primary"}`}
              disabled={tracing}
              style={{ alignSelf: "flex-end", height: 32 }}
            >
              {streaming ? "■ STOP STREAM" : "● LIVE TRACE"}
            </button>
            <button
              type="button"
              className="sl-btn"
              disabled={tracing}
              onClick={() => void executeTraceSnapshot()}
              style={{ alignSelf: "flex-end", height: 32 }}
              title="Run a finite multi-cycle JSON snapshot trace"
            >
              {tracing ? "TRACING…" : "SNAPSHOT"}
            </button>
          </div>

          <div className="sl-trip-picks">
            <span className="sl-wx-k">QUICK:</span>
            {["1.1.1.1", "8.8.8.8", ...(gatewayIp ? [gatewayIp] : [])].map((q) => (
              <button
                key={q}
                type="button"
                className="sl-chip"
                onClick={() => setTarget(q)}
              >
                {q === gatewayIp ? `Gateway (${q})` : q}
              </button>
            ))}
            <select
              className="sl-select"
              aria-label="Pick a device as trace target"
              style={{ width: "auto", maxWidth: 220, padding: "3px 7px", fontSize: 10 }}
              value=""
              onChange={(e) => {
                if (e.target.value) setTarget(e.target.value);
              }}
            >
              <option value="">From device…</option>
              {devices
                .filter((d) => !d.hidden && !d.isSelf && (d.tailscaleIp || d.lanIp))
                .map((d) => (
                  <option key={d.id} value={d.tailscaleIp || d.lanIp || ""}>
                    {d.name} ({d.tailscaleIp || d.lanIp})
                  </option>
                ))}
            </select>
          </div>

          <div className="sl-trip-vantages">
            <span className="sl-wx-k">FROM:</span>
            <div className="sl-chips">
              {vantages.map((v) => {
                const isPrimary = primaryVantage === v.id;
                const isSecondary = compareMode && secondaryVantage === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    className={`sl-chip${isPrimary ? " active" : isSecondary ? " active-alt" : ""}`}
                    onClick={() => {
                      if (compareMode && !isPrimary && primaryVantage !== v.id) {
                        setSecondaryVantage(isSecondary ? "" : v.id);
                      } else {
                        setPrimaryVantage(v.id);
                      }
                    }}
                  >
                    {v.label} {v.kind === "local" ? "(LOCAL)" : "(SSH)"}
                    {isPrimary ? " · A" : isSecondary ? " · B" : ""}
                  </button>
                );
              })}
            </div>
            {vantages.length > 1 && (
              <button
                type="button"
                className={`sl-chip${compareMode ? " active" : ""}`}
                onClick={() => {
                  const next = !compareMode;
                  setCompareMode(next);
                  if (next && !secondaryVantage) {
                    const other = vantages.find((v) => v.id !== primaryVantage);
                    if (other) setSecondaryVantage(other.id);
                  }
                }}
                style={{ marginLeft: "auto" }}
              >
                {compareMode ? "COMPARE: ON (A vs B)" : "COMPARE 2 VANTAGES"}
              </button>
            )}
          </div>
        </form>

        {traceResults.length === 0 ? (
          <div className="sl-empty" style={{ padding: 18 }}>
            {streaming
              ? "Opening live Trippy stream — waiting for first hop round…"
              : <>Enter a target and click <strong>● LIVE TRACE</strong> for real-time hop updates, jitter, packet loss, and bottleneck tracking via Trippy.</>}
          </div>
        ) : (
          <div className={`sl-hop-grid${traceResults.length > 1 ? " is-compare" : ""}`}>
            {traceResults.map((res) => (
              <HopLadderCard key={res.vantageId} result={res} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
