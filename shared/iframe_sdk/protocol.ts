// Both sides use these versioned messages to establish the port.
export const CONNECTION_MESSAGE = "griffon:iframe-sdk:connect:v1";
export const READY_MESSAGE = "griffon:iframe-sdk:ready:v1";
export const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * Check whether a wire value is a non-null object other than an array.
 *
 * @param value - Value to inspect.
 *
 * @returns Whether it can be inspected as a record.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Check that a wire ID is a positive, safe integer.
 *
 * @param value - Candidate ID.
 *
 * @returns Whether the ID can be matched exactly.
 */
export function isRequestId(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * Recognize the bundled Tauri URL used by the local webview.
 *
 * @param url - URL or window location to inspect.
 *
 * @returns Whether it addresses the local Tauri host.
 */
export function isLocalTauriUrl(url: URL | Location): boolean {
    return url.protocol === "tauri:" && url.host === "localhost";
}
