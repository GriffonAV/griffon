import { attachIframe, defineHandler } from "../../../../shared/iframe_sdk/gui";

type QuarantineItem = { quarantine_name: string; original_path: string; quarantined_at: string };
const quarantine: QuarantineItem[] = [];
let rulesCount = 128;
let nextId = 0;

/**
 * Validate a named array of strings for a simulated command.
 *
 * @param value - Candidate payload.
 *
 * @param key - Required property name.
 *
 * @returns Whether the property contains at least one string and only strings.
 */
function hasStrings<Key extends string>(value: unknown, key: Key): value is Record<Key, string[]> {
    if (typeof value !== "object" || value === null || !(key in value)) {
        return false;
    }
    const items = (value as Record<Key, unknown>)[key];
    return Array.isArray(items) && items.length > 0 && items.every((entry) => typeof entry === "string");
}

/** Match an empty command payload from the scanner client. */
const noArgs = (value: unknown): value is Record<string, never> =>
    typeof value === "object" && value !== null && Object.keys(value).length === 0;
/** Match a payload containing scan or quarantine paths. */
const pathArgs = (value: unknown): value is { paths: string[] } => hasStrings(value, "paths");
/** Match quarantine identifiers for the preview restore and delete commands. */
const namesArgs = (value: unknown): value is { file_name: string[] } => hasStrings(value, "file_name");

/**
 * Remove the specified items from the simulated quarantine.
 *
 * @param names - Quarantine identifiers to remove.
 */
function removeFromQuarantine(names: string[]) {
    for (let index = quarantine.length - 1; index >= 0; index--) {
        const item = quarantine[index];
        if (item && names.includes(item.quarantine_name)) quarantine.splice(index, 1);
    }
}

const iframe = document.createElement("iframe");
iframe.title = "Scanner frontend preview";
iframe.src = "./index.html";

// This in-memory host exercises the production SDK without touching local files.
const bridge = attachIframe(iframe, {
    "griffon.pickPaths": defineHandler(
        (value): value is "files" | "folders" => value === "files" || value === "folders",
        (kind) => kind === "files" ? ["/home/user/Downloads/example.bin"] : ["/home/user/Documents"],
    ),
    check: defineHandler(noArgs, () => ({ state: "ready", message: "Preview engine is ready" })),
    scan: defineHandler(pathArgs, ({ paths }) => {
        const threats = paths.map((path) => ({
            path: path === "##/download" ? "/home/user/Downloads/example.bin" : path,
            name: "Sample detection",
            severity: "medium",
        }));
        return JSON.stringify({
            message: "Sample scan completed.",
            total_scanned: paths.length,
            total_skipped: 0,
            total_errors: 0,
            total_threats: threats.length,
            time_taken: 0.18,
            threats,
        });
    }),
    db_state: defineHandler(noArgs, () => ({ ok: true, message: "Sample signatures loaded.", rules_count: rulesCount })),
    db_update: defineHandler(noArgs, () => {
        rulesCount++;
        return { ok: true, message: "Sample database updated." };
    }),
    quarantine: defineHandler(pathArgs, ({ paths }) => {
        for (const path of paths) {
            quarantine.push({
                quarantine_name: `sample-${++nextId}.quarantined`,
                original_path: path,
                quarantined_at: new Date().toISOString(),
            });
        }
        return { ok: true, message: "Sample files moved to quarantine." };
    }),
    q_list: defineHandler(noArgs, () => ({ quarantined_items: quarantine })),
    q_restore: defineHandler(namesArgs, ({ file_name }) => {
        removeFromQuarantine(file_name);
        return { ok: true, message: "Sample files restored." };
    }),
    q_delete: defineHandler(namesArgs, ({ file_name }) => {
        removeFromQuarantine(file_name);
        return { ok: true, message: "Sample files deleted." };
    }),
});

document.body.append(iframe);
window.addEventListener("pagehide", (event) => {
    if (!event.persisted) bridge.close();
});
