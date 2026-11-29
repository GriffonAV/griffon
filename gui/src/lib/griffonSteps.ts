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
