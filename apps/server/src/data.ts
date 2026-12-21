export interface StockQuote {
  symbol: string;
  name: string;
  price: number;
  change: number;
  changePercent: number;
  previousClose: number;
  points: number[];
  updatedAt: string;
}

import type { CodexUsageWindow, UsageCredits } from "../../../packages/contracts/src/codex.js";
import type { BatteryReport } from "../../../packages/contracts/src/battery.js";
import type { HealthReport } from "../../../packages/contracts/src/health.js";

export interface CodexUsage {
  windows: CodexUsageWindow[];
  thirdParty?: CodexUsageWindow[];
  credits?: UsageCredits;
  measuredAt: string;
  receivedAt: string | null;
  collectorOnline: boolean;
}

export interface StockSourceStatus {
  provider: string;
  fetchedAt: string;
  stale: boolean;
}

export interface DashboardData {
  timeZone: string;
  stocks: StockQuote[];
  stockSource: StockSourceStatus;
  codex: CodexUsage;
  gemini?: CodexUsage;
  battery?: BatteryReport & { collectorOnline: boolean };
  health?: HealthReport & { collectorOnline: boolean };
  generatedAt: string;
}

export function createMockDashboardData(
  now = new Date("2026-09-21T12:00:00Z"),
): DashboardData {
  const generatedAt = now.toISOString();

  return {
    timeZone: "UTC",
    generatedAt,
    battery: { schemaVersion: 1, measuredAt: generatedAt, collectorOnline: true, devices: [
      { id: "phone", percent: 60, connected: true, observedAt: generatedAt },
      { id: "watch", percent: 70, connected: true, observedAt: generatedAt },
      { id: "headphones", percent: 90, connected: true, observedAt: generatedAt },
    ] },
    health: { schemaVersion: 1, measuredAt: generatedAt, collectorOnline: true, status: "ok", reasons: [],
      cpuPercent: 14, contextSwitchesPerSecond: 31_000, interruptsPerSecond: 12_000, dpcPercent: 0.3,
      uptimeSeconds: 2 * 86_400 + 3_600, freeMemoryMb: 21_000, compressedMemoryMb: 1_200,
      processes: [
        { name: "chrome", percentOfCore: 22, foreground: true, flagged: false },
        { name: "dwm", percentOfCore: 9, foreground: false, flagged: false },
        { name: "node", percentOfCore: 6, foreground: false, flagged: false },
      ] },
    stockSource: {
      provider: "mock",
      fetchedAt: generatedAt,
      stale: false,
    },
    stocks: [
      // Fictional fixtures, independent of any configured production watchlist.
      quote("DEMOA", "Example Alpha", 168.42, 1.18, 0.71, [
        166, 167, 166.5, 167.8, 167.4, 168, 168.42,
      ], generatedAt),
      quote("DEMOB", "Example Beta", 302.17, -1.84, -0.61, [
        305, 303, 304, 302, 303, 301, 302.17,
      ], generatedAt),
      quote("DEMOC", "Example Gamma", 761.36, 14.62, 1.96, [
        747, 752, 749, 755, 753, 758, 761.36,
      ], generatedAt),
      quote("DEMOD", "Example Delta", 157.91, -0.63, -0.40, [
        159, 158.5, 159, 158, 158.5, 157.7, 157.91,
      ], generatedAt),
      quote("DEMOE", "Example Epsilon", 82.54, 0.37, 0.45, [
        82.1, 82.3, 82.2, 82.4, 82.3, 82.5, 82.54,
      ], generatedAt),
    ],
    gemini: {
      collectorOnline: true,
      measuredAt: generatedAt,
      receivedAt: generatedAt,
      windows: [
        { id: "primary", label: "5-hour window", usedPercent: 22, windowDurationMinutes: 300,
          resetsAt: new Date(now.getTime() + 1.8 * 60 * 60 * 1000).toISOString() },
        { id: "secondary", label: "Weekly window", usedPercent: 48, windowDurationMinutes: 10_080,
          resetsAt: new Date(now.getTime() + 5.4 * 24 * 60 * 60 * 1000).toISOString() },
      ],
      thirdParty: [
        { id: "primary", label: "5-hour window", usedPercent: 18, windowDurationMinutes: 300, resetsAt: null },
        { id: "secondary", label: "Weekly window", usedPercent: 35, windowDurationMinutes: 10_080, resetsAt: null },
      ],
    },
    codex: {
      collectorOnline: true,
      measuredAt: generatedAt,
      receivedAt: generatedAt,
      windows: [
        {
          id: "primary",
          label: "5-hour window",
          usedPercent: 37,
          windowDurationMinutes: 300,
          resetsAt: new Date(now.getTime() + 2.4 * 60 * 60 * 1000).toISOString(),
        },
        {
          id: "secondary",
          label: "Weekly window",
          usedPercent: 64,
          windowDurationMinutes: 10_080,
          resetsAt: new Date(now.getTime() + 3.2 * 24 * 60 * 60 * 1000).toISOString(),
        },
      ],
    },
  };
}

function quote(
  symbol: string,
  name: string,
  price: number,
  change: number,
  changePercent: number,
  points: number[],
  updatedAt: string,
): StockQuote {
  return {
    symbol,
    name,
    price,
    change,
    changePercent,
    previousClose: price - change,
    points,
    updatedAt,
  };
}
