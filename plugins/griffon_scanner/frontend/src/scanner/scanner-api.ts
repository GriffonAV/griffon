import type { IframeClient } from "../../../../../shared/iframe_sdk/plugin";

type Threat = { path: string; name: string; severity: string };
export type QuarantinedItem = { quarantine_name: string; original_path: string; quarantined_at: string };

export type ScanParams = {
    paths: string[];
    archive: boolean;
    folder: boolean;
    threading: "auto" | "max" | "custom";
    threads: string;
    threats: string[];
};

/**
 * Check whether a wire value is a non-null object other than an array.
 *
 * @param value - Value to inspect.
 *
 * @returns Whether it can be inspected as a record.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ScanReport = Awaited<ReturnType<ReturnType<typeof scannerApi>["scan"]>>;

/**
 * Validate a detection received from the scanner.
 *
 * @param value - Candidate detection.
 *
 * @returns Whether the path, name, and severity are present.
 */
function isThreat(value: unknown): value is Threat {
    return isRecord(value) && typeof value.path === "string" &&
        typeof value.name === "string" && typeof value.severity === "string";
}

/**
 * Validate an item received from the quarantine list.
 *
 * @param value - Candidate item.
 *
 * @returns Whether the required quarantine fields are present.
 */
function isQuarantinedItem(value: unknown): value is QuarantinedItem {
    return isRecord(value) && typeof value.quarantine_name === "string" &&
        typeof value.original_path === "string" && typeof value.quarantined_at === "string";
}

/**
 * Validate a scanner counter.
 *
 * @param value - Candidate number.
 *
 * @returns Whether it is a nonnegative safe integer.
 */
function isCount(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Wrap the iframe client with command-specific response validation.
 *
 * @param client - Connected SDK client.
 *
 * @returns The scanner operations exposed to the UI.
 */
export function scannerApi(client: IframeClient) {
    /**
     * Decode the daemon response and report plugin errors.
     *
     * @param method - Scanner command name.
     *
     * @param params - Command payload.
     *
     * @returns The decoded response object.
     */
    async function call(
        method: "check" | "scan" | "db_state" | "db_update" | "quarantine" | "q_list" | "q_restore" | "q_delete",
        params: object = {},
    ) {
        let value = await client.call(method, params);
        // The daemon returns JSON text. The local preview can return decoded objects.
        if (typeof value === "string") {
            const raw = value;
            try {
                value = JSON.parse(raw) as unknown;
            } catch {
                throw new Error(raw.startsWith("ERR ") ? raw.slice(4) : "Scanner returned invalid JSON.");
            }
        }
        if (!isRecord(value)) {
            throw new Error("Scanner returned an invalid response.");
        }
        if (value.ok === false || (typeof value.message === "string" && Object.keys(value).length === 1)) {
            throw new Error(typeof value.message === "string" ? value.message : "The scanner operation failed.");
        }
        return value;
    }

    /**
     * Validate a scanner acknowledgement.
     *
     * @param method - Mutation command to call.
     *
     * @param params - Command arguments.
     *
     * @returns The scanner success message.
     */
    async function acknowledge(method: "db_update" | "quarantine" | "q_restore" | "q_delete", params = {}) {
        const response = await call(method, params);
        if (response.ok !== true || typeof response.message !== "string") {
            throw new Error("Scanner returned an invalid acknowledgement.");
        }
        return response.message;
    }

    return {
        /**
         * Open the host picker for one kind of scan target.
         *
         * @param kind - Whether to select files or folders.
         *
         * @returns Selected local paths, or an empty array after cancellation.
         */
        async pickPaths(kind: "files" | "folders"): Promise<string[]> {
            const paths = await client.call("griffon.pickPaths", kind);
            if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) {
                throw new Error("The file picker returned an invalid selection.");
            }
            return paths;
        },
        /**
         * Read the scanner engine state.
         *
         * @returns The engine state and its message.
         */
        async check() {
            const { state, message } = await call("check");
            if (typeof state !== "string" || typeof message !== "string") {
                throw new Error("Scanner returned an invalid engine status.");
            }
            return { state, message };
        },
        /**
         * Run a scan with the supplied settings.
         *
         * @param params - Targets and scanner options.
         *
         * @returns The scan report when it passes validation.
         */
        async scan(params: ScanParams) {
            const { message, total_scanned, total_skipped, total_errors, total_threats, time_taken, threats } =
                await call("scan", params);
            if (
                typeof message !== "string" ||
                !isCount(total_scanned) || !isCount(total_skipped) || !isCount(total_errors) || !isCount(total_threats) ||
                typeof time_taken !== "number" || !Number.isFinite(time_taken) || time_taken < 0 ||
                !Array.isArray(threats) || !threats.every(isThreat)
            ) {
                throw new Error("Scanner returned an invalid scan report.");
            }
            return { message, total_scanned, total_skipped, total_errors, total_threats, time_taken, threats };
        },
        /**
         * Fetch the signature database status.
         *
         * @returns The loaded rule count and status message.
         */
        async database() {
            const { ok, rules_count, message } = await call("db_state");
            if (ok !== true || !isCount(rules_count) || typeof message !== "string") {
                throw new Error("Scanner returned an invalid database status.");
            }
            return { rules_count, message };
        },
        /** Request a signatures update and report its result. */
        updateDatabase: () => acknowledge("db_update"),
        /**
         * Move selected detection paths into quarantine.
         *
         * @param paths - Paths to quarantine.
         */
        quarantine: (paths: string[]) => acknowledge("quarantine", { paths }),
        /**
         * Fetch and validate the quarantine listing.
         *
         * @returns The available quarantine entries.
         */
        async listQuarantine() {
            const { quarantined_items } = await call("q_list");
            if (!Array.isArray(quarantined_items) || !quarantined_items.every(isQuarantinedItem)) {
                throw new Error("Scanner returned an invalid quarantine list.");
            }
            return quarantined_items;
        },
        /**
         * Restore selected entries from quarantine.
         *
         * @param fileName - Quarantine identifiers to restore.
         */
        restore: (fileName: string[]) => acknowledge("q_restore", { file_name: fileName }),
        /**
         * Permanently remove selected quarantine entries.
         *
         * @param fileName - Quarantine identifiers to remove.
         */
        delete: (fileName: string[]) => acknowledge("q_delete", { file_name: fileName }),
    };
}
