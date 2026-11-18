import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHealthReport } from "../../../packages/contracts/src/health.js";
import {
  baseProcessName, buildHealthReport, classifyHealth, defaultStreaks, healthThresholds, parseHelperLine,
  type HealthSample,
} from "../src/health.js";

const thresholds = healthThresholds({});
const quiet: HealthSample = { cpuPercent: 10, contextSwitchesPerSecond: 20_000, interruptsPerSecond: 9_000,
  dpcPercent: 0.2, uptimeSeconds: 3_600, freeMemoryMb: 20_000, compressedMemoryMb: 500,
  processes: [{ name: "crosvm", percentOfCore: 5 }] };
const hog = (percentOfCore: number, name = "crosvm"): HealthSample => ({ ...quiet, processes: [{ name, percentOfCore }] });

test("a background process must stay over the limit for consecutive cycles to turn bad", () => {
  let streaks = defaultStreaks();
  const outcomes = [97, 95, 90].map(percent => {
    const result = classifyHealth(hog(percent), undefined, streaks, thresholds);
    streaks = result.streaks;
    return result.status;
  });
  assert.deepEqual(outcomes, ["ok", "ok", "bad"]);
  const recovered = classifyHealth(hog(5), undefined, streaks, thresholds);
  assert.equal(recovered.status, "ok");
  assert.deepEqual(recovered.streaks, defaultStreaks());
});

test("a dip or the foreground app resets the hog streak", () => {
  let streaks = classifyHealth(hog(95), undefined, defaultStreaks(), thresholds).streaks;
  streaks = classifyHealth(hog(79), undefined, streaks, thresholds).streaks;
  assert.equal(classifyHealth(hog(95), undefined, streaks, thresholds).status, "ok");
  let foreground = defaultStreaks();
  for (let cycle = 0; cycle < 5; cycle++) {
    const result = classifyHealth(hog(99, "Game"), "game", foreground, thresholds);
    assert.equal(result.status, "ok");
    foreground = result.streaks;
  }
});

test("sustained context switches and long uptime warn without naming an offender", () => {
  let streaks = defaultStreaks();
  const busy = { ...quiet, contextSwitchesPerSecond: 150_000 };
  const statuses = [1, 2, 3].map(() => {
    const result = classifyHealth(busy, undefined, streaks, thresholds);
    streaks = result.streaks;
    return result;
  });
  assert.deepEqual(statuses.map(result => result.status), ["ok", "ok", "warn"]);
  assert.deepEqual(statuses[2]!.reasons, ["switches"]);
  const old = classifyHealth({ ...quiet, uptimeSeconds: 8 * 86_400 }, undefined, defaultStreaks(), thresholds);
  assert.deepEqual([old.status, old.reasons], ["warn", ["uptime"]]);
});

test("the switches warning latches through brief dips and clears only after a sustained calm", () => {
  let streaks = defaultStreaks();
  const run = (switches: number) => {
    const result = classifyHealth({ ...quiet, contextSwitchesPerSecond: switches }, undefined, streaks, thresholds);
    streaks = result.streaks;
    return result.status;
  };
  assert.deepEqual([150_000, 150_000, 150_000].map(run), ["ok", "ok", "warn"]);
  assert.deepEqual([90_000, 20_000, 150_000, 70_000, 20_000].map(run), ["warn", "warn", "warn", "warn", "warn"]);
  assert.deepEqual([20_000, 20_000, 20_000, 20_000].map(run), ["warn", "warn", "warn", "ok"]);
  assert.deepEqual([90_000, 90_000].map(run), ["ok", "ok"]);
});

test("thresholds come from the environment and reject bad values", () => {
  assert.equal(healthThresholds({ INKPULSE_HEALTH_PROCESS_PERCENT: "50", INKPULSE_HEALTH_UPTIME_DAYS: "3" })
    .uptimeSeconds, 3 * 86_400);
  assert.throws(() => healthThresholds({ INKPULSE_HEALTH_PROCESS_CYCLES: "0" }), /INKPULSE_HEALTH_PROCESS_CYCLES/);
  assert.throws(() => healthThresholds({ INKPULSE_HEALTH_PROCESS_PERCENT: "abc" }), /INKPULSE_HEALTH_PROCESS_PERCENT/);
});

test("helper output parses into per-image maxima and ignores unusable instances", () => {
  const line = "12.5|34000|9000|0.3|90000|20000|-1|chrome=250;chrome#1=300;dwm=20;Idle=3000;bad;n@me=5;evil\\path=9";
  const sample = parseHelperLine(line);
  assert.equal(sample.compressedMemoryMb, null);
  assert.deepEqual(sample.processes, [{ name: "chrome", percentOfCore: 300 }, { name: "dwm", percentOfCore: 20 }]);
  assert.equal(baseProcessName("svchost#12"), "svchost");
  for (const broken of ["", "1|2|3", "x|2|3|4|5|6|7|", "-1|2|3|4|5|6|7|"]) {
    assert.throws(() => parseHelperLine(broken), /Health sample failed/);
  }
});

test("reports carry only image names, and names can be hidden", () => {
  const sample = { ...quiet, processes: [{ name: "crosvm", percentOfCore: 96.4 }, { name: "dwm", percentOfCore: 12 }] };
  const streaks = { ...defaultStreaks(), processes: { crosvm: 2 } };
  const shown = buildHealthReport(sample, "dwm", streaks, thresholds, false).report;
  assert.deepEqual(shown.processes, [
    { name: "crosvm", percentOfCore: 96, foreground: false, flagged: true },
    { name: "dwm", percentOfCore: 12, foreground: true, flagged: false }]);
  assert.equal(shown.status, "bad");
  const hidden = buildHealthReport(sample, undefined, streaks, thresholds, true).report;
  assert.ok(hidden.processes.every(process => process.name === null));
});

test("health payload validation rejects malformed values and drops unknown fields", () => {
  const valid = buildHealthReport(quiet, undefined, defaultStreaks(), thresholds, false).report;
  assert.deepEqual(parseHealthReport(valid), valid);
  const withExtras = { ...valid, user: "private", processes: [{ ...valid.processes[0], path: "C:\\private", pid: 4 }] };
  assert.deepEqual(parseHealthReport(withExtras), valid);
  const invalid: unknown[] = [
    null, { ...valid, schemaVersion: 2 }, { ...valid, status: "fine" }, { ...valid, reasons: ["other"] },
    { ...valid, reasons: ["uptime", "uptime"] }, { ...valid, cpuPercent: 101 }, { ...valid, dpcPercent: -1 },
    { ...valid, uptimeSeconds: "5" }, { ...valid, measuredAt: "nope" },
    { ...valid, processes: Array.from({ length: 4 }, () => valid.processes[0]) },
    { ...valid, processes: [{ ...valid.processes[0], name: "C:\\Windows\\evil.exe" }] },
    { ...valid, processes: [{ ...valid.processes[0], percentOfCore: 99_999 }] },
    { ...valid, processes: [{ ...valid.processes[0], flagged: "yes" }] },
  ];
  for (const value of invalid) assert.throws(() => parseHealthReport(value), /Invalid health report/);
});
