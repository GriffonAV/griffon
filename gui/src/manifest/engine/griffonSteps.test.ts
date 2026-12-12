import { test } from "node:test";
import assert from "node:assert/strict";
import {
  errorMessage,
  pluginFailureMessage,
  removeMatching,
  replayWrites,
  setIn,
  storePathKeys,
  toggleInArray,
  type StoreWrite,
} from "./griffonSteps.ts";
import { formatDateTime } from "../../lib/formatDateTime.ts";

test("selecting an item already selected does not duplicate it", () => {
  // Regression: Delete Selected sent the same path three times.
  let selection: string[] = [];
  selection = toggleInArray(selection, "/tmp/eicar.txt", true);
  selection = toggleInArray(selection, "/tmp/eicar.txt", true);
  selection = toggleInArray(selection, "/tmp/eicar.txt", true);
  assert.deepEqual(selection, ["/tmp/eicar.txt"]);

  assert.deepEqual(toggleInArray(selection, "/tmp/eicar.txt", false), []);
});

test("handled rows are removed by path, others are kept in order", () => {
  const rows = [
    { path: "/tmp/b", name: "x" },
    { path: "/tmp/a", name: "y" },
    { path: "/tmp/a", name: "z" },
    { path: "/tmp/c", name: "w" },
  ];
  assert.deepEqual(removeMatching(rows, ["/tmp/a"], "path"), [
    { path: "/tmp/b", name: "x" },
    { path: "/tmp/c", name: "w" },
  ]);
  assert.deepEqual(removeMatching(["a", "b"], ["b"]), ["a"]);
});

test("plugin error envelopes are detected in strings and objects", () => {
  const envelope = { ok: false, code: 1, message: "Engine is not running" };
  assert.equal(pluginFailureMessage(JSON.stringify(envelope)), "Engine is not running");
  assert.equal(pluginFailureMessage(envelope), "Engine is not running");
  assert.equal(pluginFailureMessage({ ok: false }), "Plugin call failed");
  assert.equal(pluginFailureMessage({ ok: false, error: "boom", message: "" }), "boom");
});

test("successful outputs are not treated as failures", () => {
  assert.equal(pluginFailureMessage('{"ok":true,"message":"done"}'), null);
  assert.equal(pluginFailureMessage('{"total_scanned":3,"threats":[]}'), null);
  assert.equal(pluginFailureMessage("plain text"), null);
  assert.equal(pluginFailureMessage("[]"), null);
  assert.equal(pluginFailureMessage(null), null);
});

test("rejection reasons become readable messages", () => {
  assert.equal(errorMessage(new Error("Daemon not connected")), "Daemon not connected");
  assert.equal(errorMessage("plain"), "plain");
  assert.equal(errorMessage({ code: 2 }), '{"code":2}');
});

test("nanosecond quarantine timestamps are formatted for humans", () => {
  const formatted = formatDateTime("2026-11-27T01:29:45.184460555+00:00", "en-GB");
  assert.doesNotMatch(formatted, /184460555|T01:/);
  assert.match(formatted, /2026/);
  assert.match(formatted, /27/);
});

test("unparseable timestamps are shown unchanged", () => {
  assert.equal(formatDateTime("not a date"), "not a date");
  assert.equal(formatDateTime(undefined), "");
});

test("store writes are immutable and only copy the written path", () => {
  const untouched = { paths: ["/a"] };
  const root = { data: { scan_result: "", scan_error: "" }, selected: untouched };

  const next = setIn(root, ["data", "scan_error"], "boom");

  assert.deepEqual(root.data, { scan_result: "", scan_error: "" });
  assert.deepEqual(next?.data, { scan_result: "", scan_error: "boom" });
  assert.equal(next?.selected, untouched);
  assert.equal(setIn(root, ["data", "missing"], 1), null);
  assert.deepEqual(setIn(root, ["data", "missing"], 1, true)?.data, {
    scan_result: "",
    scan_error: "",
    missing: 1,
  });
  assert.equal(setIn(root, ["nope", "x"], 1), null);
});

test("store paths accept the store. prefix and reject event paths", () => {
  assert.deepEqual(storePathKeys("store.data.scan_result"), ["data", "scan_result"]);
  assert.deepEqual(storePathKeys("data.x"), ["data", "x"]);
  assert.equal(storePathKeys("event.value"), null);
  assert.equal(storePathKeys("  "), null);
});

test("concurrent actions do not overwrite each other's results", () => {
  // Regression: an action committed its whole start-time snapshot, so a
  // status poll finishing after a scan wiped the scan result.
  const start = { data: { scan_result: "", database_status: { state: "loading" } } };

  const scanWrites: StoreWrite[] = [
    { keys: ["data", "scan_result"], value: { total_scanned: 3 }, allowNewKey: false },
  ];
  const pollWrites: StoreWrite[] = [
    { keys: ["data", "database_status"], value: { state: "ready" }, allowNewKey: false },
  ];

  const afterScan = replayWrites(start, scanWrites);
  const afterPoll = replayWrites(afterScan, pollWrites);

  assert.deepEqual(afterPoll, {
    data: { scan_result: { total_scanned: 3 }, database_status: { state: "ready" } },
  });
});
