import React, { useEffect, useRef, useState } from "react";
import type { TraceVantage, TraceVantageInput } from "../../../shared/types.ts";

export function VantageModal({
  open,
  vantages,
  onClose,
  onAdd,
  onDelete,
  onTest,
}: {
  open: boolean;
  vantages: readonly TraceVantage[];
  onClose: () => void;
  onAdd: (input: TraceVantageInput) => Promise<{ ok: boolean; error?: string }>;
  onDelete: (id: string) => Promise<void>;
  onTest: (id: string) => Promise<{ ok: boolean; version: string | null; error?: string }>;
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [label, setLabel] = useState("");
  const [sshTarget, setSshTarget] = useState("");
  const [sshPort, setSshPort] = useState("");
  const [tripPath, setTripPath] = useState("trip");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { loading?: boolean; ok?: boolean; text: string }>
  >({});

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
      setError(null);
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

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

  const handleTest = async (id: string) => {
    setTestResults((p) => ({ ...p, [id]: { loading: true, text: "Testing…" } }));
    try {
      const res = await onTest(id);
      setTestResults((p) => ({
        ...p,
        [id]: {
          loading: false,
          ok: res.ok,
          text: res.ok ? `✓ ${res.version || "trip ok"}` : `✕ ${res.error || "Failed"}`,
        },
      }));
    } catch (err) {
      setTestResults((p) => ({
        ...p,
        [id]: { loading: false, ok: false, text: `✕ ${err instanceof Error ? err.message : "Failed"}` },
      }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const parsedPort = sshPort.trim() ? Number(sshPort.trim()) : null;
      const res = await onAdd({
        label: label.trim(),
        sshTarget: sshTarget.trim(),
        sshPort: parsedPort,
        tripPath: tripPath.trim() || "trip",
      });
      if (res.ok) {
        setLabel("");
        setSshTarget("");
        setSshPort("");
        setTripPath("trip");
      } else {
        setError(res.error || "Failed to save vantage");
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
      aria-labelledby="sl-vnt-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
      {...({ closedby: "any" } as Record<string, unknown>)}
    >
      <div className="sl-ins-head">
        <div>
          <h1 id="sl-vnt-modal-title" className="sl-ins-title" style={{ fontSize: 19 }}>
            Trippy Vantage Hosts
          </h1>
          <div className="sl-ins-sub">
            Run traces locally or over SSH keys / Tailscale SSH (stored only in local SQLite)
          </div>
        </div>
        <button
          type="button"
          className="sl-btn"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close vantage modal"
        >
          ✕
        </button>
      </div>

      <div className="sl-ins-body" style={{ paddingBottom: 18 }}>
        <div className="sl-ins-section">
          <div className="sl-ins-sec-title">Configured Probe Hosts ({vantages.length})</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {vantages.map((v) => {
              const tr = testResults[v.id];
              return (
                <div key={v.id} className="sl-vnt-row">
                  <div style={{ minWidth: 0 }}>
                    <div className="sl-vnt-name">
                      {v.label}{" "}
                      <span className="sl-mini-tag">
                        {v.kind === "local" ? "LOCAL" : "SSH"}
                      </span>
                    </div>
                    <div className="sl-vnt-meta">
                      {v.kind === "local"
                        ? `${v.tripPath || "trip"} (this host)`
                        : `${v.sshTarget}${v.sshPort ? `:${v.sshPort}` : ""} · ${v.tripPath || "trip"}`}
                    </div>
                    {tr && (
                      <div
                        className="sl-vnt-test"
                        style={{
                          color: tr.loading
                            ? "var(--text-muted)"
                            : tr.ok
                              ? "var(--ok)"
                              : "var(--bear)",
                        }}
                      >
                        {tr.text}
                      </div>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 5, flex: "none" }}>
                    <button
                      type="button"
                      className="sl-btn"
                      style={{ height: 24, padding: "0 8px", fontSize: 9 }}
                      onClick={() => handleTest(v.id)}
                      disabled={tr?.loading}
                    >
                      TEST
                    </button>
                    {v.kind === "ssh" && (
                      <button
                        type="button"
                        className="sl-btn"
                        style={{
                          height: 24,
                          padding: "0 8px",
                          fontSize: 9,
                          color: "var(--bear)",
                          borderColor: "color-mix(in srgb, var(--bear) 40%, var(--line))",
                        }}
                        onClick={() => onDelete(v.id)}
                      >
                        DEL
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <form className="sl-ins-section" onSubmit={handleSubmit}>
          <div className="sl-ins-sec-title">Add Remote SSH Vantage</div>
          <div className="sl-form-row">
            <div className="sl-field">
              <label htmlFor="sl-vnt-label">Display Label *</label>
              <input
                id="sl-vnt-label"
                name="label"
                className="sl-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Lab Server"
                required
              />
            </div>
            <div className="sl-field">
              <label htmlFor="sl-vnt-ssh">SSH Target *</label>
              <input
                id="sl-vnt-ssh"
                name="sshTarget"
                className="sl-input"
                value={sshTarget}
                onChange={(e) => setSshTarget(e.target.value)}
                placeholder="user@host or ts-hostname"
                required
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
          </div>

          <div className="sl-form-row">
            <div className="sl-field">
              <label htmlFor="sl-vnt-port">SSH Port (optional)</label>
              <input
                id="sl-vnt-port"
                name="sshPort"
                className="sl-input"
                inputMode="numeric"
                value={sshPort}
                onChange={(e) => setSshPort(e.target.value)}
                placeholder="22"
              />
            </div>
            <div className="sl-field">
              <label htmlFor="sl-vnt-bin">trip Binary Path</label>
              <input
                id="sl-vnt-bin"
                name="tripPath"
                className="sl-input"
                value={tripPath}
                onChange={(e) => setTripPath(e.target.value)}
                placeholder="trip"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
          </div>

          <span className="sl-field-hint">
            Uses non-interactive <code>ssh -o BatchMode=yes</code> (works with SSH keys or Tailscale SSH). Remote host entries stay strictly in <code>data/aethermesh.db</code>.
          </span>

          {error && (
            <div role="alert" style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--bear)" }}>
              {error}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}>
            <button type="submit" className="sl-btn primary" disabled={busy}>
              {busy ? "ADDING…" : "ADD VANTAGE"}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
