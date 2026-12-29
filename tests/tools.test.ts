import { describe, expect, test } from "bun:test";
import { gradeBufferbloat } from "../server/collectors/speedtest.ts";
import {
  parseTrippyJson,
  parseTrippyStreamLine,
  StreamVantageAccumulator,
  validateSshTarget,
  validateTraceTarget,
  validateTripPath,
} from "../server/collectors/trippy.ts";
import { createApp } from "../server/index.ts";
import { StateStore } from "../server/state.ts";

describe("trippy helpers", () => {
  test("validates trace targets, ssh targets, and trip paths against injection", () => {
    expect(validateTraceTarget("1.1.1.1")).toBe("1.1.1.1");
    expect(validateTraceTarget("node-01.example.ts.net")).toBe("node-01.example.ts.net");
    expect(validateTraceTarget("2001:db8::1")).toBe("2001:db8::1");
    expect(validateTraceTarget("-c")).toBeNull();
    expect(validateTraceTarget("1.1.1.1; rm -rf /")).toBeNull();
    expect(validateTraceTarget("$(whoami)")).toBeNull();
    expect(validateTraceTarget("host | cat /etc/passwd")).toBeNull();
    expect(validateTraceTarget("host`id`")).toBeNull();

    expect(validateSshTarget("probe@node-01.example.net")).toBe("probe@node-01.example.net");
    expect(validateSshTarget("lab-box")).toBe("lab-box");
    expect(validateSshTarget("-oProxyCommand=evil")).toBeNull();
    expect(validateSshTarget("user@host;id")).toBeNull();

    expect(validateTripPath("trip")).toBe("trip");
    expect(validateTripPath("/usr/bin/trip")).toBe("/usr/bin/trip");
    expect(validateTripPath(null)).toBe("trip");
    expect(validateTripPath("-u")).toBeNull();
    expect(validateTripPath("/bin/trip;id")).toBeNull();
  });

  test("parses trip 0.13.0 JSON output with string numbers, unanswered hops, ECMP, and bottleneck jump", () => {
    const sample = JSON.stringify({
      info: {
        target: { ip: "198.51.100.53", hostname: "dns.example" },
      },
      hops: [
        {
          ttl: 1,
          hosts: [{ ip: "10.42.0.1", hostname: "gw.local" }],
          loss_pct: "0.00",
          sent: 4,
          recv: 4,
          last: "0.90",
          avg: "0.75",
          best: "0.60",
          worst: "0.90",
          stddev: "0.15",
          jitter: "0.25",
        },
        {
          ttl: 2,
          hosts: [],
          loss_pct: "100.00",
          sent: 4,
          recv: 0,
          last: "0.00",
          avg: "0.00",
          best: "0.00",
          worst: "0.00",
          stddev: "0.00",
          jitter: "0.00",
        },
        {
          ttl: 3,
          hosts: [
            { ip: "198.51.100.1", hostname: "edge-a.example" },
            { ip: "198.51.100.2", hostname: "198.51.100.2" },
          ],
          loss_pct: "25.00",
          sent: 4,
          recv: 3,
          last: "15.10",
          avg: "14.50",
          best: "13.20",
          worst: "16.00",
          stddev: "1.10",
          jitter: "1.40",
        },
        {
          ttl: 4,
          hosts: [{ ip: "198.51.100.53", hostname: "dns.example" }],
          loss_pct: "0.00",
          sent: 4,
          recv: 4,
          last: "16.00",
          avg: "15.80",
          best: "15.10",
          worst: "16.40",
          stddev: "0.40",
          jitter: "0.50",
        },
      ],
    });

    const parsed = parseTrippyJson(`warning banner\n${sample}`, {
      vantageId: "local",
      vantageLabel: "TEST-HOST",
      target: "dns.example",
      protocol: "icmp",
      cycles: 4,
      durationMs: 321,
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.resolvedIp).toBe("198.51.100.53");
    expect(parsed.hops).toHaveLength(4);
    expect(parsed.hops[1].avgMs).toBeNull();
    expect(parsed.hops[1].bestMs).toBeNull();
    expect(parsed.hops[1].lossPct).toBe(100);
    expect(parsed.hops[2].hosts).toHaveLength(2);
    expect(parsed.hops[2].hosts[1].hostname).toBeNull();
    expect(parsed.hops[2].deltaFromPrevMs).toBe(13.75);
    expect(parsed.worstJumpTtl).toBe(3);
    expect(parsed.maxAvgMs).toBe(15.8);
  });

  test("parses trip -m stream lines and accumulates live history & jitter", () => {
    const hdr = parseTrippyStreamLine("Tracing to dns.example (198.51.100.53)");
    expect(hdr).toEqual({ kind: "header", hostname: "dns.example", ip: "198.51.100.53" });

    const hop1 = parseTrippyStreamLine(
      "ttl=1 addrs=10.42.0.1 exts= loss_pct=0.0 sent=1 recv=1 last=0.8 best=0.8 worst=0.8 avg=0.8 stddev=0.0",
    );
    const hop2Loss = parseTrippyStreamLine(
      "ttl=2 addrs= exts= loss_pct=100.0 sent=1 recv=0 last=0.0 best=0.0 worst=0.0 avg=0.0 stddev=0.0",
    );
    const hop3Ecmp = parseTrippyStreamLine(
      "ttl=3 addrs=198.51.100.1,198.51.100.2 exts= loss_pct=0.0 sent=1 recv=1 last=14.0 best=14.0 worst=14.0 avg=14.0 stddev=0.0",
    );
    const hop3Round2 = parseTrippyStreamLine(
      "ttl=3 addrs=198.51.100.1,198.51.100.2 exts= loss_pct=0.0 sent=2 recv=2 last=18.0 best=14.0 worst=18.0 avg=16.0 stddev=2.0",
    );

    expect(hop2Loss?.kind === "hop" && hop2Loss.avgMs).toBeNull();
    expect(hop3Ecmp?.kind === "hop" && hop3Ecmp.ips).toEqual(["198.51.100.1", "198.51.100.2"]);

    const acc = new StreamVantageAccumulator(
      { vantageId: "local", vantageLabel: "TEST-HOST", target: "dns.example", protocol: "icmp" },
      (ip) => (ip === "10.42.0.1" ? "gw.local" : null),
    );
    if (hdr) acc.applyLine(hdr);
    if (hop1) acc.applyLine(hop1);
    if (hop2Loss) acc.applyLine(hop2Loss);
    if (hop3Ecmp) acc.applyLine(hop3Ecmp);
    if (hop3Round2) acc.applyLine(hop3Round2);
    // Re-emitting same sent=2 must NOT duplicate history
    if (hop3Round2) acc.applyLine(hop3Round2);

    const snap = acc.buildSnapshot();
    expect(snap.streaming).toBe(true);
    expect(snap.rounds).toBe(2);
    expect(snap.resolvedIp).toBe("198.51.100.53");
    expect(snap.hops[0].hosts[0].hostname).toBe("gw.local");
    expect(snap.hops[1].avgMs).toBeNull();
    expect(snap.hops[2].lastHistory).toEqual([14, 18]);
    expect(snap.hops[2].jitterMs).toBe(4);
    expect(snap.hops[2].deltaFromPrevMs).toBe(15.2);
    expect(snap.worstJumpTtl).toBe(3);
  });
});

describe("speedtest bufferbloat grading", () => {
  test("assigns expected grades across latency delta thresholds", () => {
    expect(gradeBufferbloat(10, 12, 14)).toBe("A+");
    expect(gradeBufferbloat(10, 28, 22)).toBe("A");
    expect(gradeBufferbloat(10, 55, 25)).toBe("B");
    expect(gradeBufferbloat(10, 120, 40)).toBe("C");
    expect(gradeBufferbloat(10, 250, 90)).toBe("D");
    expect(gradeBufferbloat(10, 600, 100)).toBe("F");
  });
});

describe("v1.4 SQLite & API routes", () => {
  test("supports services, speedtests, vantages CRUD and demo redaction", async () => {
    const store = new StateStore(":memory:");
    const app = createApp({ store });

    // Services CRUD
    const addSvc = await app.handleRequest(
      new Request("http://localhost/api/services", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Private Media App",
          category: "media",
          url: "http://127.0.0.1:9",
          checkMode: "tcp",
          enabled: true,
        }),
      }),
    );
    expect(addSvc.status).toBe(200);
    const addSvcJson = (await addSvc.json()) as { ok: boolean; service: { id: string } };
    expect(addSvcJson.ok).toBe(true);
    const svcId = addSvcJson.service.id;

    const editSvc = await app.handleRequest(
      new Request(`http://localhost/api/services/${encodeURIComponent(svcId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Renamed Secret App",
          category: "app",
          url: "https://internal.example:8443",
          healthUrl: "http://127.0.0.1:9",
          checkMode: "tcp",
          enabled: false,
        }),
      }),
    );
    expect(editSvc.status).toBe(200);
    expect(store.getService(svcId)?.name).toBe("Renamed Secret App");

    // Vantages CRUD
    const badVnt = await app.handleRequest(
      new Request("http://localhost/api/trace/vantages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Bad", sshTarget: "user@host;id" }),
      }),
    );
    expect(badVnt.status).toBe(400);

    const addVnt = await app.handleRequest(
      new Request("http://localhost/api/trace/vantages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Remote Lab", sshTarget: "ops@remote-lab.example" }),
      }),
    );
    expect(addVnt.status).toBe(200);
    const addVntJson = (await addVnt.json()) as { ok: boolean; vantage: { id: string } };
    const vntId = addVntJson.vantage.id;

    // Speedtest persistence
    store.addSpeedtest({
      id: "spd-1",
      ts: Date.now(),
      provider: "cloudflare",
      downloadMbps: 512.4,
      uploadMbps: 42.1,
      idleLatencyMs: 12.3,
      idleJitterMs: 1.1,
      loadedDownLatencyMs: 28.4,
      loadedUpLatencyMs: 19.2,
      bufferbloatGrade: "A",
      serverLocation: "SFO",
      durationMs: 6500,
    });
    expect(store.listSpeedtests(5)).toHaveLength(1);

    // Demo snapshot must redact service names/URLs and remote vantage targets
    const demoSnapRes = await app.handleRequest(new Request("http://localhost/api/snapshot?demo=1"));
    const demoSnap = (await demoSnapRes.json()) as {
      services: Array<{ name: string; url: string; healthUrl: string | null }>;
      traceVantages: Array<{ kind: string; label: string; sshTarget: string | null }>;
    };
    expect(demoSnap.services[0].name).toBe("SERVICE-01");
    expect(demoSnap.services[0].url).not.toContain("internal.example");
    expect(demoSnap.services[0].healthUrl).toBeNull();
    const remoteV = demoSnap.traceVantages.find((v) => v.kind === "ssh");
    expect(remoteV?.label).toBe("REMOTE-VANTAGE-01");
    expect(remoteV?.sshTarget).toBe("probe@demo-node-01");

    // Demo trace run
    const demoTraceRes = await app.handleRequest(
      new Request("http://localhost/api/trace/run?demo=1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "1.1.1.1", cycles: 3, vantageIds: ["local", vntId] }),
      }),
    );
    expect(demoTraceRes.status).toBe(200);
    const demoTrace = (await demoTraceRes.json()) as {
      ok: boolean;
      results: Array<{ ok: boolean; hops: unknown[] }>;
    };
    expect(demoTrace.ok).toBe(true);
    expect(demoTrace.results).toHaveLength(2);
    expect(demoTrace.results[0].hops.length).toBeGreaterThan(0);

    // Demo live SSE stream endpoint + invalid target check
    const badStream = await app.handleRequest(
      new Request("http://localhost/api/trace/stream?target=1.1.1.1;id"),
    );
    expect(badStream.status).toBe(400);

    const streamCtrl = new AbortController();
    const streamRes = await app.handleRequest(
      new Request("http://localhost/api/trace/stream?target=1.1.1.1&vantages=local&demo=1", {
        signal: streamCtrl.signal,
      }),
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");
    const reader = streamRes.body!.getReader();
    const firstChunk = await reader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    expect(firstText).toContain("event: trace");
    expect(firstText).toContain('"streaming":true');
    streamCtrl.abort();
    await reader.cancel().catch(() => {});

    // Cleanup deletes
    const delVnt = await app.handleRequest(
      new Request(`http://localhost/api/trace/vantages/${encodeURIComponent(vntId)}`, { method: "DELETE" }),
    );
    expect(delVnt.status).toBe(200);
    const delSvc = await app.handleRequest(
      new Request(`http://localhost/api/services/${encodeURIComponent(svcId)}`, { method: "DELETE" }),
    );
    expect(delSvc.status).toBe(200);

    app.aggregator.shutdown();
    store.close();
  });
});
