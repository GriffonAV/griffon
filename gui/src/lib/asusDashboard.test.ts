import assert from "node:assert/strict";
import test from "node:test";
import { dashboardState, telemetry } from "./asusDashboard.ts";
import type { AsusDashboardElement } from "../components/types.ts";

const element: AsusDashboardElement = {
  type: "asus_dashboard",
  from: "store.asus",
  controls: [
    {
      type: "range",
      label: "Limit",
      min: 20,
      max: 100,
      action: "set",
      bind: "asus.limit",
      visible_if: "asus.supported",
    },
    {
      type: "switch",
      label: "Sound",
      action: "toggle",
      bind: "asus.sound",
      visible_if: "asus.supported",
    },
  ],
};
const idle = { isBusy: false, pendingAction: null, pendingTarget: null, error: null };

test("zero readings and stopped fans remain distinct from missing data", () => {
  const metrics = telemetry({
    battery_percent: 0,
    gpu_usage_percent: 0,
    fans: [{ label: "CPU", rpm: 0 }, null, { rpm: -1 }],
  });
  assert.equal(metrics.battery, 0);
  assert.equal(metrics.usage, 0);
  assert.deepEqual(metrics.fans, [{ label: "CPU", rpm: 0 }]);
  assert.equal(metrics.gpuTemp, null);
  assert.equal(telemetry({ battery_percent: 105 }).battery, null);
  assert.equal(telemetry({ gpu_power_w: "45" }).power, null);
});

test("unsupported and missing controls never appear as writable defaults", () => {
  for (const asus of [
    { supported: false, limit: 80, sound: true },
    { supported: true },
    { supported: "false", limit: 80 },
  ]) {
    const view = dashboardState(element, { asus }, idle);
    assert.equal(view.limit, undefined);
    assert.deepEqual(view.switches, []);
  }
});

test("stale data disables controls until a new snapshot replaces it", () => {
  const asus = { supported: true, limit: 80, sound: false };
  const stale = dashboardState(element, { asus: { ...asus, freshness: { stale: true } } }, idle);
  assert.equal(stale.limit?.disabled, true);
  assert.equal(stale.switches[0].disabled, true);
  const offline = dashboardState(element, { asus }, { ...idle, isRefreshStale: true });
  assert.equal(offline.stale, true);
  assert.equal(offline.limit?.disabled, true);
  const ready = dashboardState(element, { asus }, idle);
  assert.equal(ready.limit?.value, 80);
  assert.equal(ready.limit?.disabled, false);
  assert.equal(ready.switches[0].checked, false);
});
