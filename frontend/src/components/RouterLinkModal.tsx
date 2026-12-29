import React, { useEffect, useRef, useState } from "react";
import type { RouterConfigInput, RouterStatus } from "../../../shared/types.ts";
import { fmtAge } from "../lib/format.ts";

export function RouterLinkModal({
  open,
  status,
  gatewayIp,
  demoMode,
  onClose,
  onConnect,
  onDisconnect,
}: {
  open: boolean;
  status: RouterStatus;
  gatewayIp: string | null;
  demoMode: boolean;
  onClose: () => void;
  onConnect: (input: RouterConfigInput) => Promise<{ ok: boolean; error?: string }>;
  onDisconnect: () => Promise<void>;
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [host, setHost] = useState(status.host || gatewayIp || "192.168.1.1");
  const [useHttps, setUseHttps] = useState(false);
  const [port, setPort] = useState("80");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
      setError(null);
      if (status.host || gatewayIp) setHost(status.host || gatewayIp || "192.168.1.1");
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open, status.host, gatewayIp]);

  // Pointer-outside fallback for browsers without closedby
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await onConnect({
        host: host.trim(),
        port: Number(port) || (useHttps ? 8443 : 80),
        useHttps,
        username: username.trim(),
        password,
      });
      if (res.ok) {
        setPassword("");
      } else {
        setError(res.error || "Failed to connect to router");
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
      aria-labelledby="sl-router-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
      {...({ closedby: "any" } as Record<string, unknown>)}
    >
      <div className="sl-ins-head">
        <div>
          <h1 id="sl-router-modal-title" className="sl-ins-title" style={{ fontSize: 19 }}>
            ASUSWRT / AiMesh Link
          </h1>
          <div className="sl-ins-sub">
            Optional read-only router API for exact Wired / Wi-Fi band, RSSI dBm, PHY speed &amp; Mesh node placement
          </div>
        </div>
        <button
          type="button"
          className="sl-btn"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close router modal"
        >
          ✕
        </button>
      </div>

      <div className="sl-ins-body" style={{ paddingBottom: 18 }}>
        <div className="sl-ins-section">
          <div className="sl-ins-sec-title">Link Status</div>
          <div className="sl-kv-grid">
            <div className="sl-kv-cell">
              <span className="sl-kv-k">State</span>
              <span className="sl-kv-v" style={{ color: status.connected ? "var(--accent-2)" : status.configured ? "var(--accent-3)" : "var(--text-muted)" }}>
                {status.connected ? "CONNECTED" : status.configured ? "RECONNECTING" : "NOT LINKED"}
              </span>
            </div>
            <div className="sl-kv-cell">
              <span className="sl-kv-k">Clients / Model</span>
              <span className="sl-kv-v">
                {status.connected ? `${status.clientCount} · ${status.model ?? "Router"}` : "—"}
              </span>
            </div>
          </div>
          {status.lastPollTs && (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-muted)" }}>
              Last poll: {fmtAge(status.lastPollTs)}
            </div>
          )}
          {status.lastError && (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--bear)" }}>
              {status.lastError}
            </div>
          )}
          {status.meshNodes.length > 0 && (
            <div className="sl-action-row">
              {status.meshNodes.map((n) => (
                <span key={n.mac || n.name} className="sl-mini-tag" style={{ color: n.isMain ? "var(--accent-2)" : "var(--accent-1)" }}>
                  {n.name} · {n.isMain ? "MAIN" : n.backhaul || "MESH"}
                </span>
              ))}
            </div>
          )}
        </div>

        {demoMode ? (
          <div className="sl-empty" style={{ padding: 14 }}>
            Exit privacy mask mode to configure the router link.
          </div>
        ) : (
          <form className="sl-ins-section" onSubmit={handleSubmit}>
            <div className="sl-ins-sec-title">Credentials (stored locally 0600, never exposed)</div>
            <div className="sl-form-row">
              <div className="sl-field">
                <label htmlFor="sl-rt-host">Router IP</label>
                <input
                  id="sl-rt-host"
                  className="sl-input"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="192.168.1.1"
                />
              </div>
              <div className="sl-field">
                <label htmlFor="sl-rt-port">Port</label>
                <input
                  id="sl-rt-port"
                  className="sl-input"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder={useHttps ? "8443" : "80"}
                />
              </div>
            </div>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--text-muted)", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={useHttps}
                onChange={(e) => {
                  const next = e.target.checked;
                  setUseHttps(next);
                  setPort(next ? "8443" : "80");
                }}
              />
              Use HTTPS (self-signed cert allowed, port 8443)
            </label>

            <div className="sl-form-row">
              <div className="sl-field">
                <label htmlFor="sl-rt-user">Username</label>
                <input
                  id="sl-rt-user"
                  className="sl-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                />
              </div>
              <div className="sl-field">
                <label htmlFor="sl-rt-pass">Password</label>
                <input
                  id="sl-rt-pass"
                  type="password"
                  className="sl-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="Router admin password"
                />
              </div>
            </div>

            {error && (
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--bear)" }}>
                {error}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 4 }}>
              {status.configured ? (
                <button
                  type="button"
                  className="sl-btn"
                  onClick={onDisconnect}
                  style={{ borderColor: "color-mix(in srgb, var(--bear) 45%, var(--line))", color: "var(--bear)" }}
                >
                  DISCONNECT
                </button>
              ) : <span />}
              <button type="submit" className="sl-btn primary" disabled={busy || !host.trim() || !username.trim()}>
                {busy ? "TESTING…" : "TEST & CONNECT"}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
