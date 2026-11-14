import { isIsoDate, isRecord } from "./validate.js";

export const HEALTH_STATUSES = ["ok", "warn", "bad"] as const;
export type HealthStatus = typeof HEALTH_STATUSES[number];
export const HEALTH_REASONS = ["process", "switches", "uptime"] as const;
export type HealthReason = typeof HEALTH_REASONS[number];

// Only image names cross to the server: no paths, PIDs, command lines, or user names.
export interface HealthProcess {
  name: string | null;
  percentOfCore: number;
  foreground: boolean;
  flagged: boolean;
}

export interface HealthReport {
  schemaVersion: 1;
  measuredAt: string;
  status: HealthStatus;
  reasons: HealthReason[];
  cpuPercent: number;
  contextSwitchesPerSecond: number;
  interruptsPerSecond: number;
  dpcPercent: number;
  uptimeSeconds: number;
  freeMemoryMb: number;
  compressedMemoryMb: number | null;
  processes: HealthProcess[];
}

const processName = /^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,39}$/;

function number(value: unknown, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maximum;
}

export function parseHealthReport(value: unknown): HealthReport {
  const invalid = () => new Error("Invalid health report");
  if (!isRecord(value) || value.schemaVersion !== 1 || !isIsoDate(value.measuredAt) ||
      !HEALTH_STATUSES.includes(value.status as HealthStatus) || !Array.isArray(value.reasons) ||
      value.reasons.length > HEALTH_REASONS.length ||
      !value.reasons.every(reason => HEALTH_REASONS.includes(reason as HealthReason)) ||
      new Set(value.reasons).size !== value.reasons.length ||
      !number(value.cpuPercent, 100) || !number(value.contextSwitchesPerSecond, 1e9) ||
      !number(value.interruptsPerSecond, 1e9) || !number(value.dpcPercent, 100) ||
      !number(value.uptimeSeconds, 1e9) || !number(value.freeMemoryMb, 1e7) ||
      !(value.compressedMemoryMb === null || number(value.compressedMemoryMb, 1e7)) ||
      !Array.isArray(value.processes) || value.processes.length > 3) throw invalid();
  const processes = value.processes.map((entry): HealthProcess => {
    if (!isRecord(entry) || !(entry.name === null || (typeof entry.name === "string" && processName.test(entry.name))) ||
        !number(entry.percentOfCore, 12_800) || typeof entry.foreground !== "boolean" ||
        typeof entry.flagged !== "boolean") throw invalid();
    return { name: entry.name, percentOfCore: entry.percentOfCore, foreground: entry.foreground,
      flagged: entry.flagged };
  });
  return {
    schemaVersion: 1, measuredAt: value.measuredAt, status: value.status as HealthStatus,
    reasons: value.reasons as HealthReason[], cpuPercent: value.cpuPercent,
    contextSwitchesPerSecond: value.contextSwitchesPerSecond, interruptsPerSecond: value.interruptsPerSecond,
    dpcPercent: value.dpcPercent, uptimeSeconds: value.uptimeSeconds, freeMemoryMb: value.freeMemoryMb,
    compressedMemoryMb: value.compressedMemoryMb, processes,
  };
}
