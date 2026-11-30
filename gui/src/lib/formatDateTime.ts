/**
 * Formats an RFC 3339 timestamp for display in the user's locale.
 *
 * Fractional seconds are truncated to milliseconds first: some JavaScript
 * engines reject the nanosecond precision produced by the Rust backend.
 * Unparseable values are returned unchanged.
 */
export function formatDateTime(value: unknown, locale?: string): string {
  if (value === undefined || value === null) return "";
  const raw = String(value);
  const normalized = raw.replace(/(\.\d{3})\d+/, "$1");
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium" });
}

/** Formats a date (`2026-11-01` or RFC 3339) without its time; raw on failure. */
export function formatDate(value: unknown, locale?: string): string {
  if (value === undefined || value === null || value === "") return "";
  const raw = String(value);
  const date = new Date(raw.replace(/(\.\d{3})\d+/, "$1"));
  if (Number.isNaN(date.getTime())) return raw;
  // Date-only strings are parsed as UTC midnight: format in UTC so the day
  // does not shift in negative-offset time zones.
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  return date.toLocaleDateString(locale, {
    dateStyle: "medium",
    ...(isDateOnly ? { timeZone: "UTC" } : {}),
  });
}
