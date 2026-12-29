import React from "react";
import type { ThemeId } from "../theme.ts";

export type ViewMode = "deck" | "atlas" | "tools";

export const TopBar = React.memo(function TopBar({
  tailnetName,
  lanCidr,
  connected,
  viewMode,
  onChangeView,
  themeId,
  onToggleTheme,
  demoMode,
  onToggleDemo,
  search,
  onSearchChange,
  scanning,
  onScan,
  routerConnected,
  routerModel,
  onOpenRouter,
}: {
  tailnetName: string | null;
  lanCidr: string | null;
  connected: boolean;
  viewMode: ViewMode;
  onChangeView: (v: ViewMode) => void;
  themeId: ThemeId;
  onToggleTheme: () => void;
  demoMode: boolean;
  onToggleDemo: () => void;
  search: string;
  onSearchChange: (v: string) => void;
  scanning: boolean;
  onScan: () => void;
  routerConnected: boolean;
  routerModel: string | null;
  onOpenRouter: () => void;
}): React.JSX.Element {
  return (
    <header className="sl-topbar">
      <div className="sl-brand">
        <div className="sl-mark" aria-hidden="true">
          <i className="b1" />
          <i className="b2" />
          <i className="b3" />
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="sl-word">
            AETHER<span>MESH</span>
          </div>
          <div className="sl-sub">
            {tailnetName ? `${tailnetName}` : "LOCAL MESH"}
            {lanCidr ? ` · ${lanCidr}` : ""}
          </div>
        </div>
      </div>

      <div className="sl-top-center">
        <div className="sl-seg" role="tablist" aria-label="Primary view">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "deck"}
            className={`sl-seg-btn${viewMode === "deck" ? " active" : ""}`}
            onClick={() => onChangeView("deck")}
          >
            DECK
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "atlas"}
            className={`sl-seg-btn${viewMode === "atlas" ? " active" : ""}`}
            onClick={() => onChangeView("atlas")}
          >
            ATLAS
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "tools"}
            className={`sl-seg-btn${viewMode === "tools" ? " active" : ""}`}
            onClick={() => onChangeView("tools")}
          >
            TOOLS
          </button>
        </div>

        <button
          type="button"
          className="sl-btn"
          onClick={onToggleTheme}
          title="Switch ABN / Cyberpunk theme"
        >
          {themeId === "abn" ? "ABN" : "CYBER"}
        </button>

        <button
          type="button"
          className={`sl-btn${demoMode ? " active" : ""}`}
          onClick={onToggleDemo}
          title="Toggle privacy redaction (?demo=1)"
        >
          {demoMode ? "MASKED" : "MASK"}
        </button>

        <button
          type="button"
          className={`sl-btn${routerConnected ? " linked" : ""}`}
          onClick={onOpenRouter}
          title="Connect optional ASUSWRT / AiMesh router API"
        >
          {routerConnected ? `${(routerModel ?? "ASUS").toUpperCase()} ●` : "ROUTER LINK"}
        </button>

        <button
          type="button"
          className="sl-btn primary"
          onClick={onScan}
          disabled={scanning}
          title="Run polite /24 LAN ping sweep"
        >
          {scanning ? "SCANNING…" : "LAN SCAN"}
        </button>
      </div>

      <div className="sl-top-right">
        <div className="sl-search-wrap">
          <svg
            className="sl-search-ico"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.8-3.8" />
          </svg>
          <input
            type="search"
            className="sl-search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter nodes, IP, vendor…"
            aria-label="Filter devices"
          />
        </div>

        <div
          className={`sl-live-pill${connected ? "" : " offline"}`}
          title={connected ? "Live SSE telemetry connected" : "Reconnecting telemetry stream"}
        >
          <span className="sl-dot-live" />
          <span>{connected ? "LIVE" : "SYNC"}</span>
        </div>
      </div>
    </header>
  );
});
