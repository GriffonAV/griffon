// Must match MAX_MESSAGE_BYTES in daemon/daemon_core/src/scheduler.rs.
export const SCHEDULED_MESSAGE_LIMIT_BYTES = 4 * 1024;

// The daemon truncates on a UTF-8 character boundary, so a truncated message
// can end up to three bytes below the limit.
const MAX_UTF8_CHAR_BYTES = 4;

export type ScheduledResultStatus = "complete" | "truncated" | "invalid";

function looksLikeJson(message: string): boolean {
  const start = message.trimStart()[0];
  return start === "{" || start === "[";
}

/**
 * Classifies a stored scheduled-run message before it is handed to a plugin
 * result view. A message at the storage limit may have been cut by the daemon,
 * so it is never presented as a complete result.
 */
export function scheduledResultStatus(message: string): ScheduledResultStatus {
  const bytes = new TextEncoder().encode(message).length;
  if (bytes > SCHEDULED_MESSAGE_LIMIT_BYTES - MAX_UTF8_CHAR_BYTES) {
    return "truncated";
  }
  if (looksLikeJson(message)) {
    try {
      JSON.parse(message);
    } catch {
      return "invalid";
    }
  }
  return "complete";
}
