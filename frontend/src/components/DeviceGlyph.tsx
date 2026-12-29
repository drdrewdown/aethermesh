import React from "react";
import type { DeviceRecord } from "../../../shared/types.ts";

export const DeviceGlyph = React.memo(function DeviceGlyph({
  device,
  size = 20,
}: {
  device: DeviceRecord;
  size?: number;
}): React.JSX.Element {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };

  if (device.isGateway || device.role === "network") {
    return (
      <svg {...common}>
        <rect x="3" y="13" width="18" height="6" rx="1.5" />
        <path d="M7 16h.01M10.5 16h.01M14 16h.01" />
        <path d="M6.5 13V8M17.5 13V8" />
        <path d="M9.5 6.5a3.5 3.5 0 0 1 5 0" />
        <path d="M7.5 4.2a6.5 6.5 0 0 1 9 0" opacity="0.6" />
      </svg>
    );
  }

  if (device.role === "cameras") {
    return (
      <svg {...common}>
        <rect x="3" y="6" width="14" height="12" rx="2.5" />
        <circle cx="10" cy="12" r="3" />
        <path d="M17 10l4-2v8l-4-2z" />
      </svg>
    );
  }

  if (device.role === "gaming") {
    return (
      <svg {...common}>
        <path d="M6 12h4M8 10v4" />
        <path d="M15 11h.01M17.5 13h.01" />
        <path d="M7.5 6h9a4.5 4.5 0 0 1 4.4 5.4l-.8 3.8A2.8 2.8 0 0 1 15 16.3l-1.2-1.3h-3.6L9 16.3a2.8 2.8 0 0 1-5.1-1.1l-.8-3.8A4.5 4.5 0 0 1 7.5 6z" />
      </svg>
    );
  }

  if (device.role === "mobile") {
    return (
      <svg {...common}>
        <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
        <path d="M10.5 5h3" opacity="0.65" />
        <path d="M12 18.2h.01" />
      </svg>
    );
  }

  if (device.role === "compute") {
    const os = (device.os ?? "").toLowerCase();
    if (os === "macos" || /macbook|laptop/i.test(device.name)) {
      return (
        <svg {...common}>
          <rect x="4" y="4.5" width="16" height="11" rx="1.6" />
          <path d="M2 18.5h20" />
          <path d="M9.5 18.5l.6-1h3.8l.6 1" opacity="0.65" />
        </svg>
      );
    }
    return (
      <svg {...common}>
        <rect x="4" y="3" width="16" height="7" rx="1.5" />
        <rect x="4" y="13.5" width="16" height="7" rx="1.5" />
        <path d="M8 6.5h.01M8 17h.01M12 6.5h5M12 17h5" />
      </svg>
    );
  }

  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" opacity="0.7" />
    </svg>
  );
});
