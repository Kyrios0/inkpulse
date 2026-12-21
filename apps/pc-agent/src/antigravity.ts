import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import type { UsageReport, UsageWindow } from "../../../packages/contracts/src/usage.js";

interface RawBucket {
  id?: unknown;
  window?: unknown;
  remaining_fraction?: unknown;
  reset_time?: unknown;
}

interface RawGroup {
  name?: unknown;
  buckets?: unknown;
}

export function resolveAgyCommand(): string {
  const configured = process.env.INKPULSE_AGY_COMMAND?.trim();
  if (configured) return configured;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const installed = join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe");
    try {
      if (statSync(installed).isFile()) return installed;
    } catch {
      // Fall back to PATH lookup if the default install path is absent.
    }
  }
  return "agy";
}

export async function readGeminiUsage(
  command = resolveAgyCommand(),
  timeoutMilliseconds = 20_000,
): Promise<UsageReport> {
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      command,
      ["usage", "--json"],
      {
        // Agy's 15-minute auto-updater spawns an unhidden console child on Windows 11.
        env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
        timeout: timeoutMilliseconds,
        maxBuffer: 1_048_576,
        windowsHide: true,
      },
      (error, out) => {
        if (error) {
          // Avoid logging raw CLI output or account-bearing paths.
          const err = error as NodeJS.ErrnoException & { killed?: boolean; code?: string | number };
          if (err.killed || err.code === "ETIMEDOUT") {
            reject(new Error("Timed out while reading Gemini usage"));
          } else if (typeof err.code === "number") {
            reject(new Error(`Antigravity usage command exited with code ${err.code}`));
          } else {
            reject(new Error("Could not run Antigravity CLI usage check"));
          }
          return;
        }
        resolve(out);
      },
    );
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("Antigravity CLI returned invalid JSON for usage");
  }
  return normalizeAntigravityUsage(parsed);
}

export function normalizeAntigravityUsage(value: unknown, measuredAt = new Date()): UsageReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid Antigravity usage response");
  }
  const root = value as { status?: unknown; command?: unknown };
  if (root.status !== "SUCCESS") throw new Error("Antigravity usage request did not succeed");
  const command = root.command;
  if (!command || typeof command !== "object" || Array.isArray(command)) {
    throw new Error("Invalid Antigravity usage command payload");
  }
  const cmd = command as { name?: unknown; data?: unknown };
  if (cmd.name !== "usage" || !cmd.data || typeof cmd.data !== "object" || Array.isArray(cmd.data)) {
    throw new Error("Unsupported Antigravity usage payload");
  }
  const groups = (cmd.data as { groups?: unknown }).groups;
  if (!Array.isArray(groups)) throw new Error("Antigravity usage response is missing groups");

  const geminiGroup = groups.find(
    (entry): entry is RawGroup =>
      !!entry && typeof entry === "object" && !Array.isArray(entry) && (entry as RawGroup).name === "Gemini Models",
  );
  if (!geminiGroup || !Array.isArray(geminiGroup.buckets)) {
    throw new Error("Antigravity usage response is missing Gemini Models");
  }

  const windows = parseQuotaWindows(geminiGroup.buckets as RawBucket[], [
    ["primary", "gemini-5h", "5h", "5-hour window", 300],
    ["secondary", "gemini-weekly", "weekly", "Weekly window", 10_080],
  ]);
  if (!windows.length) throw new Error("Antigravity returned no Gemini quota windows");

  const thirdPartyGroup = groups.find(
    (entry): entry is RawGroup =>
      !!entry && typeof entry === "object" && !Array.isArray(entry) && (entry as RawGroup).name === "Claude and GPT models",
  );
  const thirdParty = thirdPartyGroup && Array.isArray(thirdPartyGroup.buckets)
    ? parseQuotaWindows(thirdPartyGroup.buckets as RawBucket[], [
        ["primary", "3p-5h", "5h", "5-hour window", 300],
        ["secondary", "3p-weekly", "weekly", "Weekly window", 10_080],
      ])
    : [];

  return {
    schemaVersion: 1,
    measuredAt: measuredAt.toISOString(),
    windows,
    ...(thirdParty.length ? { thirdParty } : {}),
  };
}

function parseQuotaWindows(
  buckets: RawBucket[],
  defs: ReadonlyArray<readonly [UsageWindow["id"], string, string, string, number]>,
): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const [id, bucketId, windowKey, label, duration] of defs) {
    const bucket = buckets.find(
      entry =>
        !!entry &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        (entry.id === bucketId || entry.window === windowKey),
    );
    if (!bucket) continue;
    const remaining = bucket.remaining_fraction;
    if (typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) {
      throw new Error("Invalid quota remaining fraction");
    }
    const rawReset = bucket.reset_time;
    let resetsAt: string | null = null;
    if (rawReset !== undefined && rawReset !== null && rawReset !== "") {
      if (typeof rawReset !== "string" || !Number.isFinite(Date.parse(rawReset))) {
        throw new Error("Invalid quota reset time");
      }
      resetsAt = new Date(Date.parse(rawReset)).toISOString();
    }
    windows.push({
      id,
      label,
      usedPercent: Math.min(100, Math.max(0, (1 - remaining) * 100)),
      windowDurationMinutes: duration,
      resetsAt,
    });
  }
  return windows;
}
