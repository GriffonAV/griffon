import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SCHEDULED_MESSAGE_LIMIT_BYTES,
  scheduledResultStatus,
} from "./scheduledResult.ts";

function scanResult(threatCount: number): string {
  return JSON.stringify({
    message: "Scan completed",
    total_scanned: threatCount,
    total_skipped: 0,
    total_errors: 0,
    total_threats: threatCount,
    time_taken: 0.1,
    threats: Array.from({ length: threatCount }, (_, index) => ({
      path: `/tmp/griffon-fixtures/eicar_${index}.com`,
      name: "EICAR-Test-File",
      severity: "High",
    })),
  });
}

// Mirrors the daemon: keep at most the limit, cut on a character boundary.
function truncateLikeDaemon(message: string): string {
  const bytes = new TextEncoder().encode(message);
  if (bytes.length <= SCHEDULED_MESSAGE_LIMIT_BYTES) return message;
  return new TextDecoder()
    .decode(bytes.slice(0, SCHEDULED_MESSAGE_LIMIT_BYTES))
    .replace(/�+$/, "");
}

test("a small scan result is complete", () => {
  assert.equal(scheduledResultStatus(scanResult(3)), "complete");
});

test("a scan result cut by the daemon storage limit is reported as truncated", () => {
  const full = scanResult(60);
  assert.ok(new TextEncoder().encode(full).length > SCHEDULED_MESSAGE_LIMIT_BYTES);

  const stored = truncateLikeDaemon(full);
  assert.throws(() => JSON.parse(stored));
  assert.equal(scheduledResultStatus(stored), "truncated");
});

test("a multi-byte message cut below the limit is still reported as truncated", () => {
  // One ASCII byte shifts the two-byte characters so the limit splits one.
  const stored = truncateLikeDaemon("a" + "é".repeat(SCHEDULED_MESSAGE_LIMIT_BYTES));
  assert.ok(new TextEncoder().encode(stored).length < SCHEDULED_MESSAGE_LIMIT_BYTES);
  assert.equal(scheduledResultStatus(stored), "truncated");
});

test("malformed JSON under the limit is reported as invalid", () => {
  assert.equal(scheduledResultStatus('{"threats": ['), "invalid");
});

test("plain text output is complete", () => {
  assert.equal(scheduledResultStatus("Database is up to date"), "complete");
});
