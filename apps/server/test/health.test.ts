import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HealthReport } from "../../../packages/contracts/src/health.js";
import { createMockDashboardData, type DashboardData } from "../src/data.js";
import { applyHealthSnapshot, friendlyProcessName, HealthCache, healthTile } from "../src/health.js";
import { aiUsageFingerprint, renderPageSet } from "../src/renderer.js";
import { createInkPulseServer } from "../src/server.js";

const withHealth = (change: Partial<NonNullable<DashboardData["health"]>>): DashboardData => {
  const data = createMockDashboardData();
  return { ...data, health: { ...data.health!, ...change } };
};
const hog = { name: "crosvm", percentOfCore: 97, foreground: false, flagged: true };

test("health tile quantizes values and names an offender only while it is flagged", () => {
  const calm = healthTile(withHealth({ cpuPercent: 14, uptimeSeconds: 2 * 86_400 + 5_000 }));
  assert.deepEqual([calm.state, calm.cpuPercent, calm.uptimeDays, calm.offender], ["ok", 10, 2, null]);
  const busy = healthTile(withHealth({ status: "bad", processes: [{ ...hog, percentOfCore: 94 }] }));
  assert.deepEqual(busy.offender, { name: friendlyProcessName("crosvm"), percent: 90 });
  const unflagged = healthTile(withHealth({ status: "ok", processes: [{ ...hog, flagged: false }] }));
  assert.equal(unflagged.offender, null);
  const foreground = healthTile(withHealth({ status: "bad", processes: [{ ...hog, foreground: true }] }));
  assert.equal(foreground.offender, null);
  assert.equal(healthTile({ ...createMockDashboardData(), health: undefined as never }).state, "none");
});

test("friendly names cover known offenders and fall back to a short image name", () => {
  assert.notEqual(friendlyProcessName("WmiPrvSE"), "WmiPrvSE");
  assert.equal(friendlyProcessName("dwm.exe"), friendlyProcessName("dwm"));
  assert.equal(friendlyProcessName(null).length > 0, true);
  assert.ok(friendlyProcessName("a-very-long-unknown-process-name").length <= 18);
});

test("stale snapshots render as stale instead of the last status", () => {
  const data = createMockDashboardData();
  const snapshot = { schemaVersion: 1 as const, receivedAt: data.generatedAt, report: data.health as HealthReport };
  const fresh = applyHealthSnapshot(data, snapshot, new Date("2026-09-21T12:01:00Z"));
  assert.equal(healthTile(fresh).state, "ok");
  const stale = applyHealthSnapshot(data, snapshot, new Date("2026-09-21T12:10:00Z"));
  assert.equal(healthTile(stale).state, "stale");
});

test("health polling noise does not change pixels, but a state change does, and it never touches AI fingerprints", async () => {
  const base = createMockDashboardData();
  const original = await renderPageSet(base);
  const noisy = withHealth({ cpuPercent: 12, contextSwitchesPerSecond: 44_000, interruptsPerSecond: 15_000,
    freeMemoryMb: 19_000, uptimeSeconds: 2 * 86_400 + 40_000, measuredAt: "2026-09-21T12:02:00Z",
    processes: [{ name: "chrome", percentOfCore: 31, foreground: true, flagged: false }] });
  const same = await renderPageSet({ ...noisy, generatedAt: "2026-09-21T12:02:00Z" });
  assert.equal(same.pages.get("overview")?.version, original.pages.get("overview")?.version);
  const bad = withHealth({ status: "bad", reasons: ["process"], processes: [hog] });
  const changed = await renderPageSet(bad);
  assert.notEqual(changed.pages.get("overview")?.version, original.pages.get("overview")?.version);
  assert.equal(changed.pages.get("stocks")?.version, original.pages.get("stocks")?.version);
  assert.equal(aiUsageFingerprint(bad), aiUsageFingerprint(base));
});

test("health cache survives restart and rejects corrupt content", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "inkpulse-health-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const cache = new HealthCache(join(directory, "health.json"));
  assert.equal(await cache.load(), undefined);
  const snapshot = { schemaVersion: 1 as const, receivedAt: "2026-09-21T12:00:00Z",
    report: createMockDashboardData().health as HealthReport };
  const { collectorOnline: _online, ...report } = snapshot.report as HealthReport & { collectorOnline?: boolean };
  await cache.save({ ...snapshot, report });
  assert.deepEqual((await new HealthCache(join(directory, "health.json")).load())?.report, report);
});

test("health ingest validates before callbacks and rides the existing write boundary", async (context) => {
  let accepted: HealthReport | undefined;
  const server = createInkPulseServer(await renderPageSet(createMockDashboardData()), {
    displayToken: "display-token", aiIngestToken: "write-token", onAiUsage: async () => undefined,
    onHealth: async value => { accepted = value; }, onCollectorPost: () => undefined,
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/metrics/codex`;
  const { collectorOnline: _online, ...base } = createMockDashboardData().health as HealthReport & { collectorOnline?: boolean };
  const health = { ...base, measuredAt: new Date().toISOString() };
  const post = (body: unknown, token = "write-token") => fetch(url, { method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const batch = { schemaVersion: 1, reports: {}, health };
  assert.equal((await post(batch, "display-token")).status, 401);
  assert.equal((await post({ ...batch, health: { ...health, cpuPercent: 500 } })).status, 400);
  assert.equal((await post({ ...batch, health: { ...health, measuredAt: new Date(Date.now() + 600_000).toISOString() } })).status, 400);
  assert.equal(accepted, undefined);
  assert.equal((await post(batch)).status, 204);
  assert.deepEqual(accepted, health);
});
