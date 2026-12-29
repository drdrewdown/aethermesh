import React from "react";
import type { ViewMode } from "./TopBar.tsx";

export const MobileBottomBar = React.memo(function MobileBottomBar({
  viewMode,
  onChangeView,
  onScan,
  scanning,
  onToggleMask,
  demoMode,
}: {
  viewMode: ViewMode;
  onChangeView: (v: ViewMode) => void;
  onScan: () => void;
  scanning: boolean;
  onToggleMask: () => void;
  demoMode: boolean;
}): React.JSX.Element {
  return (
    <nav className="sl-mobile-nav" aria-label="Mobile navigation">
      <button
        type="button"
        className={`sl-mob-btn${viewMode === "deck" ? " active" : ""}`}
        onClick={() => {
          onChangeView("deck");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      >
        Deck
      </button>
      <button
        type="button"
        className={`sl-mob-btn${viewMode === "atlas" ? " active" : ""}`}
        onClick={() => {
          onChangeView("atlas");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      >
        Atlas
      </button>
      <button
        type="button"
        className={`sl-mob-btn${viewMode === "tools" ? " active" : ""}`}
        onClick={() => {
          onChangeView("tools");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      >
        Tools
      </button>
      <button
        type="button"
        className={`sl-mob-btn${demoMode ? " active" : ""}`}
        onClick={onToggleMask}
      >
        {demoMode ? "Masked" : "Mask"}
      </button>
      <button
        type="button"
        className="sl-mob-btn"
        onClick={onScan}
        disabled={scanning}
      >
        {scanning ? "Scan…" : "Scan"}
      </button>
    </nav>
  );
});
