/**
 * Pure helpers behind the manifest interaction steps (see useGriffonStore).
 */

/** Adds `value` (once) when `checked`, otherwise removes every occurrence. */
export function toggleInArray<T>(current: T[], value: T, checked: boolean): T[] {
  if (checked) {
    return current.includes(value) ? current : [...current, value];
  }
  return current.filter((item) => item !== value);
}

/**
 * Removes the items whose `field` value (or the item itself without a field)
 * is listed in `values`.
 */
export function removeMatching<T>(current: T[], values: unknown[], field?: string): T[] {
  const remove = new Set(values);
  return current.filter((item) => {
    const key =
      field && item !== null && typeof item === "object"
        ? (item as Record<string, unknown>)[field]
        : item;
    return !remove.has(key);
  });
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/**
 * Plugins report handler errors as a successful call whose output is
 * `{"ok": false, "message": "..."}`. Returns that message, or null when the
 * output is not such an envelope.
 */
export function pluginFailureMessage(output: unknown): string | null {
  let value: unknown = output;
  if (typeof output === "string") {
    try {
      value = JSON.parse(output);
    } catch {
      return null;
    }
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const envelope = value as { ok?: unknown; error?: unknown; message?: unknown };
  if (envelope.ok !== false) {
    return null;
  }
  const message = envelope.error || envelope.message;
  return typeof message === "string" && message ? message : "Plugin call failed";
}

export type StoreValue = Record<string, unknown>;

/** Splits a store path (`store.a.b` or `a.b`) into keys; null for invalid paths. */
export function storePathKeys(path: unknown): string[] | null {
  if (typeof path !== "string") return null;
  let trimmed = path.trim();
  if (!trimmed || trimmed.startsWith("event.")) return null;
  if (trimmed.startsWith("store.")) trimmed = trimmed.slice("store.".length);
  const keys = trimmed.split(".").filter(Boolean);
  return keys.length ? keys : null;
}

/**
 * Immutable write: returns a copy of `root` with `value` at `keys`, copying
 * only the objects along the path. Returns null when an intermediate object
 * is missing, or when the last key is missing and `allowNewKey` is false.
 */
export function setIn(
  root: StoreValue,
  keys: string[],
  value: unknown,
  allowNewKey = false,
): StoreValue | null {
  const [head, ...rest] = keys;
  const copy = (updated: unknown): StoreValue => {
    if (Array.isArray(root)) {
      const arr = [...root];
      arr[Number(head)] = updated;
      return arr as unknown as StoreValue;
    }
    return { ...root, [head]: updated };
  };

  if (rest.length === 0) {
    if (!allowNewKey && !(head in root)) return null;
    return copy(value);
  }
  const child = root[head];
  if (child === null || typeof child !== "object") return null;
  const updated = setIn(child as StoreValue, rest, value, allowNewKey);
  return updated === null ? null : copy(updated);
}

export type StoreWrite = { keys: string[]; value: unknown; allowNewKey: boolean };

/**
 * Re-applies an action's writes onto the latest store, so concurrent actions
 * only overwrite the keys they actually wrote. Writes that no longer fit the
 * latest store are skipped.
 */
export function replayWrites(root: StoreValue, writes: StoreWrite[]): StoreValue {
  return writes.reduce(
    (state, write) => setIn(state, write.keys, write.value, write.allowNewKey) ?? state,
    root,
  );
}

export type CallOutcomeWrite = { path: string; value: unknown; allowNewKey: boolean };

export function callOutcomeWrites(
  result: unknown,
  failure: string | null,
  key?: string,
  errorKey?: string,
): CallOutcomeWrite[] {
  if (failure !== null && errorKey) {
    return [{ path: errorKey, value: failure, allowNewKey: true }];
  }
  const writes: CallOutcomeWrite[] = [];
  if (failure === null && errorKey) {
    writes.push({ path: errorKey, value: "", allowNewKey: true });
  }
  if (key) {
    writes.push({ path: key, value: result, allowNewKey: false });
  }
  return writes;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hasCallObject(step: { fields?: unknown; with?: unknown }): boolean {
  return isPlainObject(step.fields) || isPlainObject(step.with);
}

export function buildCallObject(
  step: { fields?: unknown; with?: unknown },
  resolve: (path: string) => unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (isPlainObject(step.fields)) {
    for (const [name, path] of Object.entries(step.fields)) {
      if (typeof path === "string") out[name] = resolve(path);
    }
  }
  if (isPlainObject(step.with)) {
    for (const [name, value] of Object.entries(step.with)) {
      out[name] = value !== null && typeof value === "object" ? structuredClone(value) : value;
    }
  }
  return out;
}

export function isCheckboxChecked(boundValue: unknown, value?: unknown): boolean {
  if (value === undefined) return boundValue === true;
  return Array.isArray(boundValue) && boundValue.includes(value);
}

export function checkboxBoundUpdate(boundValue: unknown, value: unknown, checked: boolean): unknown {
  if (value === undefined) return checked;
  return toggleInArray(Array.isArray(boundValue) ? boundValue : [], value, checked);
}

export function appendSelectedPaths(boundValue: unknown, paths: string[]): unknown {
  if (!Array.isArray(boundValue)) return paths.length > 0 ? paths[paths.length - 1] : boundValue;
  return paths.reduce<unknown[]>((current, path) => toggleInArray(current, path, true), boundValue);
}

export function removeAt(boundValue: unknown, index: number): unknown {
  if (!Array.isArray(boundValue)) return boundValue;
  return boundValue.filter((_, position) => position !== index);
}
