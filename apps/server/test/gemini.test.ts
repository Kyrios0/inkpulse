import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import { createMockDashboardData } from "../src/data.js";
import { aiUsageFingerprint, renderOverview, renderPageSet } from "../src/renderer.js";
import { createInkPulseServer } from "../src/server.js";
import type { CodexUsageReport } from "../../../packages/contracts/src/codex.js";

test("AI ingest accepts a combined Codex and Gemini batch with one write token", async context => {
  const data = createMockDashboardData();
  const pages = await renderPageSet(data);
  const accepted: Array<[string, CodexUsageReport]> = [];
  const server = createInkPulseServer(pages, {
    displayToken: "display", aiIngestToken: "ai-usage",
    onAiUsage: async (provider, report) => { accepted.push([provider, report]); },
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const report = { schemaVersion: 1, measuredAt: new Date().toISOString(), windows: data.gemini!.windows, thirdParty: data.gemini!.thirdParty };
  const codexReport = { schemaVersion: 1, measuredAt: report.measuredAt, windows: data.codex.windows };
  const batch = { schemaVersion: 1, reports: { codex: codexReport, gemini: report } };
  const put = (token: string, value: unknown, path = "/api/v1/metrics/codex") => fetch(base + path, {
    method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
  for (const token of ["", "display", "gemini"]) assert.equal((await put(token, batch)).status, 401);
  assert.equal((await put("ai-usage", batch)).status, 204);
  assert.deepEqual(accepted, [["codex", codexReport], ["gemini", report]]);
  assert.equal((await put("ai-usage", report, "/api/v1/metrics/gemini")).status, 204);
  assert.equal((await put("ai-usage", { ...batch, reports: { ...batch.reports, gemini: { ...report, windows: [{ ...report.windows[0], usedPercent: 101 }] } } })).status, 400);
  assert.equal((await put("ai-usage", { ...batch, reports: { ...batch.reports, gemini: { ...report, thirdParty: [{ ...report.thirdParty![0], usedPercent: 101 }] } } })).status, 400);
  assert.equal((await put("ai-usage", { ...batch, reports: { ...batch.reports, gemini: { ...report, thirdParty: [report.thirdParty![0], report.thirdParty![0]] } } })).status, 400);
  assert.equal(accepted.length, 3);
  assert.equal((await put("ai-usage", { ...batch, reports: { claude: report } })).status, 400);
  assert.equal((await put("ai-usage", { ...batch, reports: { other: report } })).status, 400);
  assert.equal((await fetch(base + "/api/v1/display/manifest", { headers: { Authorization: "Bearer ai-usage" } })).status, 401);
  assert.equal(pages.pages.get("overview")?.title, "Overview");
});

test("AI renderer handles absent Gemini, independently stale headers, and 3p fingerprints", async () => {
  const data = createMockDashboardData();
  const baseFp = aiUsageFingerprint(data);
  const changed5h = structuredClone(data);
  changed5h.gemini!.thirdParty![0]!.usedPercent = 50;
  assert.notEqual(aiUsageFingerprint(changed5h), baseFp);
  const changedWk = structuredClone(data);
  changedWk.gemini!.thirdParty![1]!.usedPercent = 50;
  assert.notEqual(aiUsageFingerprint(changedWk), baseFp);

  const stale = structuredClone(data);
  stale.codex.collectorOnline = false;
  stale.gemini!.collectorOnline = false;
  const staleSvg = renderOverview(stale);
  assert.equal((staleSvg.match(/>AS OF</g) ?? []).length, 2);
  assert.ok(staleSvg.includes(">5H<") && staleSvg.includes(">WK<"));

  delete data.gemini;
  const absent = await renderPageSet(data);
  data.codex.collectorOnline = false;
  data.codex.windows = [];
  const empty = await renderPageSet(data);
  assert.notEqual(absent.pages.get("overview")?.version, empty.pages.get("overview")?.version);
  assert.equal(empty.pages.size, 2);
});
