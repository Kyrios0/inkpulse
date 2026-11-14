import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";

import type { ActivityReport } from "../../../packages/contracts/src/activity.js";

// Windows-only: one hidden PowerShell answers "<idleSeconds> <locked>" per line; it must run in the user session.
const helperScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Diagnostics; using System.Runtime.InteropServices;
public static class InkPulseActivity {
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int infoClass, out IntPtr buffer, out int bytes);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr memory);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  public static string Foreground() {
    try {
      uint id; GetWindowThreadProcessId(GetForegroundWindow(), out id);
      return id == 0 ? "" : Process.GetProcessById((int)id).ProcessName;
    } catch { return ""; }
  }
  public static long IdleSeconds() {
    var info = new LASTINPUTINFO(); info.cbSize = (uint)Marshal.SizeOf(info);
    if (!GetLastInputInfo(ref info)) return -1;
    return unchecked(GetTickCount() - info.dwTime) / 1000;
  }
  public static int Locked() {
    IntPtr buffer; int bytes;
    if (!WTSQuerySessionInformationW(IntPtr.Zero, -1, 25, out buffer, out bytes)) return -1;
    try {
      if (bytes < 20 || Marshal.ReadInt32(buffer, 0) != 1) return -1;
      int flags = Marshal.ReadInt32(buffer, 16); // WTSINFOEXW: Level, then 8-byte-aligned SessionId, State, Flags.
      return flags == 0 ? 1 : flags == 1 ? 0 : -1;
    } finally { WTSFreeMemory(buffer); }
  }
}
"@
while ($null -ne [Console]::In.ReadLine()) {
  [Console]::Out.WriteLine(('{0} {1} {2}' -f [InkPulseActivity]::IdleSeconds(), [InkPulseActivity]::Locked(), [InkPulseActivity]::Foreground()))
  [Console]::Out.Flush()
}
`;

interface LocalActivity {
  idleSeconds: number;
  locked: boolean;
  foreground?: string;
}

export function parseActivityLine(line: string): LocalActivity | undefined {
  // -1 idle (GetLastInputInfo failed) is rejected; an unknown lock state (-1) falls back to idle time.
  const match = /^(\d+) (-?1|0)(?: (.+))?$/.exec(line.trim());
  if (!match) return undefined;
  return { idleSeconds: Number(match[1]), locked: match[2] === "1", ...(match[3] ? { foreground: match[3] } : {}) };
}

export function classifyActivity(activity: LocalActivity, presentWithinSeconds: number,
  awayAfterIdleSeconds: number): ActivityReport {
  if (activity.locked || activity.idleSeconds >= awayAfterIdleSeconds) return { presence: "away" };
  if (activity.idleSeconds <= presentWithinSeconds) return { presence: "present" };
  return { presence: "transition" };
}

function configuredSeconds(name: string, fallback: number, minimum: number, maximum: number): number {
  const raw = process.env[name] ?? String(fallback);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(`Invalid ${name}`);
  return value;
}

export class ActivityProbe {
  private child: ChildProcessWithoutNullStreams | undefined;
  private lines: Interface | undefined;
  private pending: ((line: string | undefined) => void) | undefined;
  foreground: string | undefined;

  private readonly presentWithinSeconds = configuredSeconds("INKPULSE_PRESENT_WITHIN_SECONDS", 120, 10, 3_600);
  private readonly awayAfterIdleSeconds = configuredSeconds("INKPULSE_AWAY_AFTER_IDLE_SECONDS", 600, 60, 86_400);

  constructor(private readonly timeoutMilliseconds = 10_000) {
    if (this.presentWithinSeconds >= this.awayAfterIdleSeconds) {
      throw new Error("INKPULSE_PRESENT_WITHIN_SECONDS must be less than INKPULSE_AWAY_AFTER_IDLE_SECONDS");
    }
  }

  // Undefined when unavailable (non-Windows, helper failure); raw idle/lock values never leave this process.
  async read(): Promise<ActivityReport | undefined> {
    if (process.platform !== "win32") return undefined;
    try {
      const child = this.child ?? this.start();
      const line = await new Promise<string | undefined>((resolve) => {
        const timer = setTimeout(() => {
          this.pending = undefined;
          resolve(undefined);
        }, this.timeoutMilliseconds);
        this.pending = (value) => {
          clearTimeout(timer);
          this.pending = undefined;
          resolve(value);
        };
        child.stdin.write("\n");
      });
      const local = line === undefined ? undefined : parseActivityLine(line);
      if (!local) this.stop();
      this.foreground = local?.foreground;
      return local ? classifyActivity(local, this.presentWithinSeconds, this.awayAfterIdleSeconds) : undefined;
    } catch {
      this.stop();
      return undefined;
    }
  }

  stop(): void {
    this.lines?.close();
    this.child?.kill();
    this.child = undefined;
    this.lines = undefined;
    this.pending?.(undefined);
  }

  private start(): ChildProcessWithoutNullStreams {
    const encoded = Buffer.from(helperScript, "utf16le").toString("base64");
    const child = spawn("powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stderr.resume();
    child.once("error", () => this.stop());
    child.once("exit", () => {
      if (this.child === child) this.stop();
    });
    child.stdin.on("error", () => this.stop());
    this.lines = createInterface({ input: child.stdout });
    this.lines.on("line", (line) => this.pending?.(line));
    this.child = child;
    return child;
  }
}
