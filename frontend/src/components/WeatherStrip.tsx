import React from "react";
import type { RouterStatus, SpeedtestState, WeatherTelemetry } from "../../../shared/types.ts";
import { fmtJitter, fmtRate, fmtRtt, latencyTone } from "../lib/format.ts";

const WeatherSpark = React.memo(function WeatherSpark({
  gateway,
  isp,
  tailnet,
}: {
  gateway: readonly number[];
  isp: readonly number[];
  tailnet: readonly number[];
}): React.JSX.Element {
  const W = 200;
  const H = 26;
  const all = [...gateway, ...isp, ...tailnet].filter((v) => Number.isFinite(v));
  const maxVal = Math.max(10, ...all);

  const toPath = (arr: readonly number[]) => {
    if (arr.length === 0) return "";
    if (arr.length === 1) {
      const y = H - 3 - (arr[0] / maxVal) * (H - 6);
      return `M0,${y.toFixed(1)} L${W},${y.toFixed(1)}`;
    }
    return arr
      .map((v, i) => {
        const x = (i / (arr.length - 1)) * W;
        const y = H - 3 - (v / maxVal) * (H - 6);
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  return (
    <svg
      className="sl-wx-svg"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      aria-label="3-layer latency weather trace"
    >
      <line x1={0} y1={H - 2} x2={W} y2={H - 2} stroke="var(--line)" strokeWidth={0.8} />
      <line
        x1={0}
        y1={H * 0.5}
        x2={W}
        y2={H * 0.5}
        stroke="var(--line)"
        strokeDasharray="2 3"
        strokeWidth={0.7}
      />
      {tailnet.length > 0 && (
        <path
          d={toPath(tailnet)}
          fill="none"
          stroke="var(--accent-1)"
          strokeWidth={1.3}
          opacity={0.85}
        />
      )}
      {isp.length > 0 && (
        <path
          d={toPath(isp)}
          fill="none"
          stroke="var(--bull)"
          strokeWidth={1.5}
          opacity={0.95}
        />
      )}
      {gateway.length > 0 && (
        <path
          d={toPath(gateway)}
          fill="none"
          stroke="var(--accent-2)"
          strokeWidth={1.4}
          opacity={0.95}
        />
      )}
    </svg>
  );
});

export const WeatherStrip = React.memo(function WeatherStrip({
  weather,
  router,
  speedtest,
  onOpenSpeedtest,
}: {
  weather: WeatherTelemetry;
  router: RouterStatus;
  speedtest: SpeedtestState;
  onOpenSpeedtest: () => void;
}): React.JSX.Element {
  const gwTone = latencyTone(weather.gatewayRttMs);
  const ispTone = latencyTone(weather.ispRttMs);
  const tsTone = latencyTone(weather.tailnetAvgRttMs);
  const slots = weather.ispAvailability.slice(-24);
  const pad = Math.max(0, 24 - slots.length);
  const latestSpd = speedtest.latest;

  return (
    <section className="sl-wx-strip" aria-label="ISP and Mesh Weather">
      <div className="sl-wx-hop tone-cyan">
        <span className="sl-wx-k">GATEWAY</span>
        <b className={`tone-${gwTone}`}>{fmtRtt(weather.gatewayRttMs)}</b>
      </div>

      <span className="sl-wx-arrow" aria-hidden="true">→</span>

      <div className="sl-wx-hop tone-bull">
        <span className="sl-wx-k">ISP · {weather.ispTarget}</span>
        <b className={`tone-${ispTone}`}>
          {fmtRtt(weather.ispRttMs)}
          {weather.ispJitterMs !== null && (
            <small>{fmtJitter(weather.ispJitterMs)}</small>
          )}
        </b>
      </div>

      <span className="sl-wx-arrow" aria-hidden="true">→</span>

      <div className="sl-wx-hop tone-pur">
        <span className="sl-wx-k">TAILNET AVG</span>
        <b className={`tone-${tsTone}`}>{fmtRtt(weather.tailnetAvgRttMs)}</b>
      </div>

      <WeatherSpark
        gateway={weather.gatewayHistory}
        isp={weather.ispHistory}
        tailnet={weather.tailnetHistory}
      />

      <div className="sl-wx-stability" title={`ISP stability: ${weather.ispUptimePct ?? 0}% (loss ${weather.ispLossPct ?? 0}%)`}>
        <span className="sl-wx-k">ISP STABILITY</span>
        <div className="sl-wx-bars">
          {Array.from({ length: pad }).map((_, i) => (
            <i key={`p-${i}`} className="empty" />
          ))}
          {slots.map((v, i) => (
            <i key={`s-${i}`} className={v === 1 ? "up" : "down"} />
          ))}
        </div>
      </div>

      {router.connected && (
        <div className="sl-wx-wan">
          <span className="sl-wx-k">{router.model ?? "ROUTER"} WAN</span>
          <b>
            <span className="rx">↓ {fmtRate(router.wanRxBps)}</span>
            <span className="tx">↑ {fmtRate(router.wanTxBps)}</span>
          </b>
        </div>
      )}

      <button
        type="button"
        className={`sl-wx-speed${speedtest.running ? " is-running" : ""}`}
        onClick={onOpenSpeedtest}
        title="Open Cloudflare Speedtest & Network Tools"
      >
        <span className="sl-wx-k">SPEEDTEST</span>
        {speedtest.running ? (
          <b>TESTING… {speedtest.progressPct}%</b>
        ) : latestSpd ? (
          <b>
            <span className="rx">↓ {latestSpd.downloadMbps}</span>
            <span className="sep">/</span>
            <span className="tx">↑ {latestSpd.uploadMbps}</span>
            <span className="unit">Mbps</span>
            <span className={`sl-grade g-${latestSpd.bufferbloatGrade.replace("+", "p").toLowerCase()}`}>
              {latestSpd.bufferbloatGrade}
            </span>
          </b>
        ) : (
          <b>RUN TEST ▸</b>
        )}
      </button>
    </section>
  );
});
