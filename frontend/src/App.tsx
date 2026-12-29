import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AetherMeshSnapshot,
  DeviceOverridePatch,
  DeviceRecord,
  RouterConfigInput,
} from "../../shared/types.ts";
import { AtlasView } from "./components/AtlasView.tsx";
import { DeviceDeck, type DeckGroupBy } from "./components/DeviceDeck.tsx";
import { DeviceInspector } from "./components/DeviceInspector.tsx";
import type { HudRoleFilter } from "./components/HorizonCanvas.tsx";
import { MeshScopeHero } from "./components/MeshScopeHero.tsx";
import { MobileBottomBar } from "./components/MobileBottomBar.tsx";
import { NetworkHorizonHud } from "./components/NetworkHorizonHud.tsx";
import { RfBandBar, type RfQuickFilter } from "./components/RfBandBar.tsx";
import { RouterLinkModal } from "./components/RouterLinkModal.tsx";
import { ServiceLaunchpad } from "./components/ServiceLaunchpad.tsx";
import { TopBar, type ViewMode } from "./components/TopBar.tsx";
import { WeatherStrip } from "./components/WeatherStrip.tsx";
import {
  clearRouterConfig,
  fetchSnapshot,
  mergeDevicesApi,
  pingDevice,
  resetAtlasLayoutApi,
  saveDeviceOverride,
  saveRouterConfig,
  triggerLanScan,
  trustAllDevices,
  unlinkDeviceApi,
} from "./lib/api.ts";
import { setTheme, theme, type ThemeId } from "./theme.ts";

type ConnFilter = "all" | "online" | "tailnet" | "lan" | "wired" | "wifi";

export default function App(): React.JSX.Element {
  const initialDemo = useMemo(() => {
    const p = new URLSearchParams(window.location.search);
    return p.get("demo") === "1" || p.get("demo") === "true";
  }, []);

  const [snapshot, setSnapshot] = useState<AetherMeshSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [demoMode, setDemoMode] = useState(initialDemo);
  const [themeId, setThemeId] = useState<ThemeId>(() => theme().id);
  const [viewMode, setViewMode] = useState<ViewMode>("deck");
  const [roleFilter, setRoleFilter] = useState<HudRoleFilter>("all");
  const [connFilter, setConnFilter] = useState<ConnFilter>("all");
  const [rfFilter, setRfFilter] = useState<RfQuickFilter>(null);
  const [groupBy, setGroupBy] = useState<DeckGroupBy>("role");
  const [showHidden, setShowHidden] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pulseDeviceId, setPulseDeviceId] = useState<string | null>(null);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [routerModalOpen, setRouterModalOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  // Connect live SSE stream (automatically restarts when ?demo=1 toggles)
  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;

    fetchSnapshot(demoMode)
      .then((snap) => {
        if (!closed) setSnapshot(snap);
      })
      .catch(() => {
        // SSE will retry
      });

    const connect = () => {
      if (closed) return;
      es = new EventSource(`/api/stream${demoMode ? "?demo=1" : ""}`);
      es.addEventListener("open", () => {
        if (!closed) setConnected(true);
      });
      es.addEventListener("snapshot", (ev) => {
        if (closed) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as AetherMeshSnapshot;
          setSnapshot(data);
          setConnected(true);
        } catch {
          // ignore malformed event
        }
      });
      es.addEventListener("error", () => {
        if (!closed) setConnected(false);
      });
    };
    connect();

    return () => {
      closed = true;
      es?.close();
    };
  }, [demoMode]);

  const handleToggleTheme = useCallback(() => {
    const next: ThemeId = themeId === "abn" ? "cyberpunk" : "abn";
    setTheme(next);
    setThemeId(next);
  }, [themeId]);

  const handleToggleDemo = useCallback(() => {
    setDemoMode((prev) => {
      const next = !prev;
      const url = new URL(window.location.href);
      if (next) url.searchParams.set("demo", "1");
      else url.searchParams.delete("demo");
      window.history.replaceState({}, "", url.toString());
      showToast(next ? "Privacy mask enabled" : "Live telemetry visible");
      return next;
    });
  }, [showToast]);

  const handleScan = useCallback(async () => {
    setScanningLocal(true);
    try {
      const res = await triggerLanScan(demoMode);
      setSnapshot(res.snapshot);
      if (res.ran) {
        showToast("LAN sweep complete");
      } else {
        showToast(`Scan cooling down (${Math.ceil(res.cooldownRemainingMs / 1000)}s)`);
      }
    } catch {
      showToast("LAN scan failed");
    } finally {
      setScanningLocal(false);
    }
  }, [demoMode, showToast]);

  const handleSaveOverride = useCallback(
    async (deviceId: string, patch: DeviceOverridePatch) => {
      const res = await saveDeviceOverride(deviceId, patch, demoMode);
      setSnapshot(res.snapshot);
    },
    [demoMode],
  );

  const handlePingSuccess = useCallback((deviceId: string) => {
    setPulseDeviceId(deviceId);
    window.setTimeout(() => {
      setPulseDeviceId((cur) => (cur === deviceId ? null : cur));
    }, 3500);
  }, []);

  const handleQuickPing = useCallback(
    async (device: DeviceRecord) => {
      try {
        const res = await pingDevice(device.id);
        if (res.ok) {
          handlePingSuccess(device.id);
          showToast(`${device.name}: ${res.avgMs !== null ? `${res.avgMs} ms` : "ok"}`);
        } else {
          showToast(`${device.name}: ${res.error || "unreachable"}`);
        }
      } catch {
        showToast(`Ping failed for ${device.name}`);
      }
    },
    [handlePingSuccess, showToast],
  );

  const handleConnectRouter = useCallback(
    async (input: RouterConfigInput): Promise<{ ok: boolean; error?: string }> => {
      const res = await saveRouterConfig(input, demoMode);
      setSnapshot(res.snapshot);
      if (res.ok) {
        showToast(`Connected to ${res.status.model ?? "ASUS Router"} (${res.status.clientCount} clients)`);
        setRouterModalOpen(false);
      }
      return { ok: res.ok, error: res.error };
    },
    [demoMode, showToast],
  );

  const handleDisconnectRouter = useCallback(async () => {
    const res = await clearRouterConfig(demoMode);
    setSnapshot(res.snapshot);
    showToast("Router link disconnected");
    setRouterModalOpen(false);
  }, [demoMode, showToast]);

  const handleTrustAll = useCallback(async () => {
    try {
      const res = await trustAllDevices(demoMode);
      setSnapshot(res.snapshot);
      showToast(`Watchtower trusted ${res.count} devices`);
    } catch {
      showToast("Failed to save watchtower baseline");
    }
  }, [demoMode, showToast]);

  const handleMergeDevices = useCallback(
    async (sourceId: string, targetId: string) => {
      try {
        const res = await mergeDevicesApi(sourceId, targetId, demoMode);
        setSnapshot(res.snapshot);
        setSelectedId(targetId);
        const dst = res.snapshot.devices.find((d) => d.id === targetId);
        showToast(`Merged into ${dst?.name ?? targetId}`);
      } catch {
        showToast("Failed to merge nodes");
      }
    },
    [demoMode, showToast],
  );

  const handleUnlinkDevice = useCallback(
    async (deviceId: string) => {
      try {
        const res = await unlinkDeviceApi(deviceId, demoMode);
        setSnapshot(res.snapshot);
        showToast("Unlinked duplicate identity");
      } catch {
        showToast("Failed to unlink node");
      }
    },
    [demoMode, showToast],
  );

  const handleSaveAtlasPosition = useCallback(
    async (deviceId: string, x: number, y: number) => {
      try {
        const res = await saveDeviceOverride(deviceId, { atlasX: x, atlasY: y }, demoMode);
        setSnapshot(res.snapshot);
      } catch {
        showToast("Failed to save node position");
      }
    },
    [demoMode, showToast],
  );

  const handleResetAtlasLayout = useCallback(async () => {
    try {
      const res = await resetAtlasLayoutApi(demoMode);
      setSnapshot(res.snapshot);
      showToast("Atlas layout reset to auto-orbit");
    } catch {
      showToast("Failed to reset Atlas layout");
    }
  }, [demoMode, showToast]);

  const allDevices = snapshot?.devices ?? [];
  const gatewayDevice = useMemo(() => {
    if (!snapshot) return null;
    return (
      allDevices.find((d) => d.id === snapshot.gatewayId) ??
      allDevices.find((d) => d.isGateway) ??
      null
    );
  }, [snapshot, allDevices]);

  const hiddenCount = useMemo(
    () => allDevices.filter((d) => d.hidden).length,
    [allDevices],
  );

  const filteredDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allDevices.filter((d) => {
      if (!showHidden && d.hidden) return false;
      if (roleFilter === "tailnet") {
        if (!d.sources.includes("tailscale")) return false;
      } else if (roleFilter !== "all" && d.role !== roleFilter) {
        return false;
      }
      if (connFilter === "online" && !d.online) return false;
      if (connFilter === "tailnet" && !d.sources.includes("tailscale")) return false;
      if (connFilter === "lan" && !d.sources.includes("lan")) return false;
      if (connFilter === "wired" && d.linkMedium !== "wired") return false;
      if (connFilter === "wifi" && d.linkMedium !== "wifi") return false;
      if (rfFilter === "wired" && d.linkMedium !== "wired") return false;
      if (rfFilter === "5g" && !(d.linkMedium === "wifi" && d.wifiBand === "5G")) return false;
      if (rfFilter === "5g2" && !(d.linkMedium === "wifi" && (d.wifiBand === "5G-2" || d.wifiBand === "6G"))) return false;
      if (rfFilter === "24g" && !(d.linkMedium === "wifi" && d.wifiBand === "2.4G")) return false;
      if (rfFilter === "weak" && !(d.online && d.rssiDbm !== null && d.rssiDbm <= -74)) return false;
      if (rfFilter === "untrusted" && (d.isSelf || d.isGateway || d.trusted)) return false;
      if (q) {
        const hay = [
          d.name,
          d.hostname ?? "",
          d.alias ?? "",
          d.vendor ?? "",
          d.os ?? "",
          d.lanIp ?? "",
          d.tailscaleIp ?? "",
          d.dnsName ?? "",
          d.mac ?? "",
          d.location ?? "",
          d.role,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allDevices, showHidden, roleFilter, connFilter, rfFilter, search]);

  const selectedDevice: DeviceRecord | null = useMemo(
    () => (selectedId ? allDevices.find((d) => d.id === selectedId) ?? null : null),
    [selectedId, allDevices],
  );

  const scanning = scanningLocal || Boolean(snapshot?.scanning);

  return (
    <div className={`sl-shell${viewMode === "atlas" ? " is-atlas" : ""}`}>
      <TopBar
        tailnetName={snapshot?.tailnetName ?? null}
        lanCidr={snapshot?.lanCidr ?? null}
        connected={connected}
        viewMode={viewMode}
        onChangeView={setViewMode}
        themeId={themeId}
        onToggleTheme={handleToggleTheme}
        demoMode={demoMode}
        onToggleDemo={handleToggleDemo}
        search={search}
        onSearchChange={setSearch}
        scanning={scanning}
        onScan={handleScan}
        routerConnected={Boolean(snapshot?.router?.connected)}
        routerModel={snapshot?.router?.model ?? null}
        onOpenRouter={() => setRouterModalOpen(true)}
      />

      {snapshot ? (
        viewMode === "atlas" ? (
          <AtlasView
            snapshot={snapshot}
            selectedDeviceId={selectedId}
            demoMode={demoMode}
            onSelectDevice={(d) => setSelectedId(d.id)}
            onSavePosition={handleSaveAtlasPosition}
            onResetLayout={handleResetAtlasLayout}
            onExitToDeck={() => setViewMode("deck")}
          />
        ) : (
          <>
            <NetworkHorizonHud
              devices={allDevices}
              roleSummaries={snapshot.roleSummaries}
              activeRole={roleFilter}
              onSelectRole={setRoleFilter}
              pulseDeviceId={pulseDeviceId}
            />

            <WeatherStrip weather={snapshot.weather} router={snapshot.router} />

            <MeshScopeHero
              host={snapshot.host}
              gateway={gatewayDevice}
              gatewayIp={snapshot.gatewayIp}
              router={snapshot.router}
              devices={allDevices}
              alerts={snapshot.alerts}
              viewMode={viewMode}
              selectedDeviceId={selectedId}
              onSelectDevice={(d) => setSelectedId(d.id)}
              onOpenAtlas={() => setViewMode("atlas")}
            />

            <ServiceLaunchpad devices={allDevices} />

            <RfBandBar
              devices={allDevices}
              activeFilter={rfFilter}
              onToggleFilter={setRfFilter}
              onTrustAll={handleTrustAll}
              demoMode={demoMode}
            />

            <div className="sl-filter-bar">
              <div className="sl-chips" role="group" aria-label="Connectivity filters">
                {(
                  [
                    ["all", "ALL"],
                    ["online", "ONLINE"],
                    ["tailnet", "TAILNET"],
                    ["lan", "HOME LAN"],
                    ["wired", "WIRED"],
                    ["wifi", "WI-FI"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`sl-chip${connFilter === id ? " active" : ""}`}
                    onClick={() => setConnFilter(id)}
                  >
                    {label}
                  </button>
                ))}
                {roleFilter !== "all" && (
                  <button
                    type="button"
                    className="sl-chip active"
                    onClick={() => setRoleFilter("all")}
                  >
                    ROLE: {roleFilter.toUpperCase()} ✕
                  </button>
                )}
              </div>

              <div className="sl-chips">
                <div className="sl-seg" role="group" aria-label="Group devices by">
                  {(
                    [
                      ["role", "ROLE"],
                      ["mesh", "MESH"],
                      ["band", "BAND"],
                      ["signal", "SIGNAL"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`sl-seg-btn${groupBy === id ? " active" : ""}`}
                      style={{ fontSize: 10, padding: "3px 8px" }}
                      onClick={() => setGroupBy(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    className={`sl-chip${showHidden ? " active" : ""}`}
                    onClick={() => setShowHidden((v) => !v)}
                  >
                    {showHidden ? "HIDE" : "SHOW"} HIDDEN ({hiddenCount})
                  </button>
                )}
                <button
                  type="button"
                  className="sl-chip"
                  onClick={handleToggleTheme}
                >
                  THEME: {themeId === "abn" ? "ABN" : "CYBER"}
                </button>
              </div>
            </div>

            <DeviceDeck
              devices={filteredDevices}
              selectedDeviceId={selectedId}
              demoMode={demoMode}
              groupBy={groupBy}
              onSelectDevice={(d) => setSelectedId(d.id)}
              onQuickPing={handleQuickPing}
            />
          </>
        )
      ) : (
        <div className="sl-empty" style={{ marginTop: 32 }}>
          Connecting to AetherMesh telemetry core…
        </div>
      )}

      <DeviceInspector
        device={selectedDevice}
        allDevices={allDevices}
        demoMode={demoMode}
        onClose={() => setSelectedId(null)}
        onSaveOverride={handleSaveOverride}
        onMergeDevices={handleMergeDevices}
        onUnlinkDevice={handleUnlinkDevice}
        onToast={showToast}
        onPingSuccess={handlePingSuccess}
      />

      {snapshot && (
        <RouterLinkModal
          open={routerModalOpen}
          status={snapshot.router}
          gatewayIp={snapshot.gatewayIp}
          demoMode={demoMode}
          onClose={() => setRouterModalOpen(false)}
          onConnect={handleConnectRouter}
          onDisconnect={handleDisconnectRouter}
        />
      )}

      <MobileBottomBar
        viewMode={viewMode}
        onChangeView={setViewMode}
        onScan={handleScan}
        scanning={scanning}
        onToggleMask={handleToggleDemo}
        demoMode={demoMode}
      />

      {toast && (
        <div className="sl-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
