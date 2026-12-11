import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateCondition,
  formatBytes,
  formatDuration,
  formatNumber,
  formatValue,
  parseCondition,
  renderTemplate,
} from "./griffonTemplate.ts";
import { isSelectableTable } from "./griffonTable.ts";
import { callOutcomeWrites } from "./griffonSteps.ts";
import { validateManifest } from "./griffonManifest.ts";

const store = {
  data: {
    name: "Ada",
    empty: "",
    size: 1572864,
    elapsed: 2350,
    count: 3,
    zero: 0,
    items: [],
    files: ["a"],
    state: "ready",
    done: true,
    selection: ["report.txt"],
  },
};

function resolve(path: string): unknown {
  const keys = path.replace(/^store\./, "").split(".");
  let current: unknown = store;
  for (const key of keys) {
    current = (current as Record<string, unknown> | undefined)?.[key];
  }
  return current;
}

test("bytes are shown with a binary unit and at most one decimal", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1024), "1 KB");
  assert.equal(formatBytes(1572864), "1.5 MB");
  assert.equal(formatBytes("2048"), "2 KB");
  assert.equal(formatBytes("not a number"), "not a number");
  assert.equal(formatBytes(undefined), "");
});

test("durations in milliseconds are shown in the largest useful unit", () => {
  assert.equal(formatDuration(850), "850 ms");
  assert.equal(formatDuration(2350), "2.4 s");
  assert.equal(formatDuration(185000), "3 min 5 s");
  assert.equal(formatDuration(120000), "2 min");
  assert.equal(formatDuration(3720000), "1 h 2 min");
});

test("numbers are grouped and keep two decimals at most", () => {
  assert.equal(formatNumber(1234567.891), "1,234,567.89");
  assert.equal(formatNumber("42"), "42");
});

test("datetime accepts epoch milliseconds as well as RFC 3339 text", () => {
  const fromEpoch = formatValue(Date.UTC(2026, 0, 2, 3, 4, 5), "datetime", "en-GB");
  const fromText = formatValue("2026-01-02T03:04:05Z", "datetime", "en-GB");
  assert.equal(fromEpoch, fromText);
  assert.notEqual(fromEpoch, "");
});

test("templates apply the format written after the pipe", () => {
  assert.equal(renderTemplate("Hello {{data.name}}", resolve), "Hello Ada");
  assert.equal(renderTemplate("{{ data.size | bytes }} in {{data.elapsed|duration}}", resolve), "1.5 MB in 2.4 s");
  assert.equal(renderTemplate("{{data.missing}}", resolve), "");
});

test("templates without a format keep the previous text conversion", () => {
  assert.equal(renderTemplate("{{data.selection}}", resolve), "report.txt");
  assert.equal(renderTemplate("{{data.count}}", resolve), "3");
  assert.equal(renderTemplate("{{data.done}}", resolve), "true");
});

test("a bare path is true when the value is present and not empty", () => {
  assert.equal(evaluateCondition("data.name", resolve), true);
  assert.equal(evaluateCondition("data.empty", resolve), false);
  assert.equal(evaluateCondition("data.zero", resolve), false);
  assert.equal(evaluateCondition("data.items", resolve), false);
  assert.equal(evaluateCondition("data.files", resolve), true);
  assert.equal(evaluateCondition("data.missing", resolve), false);
  assert.equal(evaluateCondition("store.data.name", resolve), true);
});

test("a leading ! negates the condition", () => {
  assert.equal(evaluateCondition("!data.empty", resolve), true);
  assert.equal(evaluateCondition("! data.name", resolve), false);
});

test("comparisons accept quoted or bare text, numbers, booleans and null", () => {
  assert.equal(evaluateCondition("data.state == 'ready'", resolve), true);
  assert.equal(evaluateCondition("data.state == ready", resolve), true);
  assert.equal(evaluateCondition('data.state != "error"', resolve), true);
  assert.equal(evaluateCondition("data.count == 3", resolve), true);
  assert.equal(evaluateCondition("data.count > 2", resolve), true);
  assert.equal(evaluateCondition("data.count <= 2", resolve), false);
  assert.equal(evaluateCondition("data.done == true", resolve), true);
  assert.equal(evaluateCondition("data.missing == null", resolve), true);
  assert.equal(evaluateCondition("data.state > 2", resolve), false);
});

test("an unreadable condition is reported and evaluates to false", () => {
  assert.equal(typeof parseCondition("data.a && data.b"), "string");
  assert.equal(typeof parseCondition("!data.count == 3"), "string");
  assert.equal(evaluateCondition("data.a && data.b", resolve), false);
});

test("a table shows checkboxes only when something handles the selection", () => {
  assert.equal(isSelectableTable({}), false);
  assert.equal(isSelectableTable({ action: "scanner.select" }), true);
  assert.equal(isSelectableTable({ selected: "store.data.selected" }), true);
  assert.equal(isSelectableTable({ action: "scanner.select", selectable: false }), false);
  assert.equal(isSelectableTable({ selectable: true }), true);
});

test("a successful call clears the previous error", () => {
  assert.deepEqual(callOutcomeWrites({ message: "Hello" }, null, "data.result", "data.error"), [
    { path: "data.error", value: "", allowNewKey: true },
    { path: "data.result", value: { message: "Hello" }, allowNewKey: false },
  ]);
});

test("a failed call with an error field keeps the previous result", () => {
  assert.deepEqual(callOutcomeWrites({ ok: false }, "Type a name first.", "data.result", "data.error"), [
    { path: "data.error", value: "Type a name first.", allowNewKey: true },
  ]);
});

test("a failed call without an error field still stores the reply as before", () => {
  assert.deepEqual(callOutcomeWrites({ ok: false }, "boom", "data.result"), [
    { path: "data.result", value: { ok: false }, allowNewKey: false },
  ]);
});

function manifestWith(element: Record<string, unknown>) {
  return {
    plugin: { tabs: ["main"] },
    store: { data: { name: "" } },
    ui: { sections: [{ id: "main", tab: "main", contents: [{ id: "el", ...element }] }] },
  };
}

test("the validator reports an unreadable condition", () => {
  const issues = validateManifest(manifestWith({ type: "text", name: "x", visible_if: "data.a && data.b" }));
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, "error");
  assert.match(issues[0].message, /visible_if/);
});

test("the validator warns about unknown formats in text and table columns", () => {
  const textIssues = validateManifest(manifestWith({ type: "text", name: "{{data.name | upper}}" }));
  assert.equal(textIssues.length, 1);
  assert.match(textIssues[0].message, /unknown format "upper"/);

  const tableIssues = validateManifest(
    manifestWith({ type: "table", columns: [{ key: "size", label: "Size", format: "kilobytes" }] }),
  );
  assert.equal(tableIssues.length, 1);
  assert.match(tableIssues[0].message, /kilobytes/);
});

test("the validator accepts valid conditions and formats", () => {
  const issues = validateManifest(
    manifestWith({ type: "text", name: "{{data.name | number}}", visible_if: "!data.name", disabled_if: "data.name == 'x'" }),
  );
  assert.deepEqual(issues, []);
});
