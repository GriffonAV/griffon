import { test } from "node:test";
import assert from "node:assert/strict";
import { daemonIssueKind, diagnoseDaemonError } from "./daemonDiagnostics.ts";

test("missing socket means the service is not running", () => {
  assert.equal(
    daemonIssueKind("Failed to connect to /run/griffon/griffon.sock: No such file or directory (os error 2)"),
    "not-running",
  );
});

test("refused connection means the service is not responding", () => {
  assert.equal(
    daemonIssueKind("Failed to connect to /run/griffon/griffon.sock: Connection refused (os error 111)"),
    "not-responding",
  );
});

test("permission denied points to the griffon group", () => {
  const diagnosis = diagnoseDaemonError(
    "Failed to connect to /run/griffon/griffon.sock: Permission denied (os error 13)",
    false,
  );
  assert.equal(diagnosis.kind, "permission");
  assert.ok(diagnosis.steps.some((step) => step.command === "sudo usermod -aG griffon $USER"));
});

test("a stopped reader means the connection was lost", () => {
  assert.equal(
    daemonIssueKind("Reader thread stopped, failed to receive response: failed to fill whole buffer"),
    "lost",
  );
  assert.equal(daemonIssueKind("Failed to connect to x: Connection reset by peer (os error 104)"), "lost");
});

test("unrecognized or missing errors fall back to a generic diagnosis", () => {
  assert.equal(daemonIssueKind(""), "unknown");
  assert.equal(daemonIssueKind("Failed to connect to x: Too many open files (os error 24)"), "unknown");
  assert.ok(diagnoseDaemonError("", false).steps.length > 0);
});

test("installed builds suggest systemd and development builds suggest the local daemon", () => {
  const error = "Failed to connect to ../../griffon.sock: No such file or directory (os error 2)";
  const installed = diagnoseDaemonError(error, false);
  const development = diagnoseDaemonError(error, true);
  assert.ok(installed.steps.some((step) => step.command === "sudo systemctl start griffon-daemon"));
  assert.ok(development.steps.some((step) => step.command?.includes("just run-daemon")));
  assert.ok(!development.steps.some((step) => step.command?.includes("systemctl")));
});
