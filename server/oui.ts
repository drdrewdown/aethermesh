import { existsSync, readFileSync } from "node:fs";
import type { DeviceRole } from "../shared/types.ts";

const OUI_PATHS = [
  "/usr/share/hwdata/oui.txt",
  "/usr/share/ieee-data/oui.txt",
  "/var/lib/ieee-data/oui.txt",
];

let ouiMap: Map<string, string> | null = null;
let loadedOnce = false;

function shortenVendor(raw: string): string {
  return raw
    .trim()
    .replace(
      /,?\s*(Inc\.?|Corp\.?|Corporation|Ltd\.?|Limited|LLC|Co\.?|Company|GmbH|AG|S\.A\.?|Pte\.?|Technologies|Technology|Electronics|Systems|Communications|Networks|Telecom|Holdings|International|Industries)\b\.?/gi,
      "",
    )
    .replace(/\s{2,}/g, " ")
    .replace(/[,.\s]+$/, "")
    .trim();
}

function loadOuiDatabase(): Map<string, string> {
  if (loadedOnce && ouiMap) return ouiMap;
  loadedOnce = true;
  const map = new Map<string, string>();
  const path = OUI_PATHS.find((p) => existsSync(p));
  if (!path) {
    ouiMap = map;
    return map;
  }

  try {
    const content = readFileSync(path, "utf8");
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.includes("(base 16)")) continue;
      const m = /^([0-9A-Fa-f]{6})\s+\(base 16\)\s+(.+)$/.exec(line.trim());
      if (m) {
        map.set(m[1].toUpperCase(), shortenVendor(m[2]));
      }
    }
  } catch {
    // Graceful fallback: vendor lookup simply returns null
  }
  ouiMap = map;
  return map;
}

const vendorCache = new Map<string, string | null>();

export function lookupVendor(mac: string | null | undefined): string | null {
  if (!mac) return null;
  const hex = mac.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length < 6) return null;
  const prefix = hex.slice(0, 6);

  // Check locally administered / randomized MAC bit (2nd hex nibble in {2,6,A,E})
  if (vendorCache.has(prefix)) return vendorCache.get(prefix) ?? null;

  const db = loadOuiDatabase();
  const found = db.get(prefix) ?? null;
  if (found) {
    vendorCache.set(prefix, found);
    return found;
  }

  const secondNibble = parseInt(prefix[1], 16);
  const label = (secondNibble & 0x2) !== 0 ? "Randomized MAC" : null;
  vendorCache.set(prefix, label);
  return label;
}

export function inferRoleFromSignals(signals: {
  os?: string | null;
  hostname?: string | null;
  vendor?: string | null;
  mdnsServices?: string[];
  openPorts?: number[];
  isGateway?: boolean;
  isSelf?: boolean;
}): DeviceRole {
  if (signals.isGateway) return "network";
  if (signals.isSelf) return "compute";

  const hay = [
    signals.hostname ?? "",
    signals.vendor ?? "",
    signals.os ?? "",
    ...(signals.mdnsServices ?? []),
  ]
    .join(" ")
    .toLowerCase();
  const ports = new Set(signals.openPorts ?? []);

  // Cameras & NVR
  if (
    ports.has(554) ||
    ports.has(8554) ||
    /\b(reolink|hikvision|dahua|amcrest|wyze|axis|ring|eufy|tapo|arlo|unifi protect|ipc|cam|camera|doorbell|nvr|dvr|rtsp)\b/.test(
      hay,
    )
  ) {
    return "cameras";
  }

  // Network gear / routers / mesh / switches
  if (
    /\b(asustek|asus|gt6|zenwifi|rt-|ubiquiti|unifi|netgear|tp-link|tplink|eero|orbi|mikrotik|cisco|aruba|switch|router|gateway|modem|mesh|opnsense|pfsense|meraki)\b/.test(
      hay,
    )
  ) {
    return "network";
  }

  // Gaming consoles & living-room TVs
  if (
    /\b(sony|playstation|ps5|ps4|nintendo|switch|xbox|valve|steamdeck|steam deck|oculus|meta quest|roku|shield|chromecast|apple tv|lg webos|samsung tv|vizio|bravia)\b/.test(
      hay,
    )
  ) {
    return "gaming";
  }

  // Mobile devices
  const os = (signals.os ?? "").toLowerCase();
  if (
    os === "android" ||
    os === "ios" ||
    /\b(pixel|iphone|ipad|android|ios|galaxy|oneplus|xiaomi|phone|tablet|watch|airpods)\b/.test(
      hay,
    )
  ) {
    return "mobile";
  }

  // Compute / workstations / servers
  if (
    os === "linux" ||
    os === "macos" ||
    os === "windows" ||
    os === "freebsd" ||
    ports.has(22) ||
    /\b(macbook|imac|mac mini|mac studio|mac pro|thinkpad|dell|lenovo|hp|intel|amd|gigabyte|msi|supermicro|micro-star|raspberry|pi|proxmox|unraid|truenas|synology|qnap|nas|server|desktop|laptop|workstation|ws|pc|arch|cachyos|ubuntu|debian|fedora|nixos|ssh)\b/.test(
      hay,
    )
  ) {
    return "compute";
  }

  return "other";
}
