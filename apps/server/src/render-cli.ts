import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { createMockDashboardData } from "./data.js";
import { renderPageSet } from "./renderer.js";

const outputDirectory = resolve("output", "mock");
// Explicitly opt in: only synthetic fixtures may be published in repository docs.
const publishPreviews = process.argv.includes("--docs");
const docsDirectory = resolve("docs", "previews");
const pageSet = await renderPageSet(createMockDashboardData());

await mkdir(outputDirectory, { recursive: true });
await rm(resolve(outputDirectory, "codex.png"), { force: true });
if (publishPreviews) await mkdir(docsDirectory, { recursive: true });
for (const page of pageSet.pages.values()) {
  const outputPath = resolve(outputDirectory, `${page.id}.png`);
  await writeFile(outputPath, page.png);
  if (publishPreviews) await writeFile(resolve(docsDirectory, `${page.id}.png`), page.png);
  console.log(`${page.id}: ${outputPath} (${page.png.length} bytes)`);
}

// Exercise exception styling without changing the standard healthy preview.
const exceptions = createMockDashboardData();
exceptions.battery!.devices[0]!.percent = 20;
exceptions.battery!.devices[1]!.observedAt = "2026-09-21T11:00:00Z";
exceptions.battery!.devices[2]!.connected = false;
const exceptionPage = (await renderPageSet(exceptions)).pages.get("overview")!;
const exceptionPath = resolve(outputDirectory, "overview-states.png");
await writeFile(exceptionPath, exceptionPage.png);
console.log(`overview-states: ${exceptionPath} (${exceptionPage.png.length} bytes)`);

const mockHealthStates = {
  warn: { status: "warn" as const, reasons: ["uptime" as const], uptimeSeconds: 9 * 86_400 + 7_200 },
  bad: { status: "bad" as const, reasons: ["process" as const],
    processes: [{ name: "crosvm", percentOfCore: 97, foreground: false, flagged: true },
      { name: "chrome", percentOfCore: 40, foreground: true, flagged: false },
      { name: "dwm", percentOfCore: 8, foreground: false, flagged: false }] },
};
for (const [state, change] of Object.entries(mockHealthStates)) {
  const data = createMockDashboardData();
  data.health = { ...data.health!, ...change };
  const page = (await renderPageSet(data)).pages.get("overview")!;
  const path = resolve(outputDirectory, `overview-health-${state}.png`);
  await writeFile(path, page.png);
  console.log(`overview-health-${state}: ${path} (${page.png.length} bytes)`);
}
