import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeAntigravityUsage } from "../src/antigravity.js";

const now = new Date("2026-12-20T20:00:00Z");

function samplePayload(groups: unknown, status = "SUCCESS") {
  return {
    conversation_id: "should-not-leak",
    status,
    response: "private text",
    duration_seconds: 0,
    num_turns: 0,
    command: {
      name: "usage",
      data: {
        groups,
      },
    },
  };
}

test("Antigravity normalizes only Gemini Models quota buckets", () => {
  const result = normalizeAntigravityUsage(samplePayload([
    {
      name: "Gemini Models",
      description: "Models within this group: Gemini",
      buckets: [
        {
          id: "gemini-weekly",
          window: "weekly",
          remaining_fraction: 0.88,
          reset_time: "2026-12-27T17:37:26Z",
        },
        {
          id: "gemini-5h",
          window: "5h",
          remaining_fraction: 0.525,
          reset_time: "2026-12-20T22:37:26Z",
        },
      ],
    },
    {
      name: "Claude and GPT models",
      buckets: [
        { id: "3p-weekly", window: "weekly", remaining_fraction: 0.1 },
        { id: "3p-5h", window: "5h", remaining_fraction: 0.2 },
      ],
    },
  ]), now);

  assert.equal(result.measuredAt, now.toISOString());
  assert.deepEqual(Object.keys(result).sort(), ["measuredAt", "schemaVersion", "windows"]);
  assert.equal(result.windows.length, 2);
  assert.equal(result.windows[0]?.id, "primary");
  assert.equal(result.windows[0]?.label, "5-hour window");
  assert.ok(Math.abs(result.windows[0]!.usedPercent - 47.5) < 1e-9);
  assert.equal(result.windows[0]?.resetsAt, "2026-12-20T22:37:26.000Z");
  assert.equal(result.windows[1]?.id, "secondary");
  assert.equal(result.windows[1]?.label, "Weekly window");
  assert.ok(Math.abs(result.windows[1]!.usedPercent - 12) < 1e-9);
  assert.equal(result.windows[1]?.resetsAt, "2026-12-27T17:37:26.000Z");
  assert.ok(!JSON.stringify(result).includes("should-not-leak"));
  assert.ok(!JSON.stringify(result).includes("private text"));
});

test("Antigravity handles missing reset time and single bucket", () => {
  const result = normalizeAntigravityUsage(samplePayload([
    {
      name: "Gemini Models",
      buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 1 }],
    },
  ]), now);
  assert.deepEqual(result.windows, [{
    id: "secondary",
    label: "Weekly window",
    usedPercent: 0,
    windowDurationMinutes: 10_080,
    resetsAt: null,
  }]);
});

test("Antigravity rejects failed, missing, or invalid responses", () => {
  assert.throws(() => normalizeAntigravityUsage(samplePayload([], "ERROR"), now));
  assert.throws(() => normalizeAntigravityUsage(samplePayload([]), now));
  assert.throws(() => normalizeAntigravityUsage(samplePayload([
    { name: "Gemini Models", buckets: [] },
  ]), now));
  assert.throws(() => normalizeAntigravityUsage(samplePayload([
    { name: "Gemini Models", buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 1.2 }] },
  ]), now));
  assert.throws(() => normalizeAntigravityUsage(samplePayload([
    { name: "Gemini Models", buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.5, reset_time: "nope" }] },
  ]), now));
  assert.throws(() => normalizeAntigravityUsage(null, now));
});
