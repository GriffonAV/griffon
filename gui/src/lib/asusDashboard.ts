import type { AsusDashboardElement, GriffonStore } from "../components/types.ts";
import { prepareElement } from "./griffonElement.ts";
import type { ActionState } from "./griffonStore.ts";
import { resolveFromPath } from "./utils.ts";

function record(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function reading(value: unknown, max: number, min = 0) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;
}

function label(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 100) || null : null;
}

export function telemetry(input: unknown) {
  const data = record(input);
  const fans = Array.isArray(data.fans)
    ? data.fans.slice(0, 16).flatMap((item, index) => {
        const fan = record(item);
        const rpm = reading(fan.rpm, 100000);
        return rpm === null ? [] : [{ label: label(fan.label) ?? `Fan ${index + 1}`, rpm }];
      })
    : [];
  return {
    fans,
    battery: reading(data.battery_percent, 100),
    health: reading(data.battery_health_percent, 100),
    status: label(data.battery_status),
    minutes: reading(data.battery_minutes, 100000),
    cpuTemp: reading(data.cpu_temp_c, 200, -50),
    gpuTemp: reading(data.gpu_temp_c, 200, -50),
    gpu: label(data.gpu_name),
    usage: reading(data.gpu_usage_percent, 100),
    power: reading(data.gpu_power_w, 2000),
    powerState: label(data.gpu_mode),
  };
}

export function dashboardState(
  element: AsusDashboardElement,
  store: GriffonStore,
  action: ActionState
) {
  const data = record(resolveFromPath(element.from, { store }));
  const stale = action.isRefreshStale === true || record(data.freshness).stale === true;
  const controls = Array.isArray(element.controls) ? element.controls : [];
  const available = controls.flatMap((control) => {
    if (
      !control?.bind ||
      !control.action ||
      !control.visible_if ||
      resolveFromPath(control.visible_if, { store }) !== true
    )
      return [];
    const raw = resolveFromPath(control.bind, { store });
    const prepared = prepareElement(control, store, action);
    if (!prepared) return [];
    if (prepared.type === "range" && reading(raw, 100, 20) === null) return [];
    if (prepared.type === "switch" && typeof raw !== "boolean") return [];
    if (prepared.type === "segmented_select" && (!label(raw) || !prepared.options?.length))
      return [];
    return [{ ...prepared, disabled: stale || prepared.disabled }];
  });
  return {
    version: label(record(data.service).detected_version),
    stale,
    metrics: telemetry(data.telemetry),
    profile: available.find((control) => control.type === "segmented_select"),
    limit: available.find((control) => control.type === "range"),
    switches: available.filter((control) => control.type === "switch"),
  };
}
