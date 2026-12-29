import React, { useEffect, useRef, useState } from "react";
import type {
  DeviceRecord,
  MonitoredService,
  MonitoredServiceInput,
  ServiceCategory,
} from "../../../shared/types.ts";

interface ServicePreset {
  label: string;
  category: ServiceCategory;
  port: number;
  path?: string;
  healthPath?: string;
}

const SERVICE_PRESETS: ServicePreset[] = [
  { label: "Plex", category: "media", port: 32400, path: "/web", healthPath: "/identity" },
  { label: "Sonarr", category: "downloads", port: 8989, healthPath: "/ping" },
  { label: "Radarr", category: "downloads", port: 7878, healthPath: "/ping" },
  { label: "Lidarr", category: "downloads", port: 8686, healthPath: "/ping" },
  { label: "Prowlarr", category: "downloads", port: 9696, healthPath: "/ping" },
  { label: "Tautulli", category: "media", port: 8181, healthPath: "/status" },
  { label: "SABnzbd", category: "downloads", port: 8080, healthPath: "/api?mode=version" },
  { label: "Custom App", category: "app", port: 8000 },
];

export function ServiceModal({
  open,
  editing,
  devices,
  onClose,
  onSave,
  onDelete,
}: {
  open: boolean;
  editing: MonitoredService | null;
  devices: readonly DeviceRecord[];
  onClose: () => void;
  onSave: (
    input: MonitoredServiceInput,
    existingId?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  onDelete: (id: string) => Promise<void>;
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [name, setName] = useState("");
  const [category, setCategory] = useState<ServiceCategory>("media");
  const [deviceId, setDeviceId] = useState("");
  const [url, setUrl] = useState("");
  const [healthUrl, setHealthUrl] = useState("");
  const [checkMode, setCheckMode] = useState<"http" | "tcp">("http");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
      setError(null);
      if (editing) {
        setName(editing.name);
        setCategory(editing.category);
        setDeviceId(editing.deviceId ?? "");
        setUrl(editing.url);
        setHealthUrl(editing.healthUrl ?? "");
        setCheckMode(editing.checkMode);
        setEnabled(editing.enabled);
      } else {
        setName("");
        setCategory("media");
        setDeviceId("");
        setUrl("");
        setHealthUrl("");
        setCheckMode("http");
        setEnabled(true);
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open, editing]);

  // Light-dismiss fallback for browsers without <dialog closedby="any">
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || "closedBy" in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => { pressedOutside = isOutside(e); };
    const onUp = (e: PointerEvent) => { if (pressedOutside && isOutside(e)) dlg.close(); };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  const applyPreset = (preset: ServicePreset) => {
    const dev = devices.find((d) => d.id === deviceId);
    const host = dev?.lanIp || dev?.tailscaleIp || "127.0.0.1";
    setName(preset.label === "Custom App" ? "" : preset.label);
    setCategory(preset.category);
    setUrl(`http://${host}:${preset.port}${preset.path ?? ""}`);
    setHealthUrl(preset.healthPath ? `http://${host}:${preset.port}${preset.healthPath}` : "");
    setCheckMode("http");
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await onSave(
        {
          name: name.trim(),
          category,
          deviceId: deviceId || null,
          url: url.trim(),
          healthUrl: healthUrl.trim() || null,
          checkMode,
          enabled,
        },
        editing?.id,
      );
      if (res.ok) {
        dialogRef.current?.close();
      } else {
        setError(res.error || "Failed to save service");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="sl-modal"
      aria-labelledby="sl-svc-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
      {...({ closedby: "any" } as Record<string, unknown>)}
    >
      <div className="sl-ins-head">
        <div>
          <h1 id="sl-svc-modal-title" className="sl-ins-title" style={{ fontSize: 19 }}>
            {editing ? "Edit Monitored Service" : "Add Monitored Service"}
          </h1>
          <div className="sl-ins-sub">
            Saved locally in gitignored SQLite (data/aethermesh.db) — never committed
          </div>
        </div>
        <button
          type="button"
          className="sl-btn"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close service modal"
        >
          ✕
        </button>
      </div>

      <div className="sl-ins-body" style={{ paddingBottom: 18 }}>
        {!editing && (
          <div className="sl-ins-section">
            <div className="sl-ins-sec-title">Quick Homelab Presets</div>
            <div className="sl-action-row">
              {SERVICE_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="sl-chip"
                  onClick={() => applyPreset(p)}
                >
                  {p.label} :{p.port}
                </button>
              ))}
            </div>
          </div>
        )}

        <form className="sl-ins-section" onSubmit={handleSubmit}>
          <div className="sl-form-row">
            <div className="sl-field">
              <label htmlFor="sl-svc-name">Service Name *</label>
              <input
                id="sl-svc-name"
                name="name"
                className="sl-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Media Server"
                required
                autoFocus
              />
            </div>
            <div className="sl-field">
              <label htmlFor="sl-svc-cat">Category</label>
              <select
                id="sl-svc-cat"
                name="category"
                className="sl-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as ServiceCategory)}
              >
                <option value="media">Media</option>
                <option value="downloads">Downloads / *arr</option>
                <option value="infra">Infrastructure</option>
                <option value="app">Web App</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>

          <div className="sl-form-row">
            <div className="sl-field">
              <label htmlFor="sl-svc-device">Linked Host (optional)</label>
              <select
                id="sl-svc-device"
                name="deviceId"
                className="sl-select"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
              >
                <option value="">Unlinked / External</option>
                {devices
                  .filter((d) => !d.hidden)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.lanIp || d.tailscaleIp || "no IP"})
                    </option>
                  ))}
              </select>
            </div>
            <div className="sl-field">
              <label htmlFor="sl-svc-mode">Check Mode</label>
              <select
                id="sl-svc-mode"
                name="checkMode"
                className="sl-select"
                value={checkMode}
                onChange={(e) => setCheckMode(e.target.value as "http" | "tcp")}
              >
                <option value="http">HTTP Status &amp; RTT</option>
                <option value="tcp">TCP Port Connect</option>
              </select>
            </div>
          </div>

          <div className="sl-field">
            <label htmlFor="sl-svc-url">Launch URL *</label>
            <input
              id="sl-svc-url"
              name="url"
              className="sl-input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://192.168.1.10:8080"
              required
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>

          <div className="sl-field">
            <label htmlFor="sl-svc-health">Health Check URL (optional)</label>
            <input
              id="sl-svc-health"
              name="healthUrl"
              className="sl-input"
              value={healthUrl}
              onChange={(e) => setHealthUrl(e.target.value)}
              placeholder="http://127.0.0.1:8080/health"
              aria-describedby="sl-svc-health-hint"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <span id="sl-svc-health-hint" className="sl-field-hint">
              Optional internal endpoint checked for liveness while keeping an HTTPS launch link above.
            </span>
          </div>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--text-muted)", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Enable live health checks (pauses when no dashboard tab is open)
          </label>

          {error && (
            <div role="alert" style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--bear)" }}>
              {error}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 4 }}>
            {editing ? (
              <button
                type="button"
                className="sl-btn"
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onDelete(editing.id);
                    dialogRef.current?.close();
                  } finally {
                    setBusy(false);
                  }
                }}
                disabled={busy}
                style={{ borderColor: "color-mix(in srgb, var(--bear) 45%, var(--line))", color: "var(--bear)" }}
              >
                DELETE
              </button>
            ) : <span />}
            <button type="submit" className="sl-btn primary" disabled={busy}>
              {busy ? "SAVING…" : editing ? "SAVE SERVICE" : "ADD SERVICE"}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
