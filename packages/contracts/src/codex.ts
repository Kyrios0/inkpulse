import { isIsoDate, isRecord } from "./validate.js";

export interface CodexUsageWindow {
  id: "primary" | "secondary";
  label: string;
  usedPercent: number;
  windowDurationMinutes: number | null;
  resetsAt: string | null;
}

export interface CodexUsageReport {
  schemaVersion: 1;
  measuredAt: string;
  timeZone?: string;
  windows: CodexUsageWindow[];
  thirdParty?: CodexUsageWindow[];
  credits?: UsageCredits;
}

export interface UsageCredits {
  usedPercent: number;
  measuredAt: string;
}

export function parseCodexUsageReport(value: unknown): CodexUsageReport {
  if (!isRecord(value)) throw new Error("Invalid Codex usage report root");
  const report = value as Partial<CodexUsageReport>;
  if (
    report.schemaVersion !== 1 ||
    !isIsoDate(report.measuredAt) ||
    (report.timeZone !== undefined && !isTimeZone(report.timeZone)) ||
    !isWindowList(report.windows) ||
    (report.thirdParty !== undefined && !isWindowList(report.thirdParty)) ||
    (report.credits !== undefined && !isUsageCredits(report.credits))
  ) {
    throw new Error("Invalid Codex usage report");
  }

  return report as CodexUsageReport;
}

function isWindowList(value: unknown): value is CodexUsageWindow[] {
  if (!Array.isArray(value) || value.length > 2 || !value.every(isUsageWindow)) return false;
  if (new Set(value.map((window) => window.id)).size !== value.length) {
    throw new Error("Codex usage window IDs must be unique");
  }
  return true;
}

function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function isUsageCredits(value: unknown): value is UsageCredits {
  if (!isRecord(value)) return false;
  const credits = value as Partial<UsageCredits>;
  return typeof credits.usedPercent === "number" && Number.isFinite(credits.usedPercent) &&
    credits.usedPercent >= 0 && credits.usedPercent <= 100 && isIsoDate(credits.measuredAt);
}

function isUsageWindow(value: unknown): value is CodexUsageWindow {
  if (!isRecord(value)) return false;
  const window = value as Partial<CodexUsageWindow>;
  return (
    (window.id === "primary" || window.id === "secondary") &&
    typeof window.label === "string" &&
    window.label.length >= 1 &&
    window.label.length <= 40 &&
    typeof window.usedPercent === "number" &&
    Number.isFinite(window.usedPercent) &&
    window.usedPercent >= 0 &&
    window.usedPercent <= 100 &&
    (window.windowDurationMinutes === null ||
      (typeof window.windowDurationMinutes === "number" &&
        Number.isInteger(window.windowDurationMinutes) &&
        window.windowDurationMinutes > 0)) &&
    (window.resetsAt === null || isIsoDate(window.resetsAt))
  );
}
