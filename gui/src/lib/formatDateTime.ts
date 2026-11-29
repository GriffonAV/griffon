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
