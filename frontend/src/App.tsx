import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AetherMeshSnapshot,
  DeviceOverridePatch,
  DeviceRecord,
  MonitoredService,
  MonitoredServiceInput,
  RouterConfigInput,
  TraceVantageInput,
  TrippyTraceRequest,
  TrippyTraceResult,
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
import { ServiceModal } from "./components/ServiceModal.tsx";
import { ToolsView } from "./components/ToolsView.tsx";
import { TopBar, type ViewMode } from "./components/TopBar.tsx";
import { VantageModal } from "./components/VantageModal.tsx";
import { WeatherStrip } from "./components/WeatherStrip.tsx";
import {
  checkServicesApi,
  clearRouterConfig,
  createServiceApi,
  createVantageApi,
  deleteServiceApi,
  deleteVantageApi,
  fetchSnapshot,
  mergeDevicesApi,
  pingDevice,
  resetAtlasLayoutApi,
  runSpeedtestApi,
  runTraceApi,
  saveDeviceOverride,
  saveRouterConfig,
  testVantageApi,
  triggerLanScan,
  trustAllDevices,
  unlinkDeviceApi,
  updateServiceApi,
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
  const [serviceModalOpen, setServiceModalOpen] = useState(false);
  const [editingService, setEditingService] = useState<MonitoredService | null>(null);
  const [checkingServices, setCheckingServices] = useState(false);
  const [vantageModalOpen, setVantageModalOpen] = useState(false);
  const [pendingTraceTarget, setPendingTraceTarget] = useState<string | null>(null);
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

  const handleSaveService = useCallback(
    async (
      input: MonitoredServiceInput,
      existingId?: string,
    ): Promise<{ ok: boolean; error?: string }> => {
      const res = existingId
        ? await updateServiceApi(existingId, input, demoMode)
        : await createServiceApi(input, demoMode);
      if (res.ok && res.snapshot) {
        setSnapshot(res.snapshot);
        showToast(existingId ? `Updated ${input.name}` : `Monitoring ${input.name}`);
      }
      return { ok: res.ok, error: res.error };
    },
    [demoMode, showToast],
  );

  const handleDeleteService = useCallback(
    async (id: string) => {
      try {
        const res = await deleteServiceApi(id, demoMode);
        setSnapshot(res.snapshot);
        showToast("Removed monitored service");
      } catch {
        showToast("Failed to delete service");
      }
    },
    [demoMode, showToast],
  );

  const handleCheckServices = useCallback(async () => {
    setCheckingServices(true);
    try {
      const res = await checkServicesApi(demoMode);
      setSnapshot(res.snapshot);
      showToast("Service health checks complete");
    } catch {
      showToast("Failed to check services");
    } finally {
      setCheckingServices(false);
    }
  }, [demoMode, showToast]);

  const handleMonitorFromInspector = useCallback(
    async (input: MonitoredServiceInput) => {
      const res = await createServiceApi(input, demoMode);
      if (res.ok && res.snapshot) {
        setSnapshot(res.snapshot);
        showToast(`Monitoring ${input.name}`);
      } else {
        showToast(res.error || "Failed to add service");
      }
    },
    [demoMode, showToast],
  );

  const handleRunSpeedtest = useCallback(async () => {
    try {
      const res = await runSpeedtestApi();
      if (!res.ok) {
        showToast(res.error || "Speedtest unavailable");
        return;
      }
      if (res.started) showToast("Cloudflare speedtest started");
    } catch {
      showToast("Failed to start speedtest");
    }
  }, [showToast]);

  const handleAddVantage = useCallback(
    async (input: TraceVantageInput): Promise<{ ok: boolean; error?: string }> => {
      const res = await createVantageApi(input, demoMode);
      if (res.ok && res.snapshot) {
        setSnapshot(res.snapshot);
        showToast(`Added vantage ${input.label}`);
      }
      return { ok: res.ok, error: res.error };
    },
    [demoMode, showToast],
  );

  const handleDeleteVantage = useCallback(
    async (id: string) => {
      try {
        const res = await deleteVantageApi(id, demoMode);
        setSnapshot(res.snapshot);
        showToast("Removed vantage host");
      } catch {
        showToast("Failed to delete vantage");
      }
    },
    [demoMode, showToast],
  );

  const handleTestVantage = useCallback(async (id: string) => {
    return testVantageApi(id);
  }, []);

  const handleRunTrace = useCallback(
    async (req: TrippyTraceRequest): Promise<TrippyTraceResult[] | null> => {
      try {
        const res = await runTraceApi(req, demoMode);
        if (!res.ok || !res.results) {
          showToast(res.error || "Trace failed");
          return null;
        }
        return res.results;
      } catch {
        showToast("Trace request failed");
        return null;
      }
    },
    [demoMode, showToast],
  );

  const handleTraceFromInspector = useCallback((target: string) => {
    setSelectedId(null);
    setViewMode("tools");
    setPendingTraceTarget(target);
  }, []);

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
        ) : viewMode === "tools" ? (
          <ToolsView
            devices={allDevices}
            services={snapshot.services}
            speedtest={snapshot.speedtest}
            vantages={snapshot.traceVantages}
            gatewayIp={snapshot.gatewayIp}
            demoMode={demoMode}
            checkingServices={checkingServices}
            pendingTraceTarget={pendingTraceTarget}
            onClearPendingTrace={() => setPendingTraceTarget(null)}
            onRunSpeedtest={handleRunSpeedtest}
            onAddService={() => {
              setEditingService(null);
              setServiceModalOpen(true);
            }}
            onEditService={(svc) => {
              setEditingService(svc);
              setServiceModalOpen(true);
            }}
            onCheckServices={handleCheckServices}
            onManageVantages={() => setVantageModalOpen(true)}
            onRunTrace={handleRunTrace}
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

            <WeatherStrip
              weather={snapshot.weather}
              router={snapshot.router}
              speedtest={snapshot.speedtest}
              onOpenSpeedtest={() => setViewMode("tools")}
            />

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

            <ServiceLaunchpad
              services={snapshot.services}
              devices={allDevices}
              demoMode={demoMode}
              checking={checkingServices}
              onAddService={() => {
                setEditingService(null);
                setServiceModalOpen(true);
              }}
              onEditService={(svc) => {
                setEditingService(svc);
                setServiceModalOpen(true);
              }}
              onCheckNow={handleCheckServices}
            />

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
        onTraceDevice={handleTraceFromInspector}
        onMonitorService={handleMonitorFromInspector}
        onToast={showToast}
        onPingSuccess={handlePingSuccess}
      />

      {snapshot && (
        <>
          <RouterLinkModal
            open={routerModalOpen}
            status={snapshot.router}
            gatewayIp={snapshot.gatewayIp}
            demoMode={demoMode}
            onClose={() => setRouterModalOpen(false)}
            onConnect={handleConnectRouter}
            onDisconnect={handleDisconnectRouter}
          />
          <ServiceModal
            open={serviceModalOpen}
            editing={editingService}
            devices={allDevices}
            onClose={() => {
              setServiceModalOpen(false);
              setEditingService(null);
            }}
            onSave={handleSaveService}
            onDelete={handleDeleteService}
          />
          <VantageModal
            open={vantageModalOpen}
            vantages={snapshot.traceVantages}
            onClose={() => setVantageModalOpen(false)}
            onAdd={handleAddVantage}
            onDelete={handleDeleteVantage}
            onTest={handleTestVantage}
          />
        </>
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
