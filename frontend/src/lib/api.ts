import type {
  AetherMeshSnapshot,
  DeviceOverridePatch,
  PingResult,
  PortProbeResult,
  RouterConfigInput,
  RouterStatus,
  WolResult,
} from "../../../shared/types.ts";

export async function fetchSnapshot(demo: boolean): Promise<AetherMeshSnapshot> {
  const res = await fetch(`/api/snapshot${demo ? "?demo=1" : ""}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as AetherMeshSnapshot;
}

export async function triggerLanScan(
  demo: boolean,
): Promise<{ ran: boolean; cooldownRemainingMs: number; snapshot: AetherMeshSnapshot }> {
  const res = await fetch(`/api/scan${demo ? "?demo=1" : ""}`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as {
    ran: boolean;
    cooldownRemainingMs: number;
    snapshot: AetherMeshSnapshot;
  };
}

export async function saveDeviceOverride(
  deviceId: string,
  patch: DeviceOverridePatch,
  demo: boolean,
): Promise<{ ok: boolean; snapshot: AetherMeshSnapshot }> {
  const res = await fetch(
    `/api/devices/${encodeURIComponent(deviceId)}/override${demo ? "?demo=1" : ""}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean; snapshot: AetherMeshSnapshot };
}

export async function pingDevice(deviceId: string): Promise<PingResult> {
  const res = await fetch(`/api/devices/${encodeURIComponent(deviceId)}/ping`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as PingResult;
}

export async function probeDevicePorts(deviceId: string): Promise<PortProbeResult> {
  const res = await fetch(`/api/devices/${encodeURIComponent(deviceId)}/ports`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as PortProbeResult;
}

export async function sendWol(deviceId: string, mac?: string): Promise<WolResult> {
  const res = await fetch(`/api/devices/${encodeURIComponent(deviceId)}/wol`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(mac ? { mac } : {}),
  });
  return (await res.json()) as WolResult;
}

export async function saveRouterConfig(
  input: RouterConfigInput,
  demo: boolean,
): Promise<{ ok: boolean; status: RouterStatus; snapshot: AetherMeshSnapshot; error?: string }> {
  const res = await fetch(`/api/router/config${demo ? "?demo=1" : ""}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return (await res.json()) as {
    ok: boolean;
    status: RouterStatus;
    snapshot: AetherMeshSnapshot;
    error?: string;
  };
}

export async function clearRouterConfig(
  demo: boolean,
): Promise<{ ok: boolean; status: RouterStatus; snapshot: AetherMeshSnapshot }> {
  const res = await fetch(`/api/router/config${demo ? "?demo=1" : ""}`, {
    method: "DELETE",
  });
  return (await res.json()) as {
    ok: boolean;
    status: RouterStatus;
    snapshot: AetherMeshSnapshot;
  };
}

export async function trustAllDevices(
  demo: boolean,
): Promise<{ ok: boolean; count: number; snapshot: AetherMeshSnapshot }> {
  const res = await fetch(`/api/devices/trust-all${demo ? "?demo=1" : ""}`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as {
    ok: boolean;
    count: number;
    snapshot: AetherMeshSnapshot;
  };
}

export async function mergeDevicesApi(
  sourceId: string,
  targetId: string,
  demo: boolean,
): Promise<{ ok: boolean; snapshot: AetherMeshSnapshot }> {
  const res = await fetch(`/api/devices/merge${demo ? "?demo=1" : ""}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sourceId, targetId }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean; snapshot: AetherMeshSnapshot };
}

export async function unlinkDeviceApi(
  deviceId: string,
  demo: boolean,
): Promise<{ ok: boolean; snapshot: AetherMeshSnapshot }> {
  const res = await fetch(
    `/api/devices/${encodeURIComponent(deviceId)}/unlink${demo ? "?demo=1" : ""}`,
    { method: "POST" },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean; snapshot: AetherMeshSnapshot };
}

export async function resetAtlasLayoutApi(
  demo: boolean,
): Promise<{ ok: boolean; snapshot: AetherMeshSnapshot }> {
  const res = await fetch(`/api/atlas/reset${demo ? "?demo=1" : ""}`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as { ok: boolean; snapshot: AetherMeshSnapshot };
}
