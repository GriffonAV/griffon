import type {
  BaseElement,
  GriffonElement,
  GriffonStore,
  SelectOption,
} from "../components/types.ts";
import type { ActionState } from "./griffonStore.ts";
import { resolveFromPath } from "./utils.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function booleanValue(value: unknown): boolean {
  return typeof value === "boolean" ? value : false;
}

function normalizeOptions(value: unknown): SelectOption[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];

    const label = stringValue(entry.label);
    const optionValue = stringValue(entry.value);
    if (!label || !optionValue) return [];
    return [{ label, value: optionValue }];
  });
}

export type PreparedElement<T extends GriffonElement> = Extract<
  GriffonElement,
  { type: T["type"] }
>;

export function buildElementEvent<T extends BaseElement>(
  element: T,
  changes: Record<string, unknown>,
): T & Record<string, unknown> {
  return {
    ...element,
    source: element.id ?? element.bind ?? element.action,
    ...changes,
  };
}

export function prepareElement<T extends GriffonElement>(
  element: T,
  store: GriffonStore,
  actionState: ActionState
): PreparedElement<T> | null {
  if (element.visible_if && !resolveFromPath(element.visible_if, { store })) {
    return null;
  }

  const prepared = { ...element } as GriffonElement;

  if (element.bind) {
    const boundValue = resolveFromPath(element.bind, { store });
    switch (prepared.type) {
      case "switch":
      case "checkbox":
        prepared.checked = booleanValue(boundValue);
        break;
      case "select":
      case "input":
      case "segmented_select":
        prepared.value = stringValue(boundValue);
        break;
      case "progress":
      case "range":
        prepared.value = numberValue(boundValue);
        break;
      case "tabs":
        prepared.value = stringValue(boundValue);
        break;
    }
  }

  if (
    (prepared.type === "select" || prepared.type === "segmented_select") &&
    prepared.options_from
  ) {
    prepared.options = normalizeOptions(resolveFromPath(prepared.options_from, { store }));
  }

  const disabledByPath = Boolean(
    prepared.disabled_if && resolveFromPath(prepared.disabled_if, { store })
  );
  if (prepared.action) {
    const target = prepared.id ?? prepared.bind ?? prepared.action;
    prepared.disabled = Boolean(prepared.disabled || disabledByPath || actionState.isBusy);
    prepared.pending = Boolean(actionState.isBusy && actionState.pendingTarget === target);
  } else if (disabledByPath) {
    prepared.disabled = true;
  }

  return prepared as PreparedElement<T>;
}
