export type ThemeId = "abn" | "cyberpunk";

export interface Theme {
  id: ThemeId;
  name: string;
  bull: string;
  bear: string;
  neutral: string;
  balanced: string;
  accent1: string;
  accent2: string;
  accent3: string;
  ok: string;
  danger: string;
  armed: string;
  bg: string;
  panel: string;
  panel2: string;
  line: string;
  grid: string;
  text: string;
  textBright: string;
  textOnAccent: string;
  textMuted: string;
  textSoft: string;
  dim: string;
  dimmer: string;
}

const ABN_THEME: Theme = {
  id: "abn",
  name: "ABN",
  bull: "#5aa1ff",
  bear: "#ff709a",
  neutral: "#b2b5be",
  balanced: "#5c6675",
  accent1: "#8064d3",
  accent2: "#00bcd4",
  accent3: "#ffb300",
  ok: "#00e676",
  danger: "#ff5252",
  armed: "#ffd700",
  bg: "#07090d",
  panel: "#0b0e14",
  panel2: "#0e1219",
  line: "#161d2b",
  grid: "#0e131d",
  text: "#c8d0de",
  textBright: "#ffffff",
  textOnAccent: "#07090d",
  textMuted: "#8590a2",
  textSoft: "#9dbad9",
  dim: "#5c6675",
  dimmer: "#39414f",
};

const CYBERPUNK_THEME: Theme = {
  id: "cyberpunk",
  name: "Cyberpunk",
  bull: "#00ffff",
  bear: "#ff00ff",
  neutral: "#a855f7",
  balanced: "#6a6088",
  accent1: "#f0f000",
  accent2: "#00ff00",
  accent3: "#ff6600",
  ok: "#00ff00",
  danger: "#ff6600",
  armed: "#f0f000",
  bg: "#06030d",
  panel: "#0c0716",
  panel2: "#120b20",
  line: "#23193a",
  grid: "#110b1e",
  text: "#d9d2ec",
  textBright: "#ffffff",
  textOnAccent: "#06030d",
  textMuted: "#8f86ad",
  textSoft: "#b39ddb",
  dim: "#6a6088",
  dimmer: "#3e3757",
};

export const THEMES: Record<ThemeId, Theme> = {
  abn: ABN_THEME,
  cyberpunk: CYBERPUNK_THEME,
};

export const THEME_IDS: readonly ThemeId[] = ["abn", "cyberpunk"];
const STORAGE_KEY = "aethermesh.theme";

let current: Theme = (() => {
  if (typeof window === "undefined") return ABN_THEME;
  try {
    const saved =
      window.localStorage.getItem(STORAGE_KEY) ??
      window.localStorage.getItem("strangeland.theme");
    if (saved === "cyberpunk") return CYBERPUNK_THEME;
  } catch {
    // ignore storage errors
  }
  return ABN_THEME;
})();

const listeners = new Set<(t: Theme) => void>();

export const CSS_VARS: Record<keyof Omit<Theme, "id" | "name">, string> = {
  bull: "--bull",
  bear: "--bear",
  neutral: "--neutral",
  balanced: "--balanced",
  accent1: "--accent-1",
  accent2: "--accent-2",
  accent3: "--accent-3",
  ok: "--ok",
  danger: "--danger",
  armed: "--armed",
  bg: "--bg",
  panel: "--panel",
  panel2: "--panel-2",
  line: "--line",
  grid: "--grid",
  text: "--text",
  textBright: "--text-bright",
  textOnAccent: "--text-on-accent",
  textMuted: "--text-muted",
  textSoft: "--text-soft",
  dim: "--dim",
  dimmer: "--dimmer",
};

export function theme(): Theme {
  return current;
}

export function applyThemeToDocument(t: Theme = current): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  for (const key of Object.keys(CSS_VARS) as Array<keyof typeof CSS_VARS>) {
    root.style.setProperty(CSS_VARS[key], t[key]);
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", t.bg);
}

export function setTheme(id: ThemeId): Theme {
  const next = THEMES[id];
  if (next !== current) {
    current = next;
    try {
      window.localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // ignore
    }
    applyThemeToDocument(next);
    for (const cb of listeners) cb(next);
  }
  return next;
}

export function subscribeTheme(cb: (t: Theme) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export interface CanvasPalette {
  bg: string;
  panel: string;
  panel2: string;
  line: string;
  text: string;
  bright: string;
  muted: string;
  bull: string;
  bear: string;
  purple: string;
  cyan: string;
  amber: string;
}

export function readCanvasPalette(): CanvasPalette {
  const th = theme();
  const cs =
    typeof document !== "undefined" && typeof getComputedStyle === "function"
      ? getComputedStyle(document.documentElement)
      : null;
  const tok = (name: string, fb: string) => {
    const v = cs?.getPropertyValue(name)?.trim();
    return v && v.length > 0 ? v : fb;
  };
  return {
    bg: tok("--bg", th.bg),
    panel: tok("--panel", th.panel),
    panel2: tok("--panel-2", th.panel2),
    line: tok("--line", th.line),
    text: tok("--text", th.text),
    bright: tok("--text-bright", th.textBright),
    muted: tok("--text-muted", th.textMuted),
    bull: tok("--bull", th.bull),
    bear: tok("--bear", th.bear),
    purple: tok("--accent-1", th.accent1),
    cyan: tok("--accent-2", th.accent2),
    amber: tok("--accent-3", th.accent3),
  };
}

export function withAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  const c = color.trim();
  if (c.startsWith("#")) {
    const hex = c.slice(1);
    const full =
      hex.length === 3
        ? hex
            .split("")
            .map((ch) => ch + ch)
            .join("")
        : hex;
    const n = parseInt(full.slice(0, 6), 16);
    if (Number.isFinite(n)) {
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a.toFixed(3)})`;
    }
  }
  const m = /^rgba?\(([^)]+)\)/i.exec(c);
  if (m) {
    const parts = m[1].split(",").map((p) => p.trim());
    if (parts.length >= 3) {
      return `rgba(${parts[0]},${parts[1]},${parts[2]},${a.toFixed(3)})`;
    }
  }
  return c;
}
