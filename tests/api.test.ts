import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/index.ts";
import { StateStore } from "../server/state.ts";

describe("HTTP API", () => {
  test("serves health, router status, demo redaction, and extended override persistence", async () => {
    const store = new StateStore(":memory:");
    const app = createApp({ store });

    const healthRes = await app.handleRequest(new Request("http://localhost/api/health"));
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean };
    expect(health.ok).toBe(true);

    const rtRes = await app.handleRequest(new Request("http://localhost/api/router/status"));
    expect(rtRes.status).toBe(200);
    const rt = (await rtRes.json()) as { configured: boolean; connected: boolean };
    expect(typeof rt.configured).toBe("boolean");

    const trustRes = await app.handleRequest(
      new Request("http://localhost/api/devices/trust-all", { method: "POST" }),
    );
    expect(trustRes.status).toBe(200);
    const trustJson = (await trustRes.json()) as { ok: boolean; count: number };
    expect(trustJson.ok).toBe(true);

    const ovRes = await app.handleRequest(
      new Request("http://localhost/api/devices/lan:AA:BB:CC:DD:EE:01/override", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          alias: "Front Gate Cam",
          role: "cameras",
          location: "Remote Office",
          linkMedium: "wifi",
          wifiBand: "2.4G",
          linkSpeedMbps: 150,
          meshNode: "Office Mesh",
          pinned: true,
        }),
      }),
    );
    expect(ovRes.status).toBe(200);
    const saved = store.getOverride("lan:AA:BB:CC:DD:EE:01");
    expect(saved?.alias).toBe("Front Gate Cam");
    expect(saved?.role).toBe("cameras");
    expect(saved?.linkMedium).toBe("wifi");
    expect(saved?.wifiBand).toBe("2.4G");
    expect(saved?.linkSpeedMbps).toBe(150);
    expect(saved?.meshNode).toBe("Office Mesh");
    expect(saved?.pinned).toBe(true);

    const demoRes = await app.handleRequest(
      new Request("http://localhost/api/snapshot?demo=1"),
    );
    expect(demoRes.status).toBe(200);
    const demoSnap = (await demoRes.json()) as { demoMode: boolean; host: { hostname: string } };
    expect(demoSnap.demoMode).toBe(true);
    expect(demoSnap.host.hostname).toBe("AETHERMESH-HOST");

    const notFound = await app.handleRequest(new Request("http://localhost/api/does-not-exist"));
    expect(notFound.status).toBe(404);

    const mergeRes = await app.handleRequest(
      new Request("http://localhost/api/devices/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId: "lan:11:22:33:44:55:01", targetId: "ts:peer1" }),
      }),
    );
    expect(mergeRes.status).toBe(200);
    expect(store.getOverride("lan:11:22:33:44:55:01")?.mergedInto).toBe("ts:peer1");

    const unlinkRes = await app.handleRequest(
      new Request("http://localhost/api/devices/ts%3Apeer1/unlink", { method: "POST" }),
    );
    expect(unlinkRes.status).toBe(200);
    expect(store.getOverride("lan:11:22:33:44:55:01")?.mergedInto).toBeNull();

    // Atlas spatial position save & reset
    await app.handleRequest(
      new Request("http://localhost/api/devices/ts%3Apeer1/override", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ atlasX: 142, atlasY: -88 }),
      }),
    );
    expect(store.getOverride("ts:peer1")?.atlasX).toBe(142);
    expect(store.getOverride("ts:peer1")?.atlasY).toBe(-88);

    const resetAtlasRes = await app.handleRequest(
      new Request("http://localhost/api/atlas/reset", { method: "POST" }),
    );
    expect(resetAtlasRes.status).toBe(200);
    expect(store.getOverride("ts:peer1")?.atlasX).toBeNull();
    expect(store.getOverride("ts:peer1")?.atlasY).toBeNull();

    app.aggregator.shutdown();
    store.close();
  });

  test("migrates v1 SQLite device_overrides table non-destructively", () => {
    const dir = mkdtempSync(join(tmpdir(), "sl-mig-"));
    const dbPath = join(dir, "legacy.db");
    try {
      const legacy = new Database(dbPath, { create: true });
      legacy.exec(`
        CREATE TABLE device_overrides (
          device_id TEXT PRIMARY KEY,
          alias TEXT,
          role TEXT,
          location TEXT,
          notes TEXT,
          mac TEXT,
          bookmarks_json TEXT,
          pinned INTEGER NOT NULL DEFAULT 0,
          hidden INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
        INSERT INTO device_overrides (device_id, alias, role, updated_at)
        VALUES ('lan:11:22:33:44:55:66', 'Legacy Rig', 'compute', 123);
      `);
      legacy.close();

      const upgraded = new StateStore(dbPath);
      const ov = upgraded.getOverride("lan:11:22:33:44:55:66");
      expect(ov?.alias).toBe("Legacy Rig");
      expect(ov?.linkMedium).toBeNull();
      upgraded.upsertOverride("lan:11:22:33:44:55:66", { linkMedium: "wired", linkSpeedMbps: 2500 });
      const updated = upgraded.getOverride("lan:11:22:33:44:55:66");
      expect(updated?.alias).toBe("Legacy Rig");
      expect(updated?.linkMedium).toBe("wired");
      expect(updated?.linkSpeedMbps).toBe(2500);
      expect(updated?.trusted).toBe(false);
      upgraded.trustDevices(["lan:11:22:33:44:55:66"]);
      expect(upgraded.getOverride("lan:11:22:33:44:55:66")?.trusted).toBe(true);
      expect(upgraded.getOverride("lan:11:22:33:44:55:66")?.alias).toBe("Legacy Rig");
      upgraded.mergeDevice("lan:AA:BB:CC:DD:EE:99", "ts:target", "AA:BB:CC:DD:EE:99");
      expect(upgraded.getOverride("lan:AA:BB:CC:DD:EE:99")?.mergedInto).toBe("ts:target");
      expect(upgraded.getOverride("ts:target")?.mac).toBe("AA:BB:CC:DD:EE:99");
      expect(upgraded.unlinkChildrenOf("ts:target")).toBe(1);
      expect(upgraded.getOverride("lan:AA:BB:CC:DD:EE:99")?.mergedInto).toBeNull();
      upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
