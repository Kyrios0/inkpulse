import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import {
  parseHealthReport, type HealthProcess, type HealthReason, type HealthReport, type HealthStatus,
} from "../../../packages/contracts/src/health.js";

export interface HealthThresholds {
  processPercent: number;
  processCycles: number;
  switchesPerSecond: number;
  switchCycles: number;
  switchExitPerSecond: number;
  switchExitCycles: number;
  uptimeSeconds: number;
}

export interface HealthStreaks {
  processes: Record<string, number>;
  switches: number;
  switchesActive: boolean;
  switchesQuiet: number;
}

export interface HealthSample {
  cpuPercent: number;
  contextSwitchesPerSecond: number;
  interruptsPerSecond: number;
  dpcPercent: number;
  uptimeSeconds: number;
  freeMemoryMb: number;
  compressedMemoryMb: number | null;
  processes: Array<{ name: string; percentOfCore: number }>;
}

export const defaultStreaks = (): HealthStreaks => ({ processes: {}, switches: 0, switchesActive: false, switchesQuiet: 0 });

export function healthThresholds(env: NodeJS.ProcessEnv = process.env): HealthThresholds {
  const integer = (name: string, fallback: number, minimum: number, maximum: number) => {
    const value = Number(env[name]?.trim() || fallback);
    if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(`Invalid ${name}`);
    return value;
  };
  return {
    processPercent: integer("INKPULSE_HEALTH_PROCESS_PERCENT", 80, 10, 6_400),
    processCycles: integer("INKPULSE_HEALTH_PROCESS_CYCLES", 3, 1, 60),
    switchesPerSecond: integer("INKPULSE_HEALTH_SWITCHES_PER_SECOND", 100_000, 1_000, 10_000_000),
    switchCycles: integer("INKPULSE_HEALTH_SWITCH_CYCLES", 3, 1, 60),
    switchExitPerSecond: integer("INKPULSE_HEALTH_SWITCH_EXIT_PER_SECOND", 60_000, 500, 10_000_000),
    switchExitCycles: integer("INKPULSE_HEALTH_SWITCH_EXIT_CYCLES", 5, 1, 120),
    uptimeSeconds: integer("INKPULSE_HEALTH_UPTIME_DAYS", 7, 1, 365) * 86_400,
  };
}

export function baseProcessName(instance: string): string {
  return instance.replace(/#\d+$/, "");
}

const ignoredInstances = new Set(["_total", "idle", "system", "memory compression", "typeperf"]);

// Sustained hogs (non-foreground process over the limit for N cycles) are bad; the rest only warn.
// The switches warning latches: it enters after N busy cycles and clears only after M cycles below a lower limit.
export function classifyHealth(sample: HealthSample, foreground: string | undefined, previous: HealthStreaks,
  thresholds: HealthThresholds): { status: HealthStatus; reasons: HealthReason[]; streaks: HealthStreaks;
    flagged: Set<string> } {
  const foregroundName = foreground?.toLowerCase();
  const streaks: HealthStreaks = { processes: {}, switches: 0, switchesActive: previous.switchesActive,
    switchesQuiet: previous.switchesQuiet };
  const flagged = new Set<string>();
  for (const process of sample.processes) {
    const key = process.name.toLowerCase();
    if (key === foregroundName || process.percentOfCore < thresholds.processPercent) continue;
    streaks.processes[key] = (previous.processes[key] ?? 0) + 1;
    if (streaks.processes[key]! >= thresholds.processCycles) flagged.add(key);
  }
  streaks.switches = sample.contextSwitchesPerSecond > thresholds.switchesPerSecond ? previous.switches + 1 : 0;
  if (!streaks.switchesActive) {
    streaks.switchesActive = streaks.switches >= thresholds.switchCycles;
    streaks.switchesQuiet = 0;
  } else {
    streaks.switchesQuiet = sample.contextSwitchesPerSecond < thresholds.switchExitPerSecond
      ? previous.switchesQuiet + 1 : 0;
    if (streaks.switchesQuiet >= thresholds.switchExitCycles) {
      streaks.switchesActive = false;
      streaks.switchesQuiet = 0;
    }
  }
  const reasons: HealthReason[] = [];
  if (flagged.size) reasons.push("process");
  if (streaks.switchesActive) reasons.push("switches");
  if (sample.uptimeSeconds > thresholds.uptimeSeconds) reasons.push("uptime");
  const status: HealthStatus = flagged.size ? "bad" : reasons.length ? "warn" : "ok";
  return { status, reasons, streaks, flagged };
}

export function buildHealthReport(sample: HealthSample, foreground: string | undefined, previous: HealthStreaks,
  thresholds: HealthThresholds, hideNames: boolean, measuredAt = new Date()):
  { report: HealthReport; streaks: HealthStreaks } {
  const { status, reasons, streaks, flagged } = classifyHealth(sample, foreground, previous, thresholds);
  const foregroundName = foreground?.toLowerCase();
  const processes: HealthProcess[] = sample.processes.slice(0, 3).map(process => ({
    name: hideNames ? null : process.name,
    percentOfCore: Math.round(process.percentOfCore),
    foreground: process.name.toLowerCase() === foregroundName,
    flagged: flagged.has(process.name.toLowerCase()),
  }));
  const report = parseHealthReport({
    schemaVersion: 1, measuredAt: measuredAt.toISOString(), status, reasons,
    cpuPercent: Math.round(sample.cpuPercent), contextSwitchesPerSecond: Math.round(sample.contextSwitchesPerSecond),
    interruptsPerSecond: Math.round(sample.interruptsPerSecond), dpcPercent: Math.round(sample.dpcPercent * 10) / 10,
    uptimeSeconds: Math.round(sample.uptimeSeconds), freeMemoryMb: Math.round(sample.freeMemoryMb),
    compressedMemoryMb: sample.compressedMemoryMb === null ? null : Math.round(sample.compressedMemoryMb),
    processes,
  });
  return { report, streaks };
}

const helperScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Globalization; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class InkPulseHealth {
  [StructLayout(LayoutKind.Sequential)] struct Value { public uint Status; public double Number; }
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterValue(IntPtr counter, uint format, out uint type, out Value value);
  [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr buffer);
  const uint Double = 0x200; const uint MoreData = 0x800007D2;
  static IntPtr query, cpu, switches, interrupts, dpc, uptime, memory, processes, compression;
  static bool primed;
  static IntPtr Add(string path, bool optional) {
    IntPtr counter;
    if (PdhAddEnglishCounterW(query, path, IntPtr.Zero, out counter) != 0) {
      if (optional) return IntPtr.Zero;
      throw new Exception("counter");
    }
    return counter;
  }
  static string Scalar(IntPtr counter) {
    uint type; Value value;
    if (counter == IntPtr.Zero || PdhGetFormattedCounterValue(counter, Double, out type, out value) != 0 || value.Status != 0) return "-1";
    return value.Number.ToString("R", CultureInfo.InvariantCulture);
  }
  static string Processes() {
    uint size = 0, count = 0;
    if (PdhGetFormattedCounterArrayW(processes, Double, ref size, out count, IntPtr.Zero) != MoreData) return "";
    IntPtr buffer = Marshal.AllocHGlobal((int)size);
    try {
      if (PdhGetFormattedCounterArrayW(processes, Double, ref size, out count, buffer) != 0) return "";
      var list = new List<KeyValuePair<string, double>>();
      for (int i = 0; i < count; i++) {
        IntPtr item = IntPtr.Add(buffer, i * 24);
        if (Marshal.ReadInt32(item, 8) != 0) continue;
        string name = Marshal.PtrToStringUni(Marshal.ReadIntPtr(item));
        double number = BitConverter.Int64BitsToDouble(Marshal.ReadInt64(item, 16));
        if (name != "_Total" && name != "Idle") list.Add(new KeyValuePair<string, double>(name, number));
      }
      list.Sort((a, b) => b.Value.CompareTo(a.Value));
      var text = new StringBuilder();
      for (int i = 0; i < list.Count && i < 12; i++) {
        if (i > 0) text.Append(';');
        text.Append(list[i].Key).Append('=').Append(list[i].Value.ToString("F0", CultureInfo.InvariantCulture));
      }
      return text.ToString();
    } finally { Marshal.FreeHGlobal(buffer); }
  }
  public static void Open() {
    if (PdhOpenQueryW(null, IntPtr.Zero, out query) != 0) throw new Exception("query");
    cpu = Add(@"\Processor(_Total)\% Processor Time", false);
    switches = Add(@"\System\Context Switches/sec", false);
    interrupts = Add(@"\Processor(_Total)\Interrupts/sec", false);
    dpc = Add(@"\Processor(_Total)\% DPC Time", false);
    uptime = Add(@"\System\System Up Time", false);
    memory = Add(@"\Memory\Available MBytes", false);
    processes = Add(@"\Process(*)\% Processor Time", false);
    compression = Add(@"\Process(Memory Compression)\Working Set", true);
    PdhCollectQueryData(query);
  }
  public static string Sample() {
    if (!primed) { Thread.Sleep(1000); primed = true; }
    if (PdhCollectQueryData(query) != 0) return "";
    return string.Join("|", new string[] { Scalar(cpu), Scalar(switches), Scalar(interrupts), Scalar(dpc), Scalar(uptime), Scalar(memory), Scalar(compression), Processes() });
  }
}
"@
[InkPulseHealth]::Open()
while ($null -ne [Console]::In.ReadLine()) {
  [Console]::Out.WriteLine([InkPulseHealth]::Sample())
  [Console]::Out.Flush()
}
`;

export function parseHelperLine(line: string): HealthSample {
  const fields = line.trim().split("|");
  if (fields.length !== 8) throw new Error("Health sample failed");
  const [cpu, switches, interrupts, dpc, uptime, memory, compression] = fields.slice(0, 7).map(Number) as
    [number, number, number, number, number, number, number];
  if ([cpu, switches, interrupts, dpc, uptime, memory].some(value => !Number.isFinite(value) || value < 0)) {
    throw new Error("Health sample failed");
  }
  const processes = (fields[7] ?? "").split(";").flatMap(entry => {
    const split = entry.lastIndexOf("=");
    const percentOfCore = Number(entry.slice(split + 1));
    const name = baseProcessName(entry.slice(0, split));
    return split > 0 && Number.isFinite(percentOfCore) && percentOfCore >= 0 &&
      !ignoredInstances.has(name.toLowerCase()) && /^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,39}$/.test(name) ?
      [{ name, percentOfCore }] : [];
  });
  const best = new Map<string, number>();
  for (const { name, percentOfCore } of processes) best.set(name, Math.max(best.get(name) ?? 0, percentOfCore));
  return {
    cpuPercent: Math.min(100, cpu), contextSwitchesPerSecond: switches, interruptsPerSecond: interrupts,
    dpcPercent: Math.min(100, dpc), uptimeSeconds: uptime, freeMemoryMb: memory,
    compressedMemoryMb: compression >= 0 ? compression / 1_048_576 : null,
    processes: [...best].map(([name, percentOfCore]) => ({ name, percentOfCore }))
      .sort((a, b) => b.percentOfCore - a.percentOfCore),
  };
}

// One long-lived PowerShell holds a PDH query, so each cycle is a counter read, not a process spawn.
class HealthSampler {
  private child: ChildProcessWithoutNullStreams | undefined;
  private lines: Interface | undefined;
  private pending: ((line: string | undefined) => void) | undefined;

  async read(): Promise<HealthSample> {
    const child = this.child ?? this.start();
    const line = await new Promise<string | undefined>(resolve => {
      const timer = setTimeout(() => resolve(undefined), 20_000);
      this.pending = value => { clearTimeout(timer); this.pending = undefined; resolve(value); };
      child.stdin.write("\n");
    });
    if (line === undefined) {
      this.stop();
      throw new Error("PC health sampling failed");
    }
    try { return parseHelperLine(line); }
    catch (error) { this.stop(); throw error; }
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
    child.once("exit", () => { if (this.child === child) this.stop(); });
    child.stdin.on("error", () => this.stop());
    this.lines = createInterface({ input: child.stdout });
    this.lines.on("line", line => this.pending?.(line));
    this.child = child;
    return child;
  }
}

export class HealthProbe {
  private readonly sampler = new HealthSampler();
  private streaks = defaultStreaks();
  private readonly thresholds = healthThresholds();
  private readonly hideNames = /^(on|1|true)$/i.test(process.env.INKPULSE_HEALTH_HIDE_NAMES?.trim() ?? "");

  static enabled(): boolean {
    return process.platform === "win32" && !/^(off|0|false)$/i.test(process.env.INKPULSE_HEALTH?.trim() ?? "");
  }

  async read(foreground: string | undefined): Promise<HealthReport | undefined> {
    if (!HealthProbe.enabled()) return undefined;
    const { report, streaks } = buildHealthReport(await this.sampler.read(), foreground, this.streaks,
      this.thresholds, this.hideNames);
    this.streaks = streaks;
    return report;
  }

  stop(): void {
    this.sampler.stop();
  }
}
