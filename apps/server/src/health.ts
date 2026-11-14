import { parseHealthReport, type HealthReport, type HealthStatus } from "../../../packages/contracts/src/health.js";
import { isIsoDate, isRecord } from "../../../packages/contracts/src/validate.js";
import type { DashboardData } from "./data.js";
import { JsonFile } from "./json-file.js";

export interface HealthSnapshot { schemaVersion: 1; receivedAt: string; report: HealthReport }

export function applyHealthSnapshot(data: DashboardData, snapshot: HealthSnapshot, now = new Date(),
  staleSeconds = 180): DashboardData {
  return { ...data, health: { ...snapshot.report,
    collectorOnline: now.getTime() - Date.parse(snapshot.report.measuredAt) <= staleSeconds * 1_000 } };
}

export class HealthCache extends JsonFile<HealthSnapshot> {
  constructor(path: string) {
    super(path, value => {
      if (!isRecord(value) || value.schemaVersion !== 1 || !isIsoDate(value.receivedAt)) {
        throw new Error("Invalid health cache");
      }
      return { schemaVersion: 1, receivedAt: value.receivedAt, report: parseHealthReport(value.report) };
    });
  }
}

const friendlyNames: Record<string, string> = {
  crosvm: "Android VM",
  bstrace: "BsTrace",
  crossdeviceservice: "Phone Link",
  samsungmagiciansvc: "Samsung Magician",
  "nzxt cam": "NZXT CAM",
  cam_helper: "NZXT CAM",
  wmiprvse: "WMI Host",
  dwm: "Desktop Compositor",
};

export function friendlyProcessName(name: string | null): string {
  if (name === null) return "Background app";
  const known = friendlyNames[name.toLowerCase().replace(/\.exe$/, "")];
  if (known) return known;
  const clean = name.replace(/\.exe$/i, "");
  return clean.length > 18 ? clean.slice(0, 17) + "…" : clean;
}

export interface HealthTile {
  state: HealthStatus | "stale" | "none";
  uptimeDays: number | null;
  cpuPercent: number | null;
  offender: { name: string; percent: number } | null;
  measuredAt: string | null;
}

// Display values only: CPU in 10% steps, uptime in whole days, and an offender only while it is flagged.
export function healthTile(data: DashboardData): HealthTile {
  const health = data.health;
  if (!health) return { state: "none", uptimeDays: null, cpuPercent: null, offender: null, measuredAt: null };
  const worst = health.processes.filter(process => process.flagged && !process.foreground)
    .sort((a, b) => b.percentOfCore - a.percentOfCore)[0];
  return {
    state: health.collectorOnline ? health.status : "stale",
    uptimeDays: Math.floor(health.uptimeSeconds / 86_400),
    cpuPercent: Math.round(health.cpuPercent / 10) * 10,
    offender: worst ? { name: friendlyProcessName(worst.name), percent: Math.round(worst.percentOfCore / 10) * 10 } : null,
    measuredAt: health.measuredAt,
  };
}
