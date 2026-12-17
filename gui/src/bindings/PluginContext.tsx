import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { error } from "@tauri-apps/plugin-log";
import { listen } from "@tauri-apps/api/event";
import { createPendingRequest, initializeRequestManager, rejectPendingRequest, type DaemonPlugin } from "@/services/requestManager";
import { debugLog } from "@/services/debugManager";
import { uuidBytesToString } from "@/lib/utils";

export type Plugin = {
    file_name: string;
    uuid: string;
    display_name: string;
    version: string;
    author: string;
    description: string;
    notifications_enabled: boolean;
    notification_status: "idle" | "busy" | "error";
    manifest: PluginManifest | null;
    status: "healthy" | "busy" | "disabled" | "error";
};

export interface InteractionStep {
    type: string;
    key?: string;
    value?: unknown;
    from?: string;
    amount?: number;
    fn?: string;
    args?: string[];
    returnType?: string;
    errorKey?: string;
    field?: string;
    fields?: Record<string, string>;
    with?: Record<string, unknown>;
    [key: string]: unknown;
}

export interface Interaction {
    id: string;
    on: string;
    steps: InteractionStep[];
}

export interface PluginManifest {
    plugin: {
        name: string;
        id: string;
        version: string;
        author: string;
        description: string;
        tabs: string[];
        uuid: string;
    };
    ui: {
        sections: Array<{
            id: string;
            tab: string;
            title?: string;
            contents: Array<{
                type: string;
                id: string;
                [key: string]: unknown;
            }>;
        }>;
    };
    store: Record<string, unknown>;
    interactions: Interaction[];
    tabs?: unknown[];
}

type PluginLoad = { name: string; uuid: string | null } & (
    | { status: "loading" | "ready" }
    | { status: "error"; message: string }
);

interface PluginContextType {
    plugins: Plugin[];
    currentPlugin: Plugin | null;
    isDaemonDisconnected: boolean;
    pluginListStatus: "loading" | "ready" | "error";
    pluginLoad: PluginLoad | null;
    refreshPlugins: () => Promise<void>;
    loadPlugin: (pluginName: string) => Promise<void>;
    deletePlugin: (pluginName: string) => Promise<void>;
    callPluginFunction: (fnName: string, args: string[]) => Promise<string>;
    switchPluginStatus: (pluginUuid: string) => Promise<void>;
    switchPluginNotificationStatus: (pluginUuid: string) => Promise<void>;
}
const PluginContext = createContext<PluginContextType | undefined>(undefined);

type PluginSwitch = { pending: boolean; revision: number };

export function PluginProvider({ children }: { children: ReactNode }) {
    const [plugins, setPlugins] = useState<Plugin[]>([]);
    const [pluginListStatus, setPluginListStatus] = useState<PluginContextType["pluginListStatus"]>("loading");
    const [pluginLoad, setPluginLoad] = useState<PluginLoad | null>(null);
    const pendingPluginLoad = useRef<{ name: string; uuid: string } | null>(null);
    const pluginSwitches = useRef(new Map<string, PluginSwitch>());
    const daemonConnection = useRef<{ connected: boolean | null }>({ connected: null });
    const [isDaemonDisconnected, setIsDaemonDisconnected] = useState(false);
    const pendingStatusRequests = useRef(new Set<number>());
    const currentPlugin = pluginLoad?.status === "ready"
        ? plugins.find((plugin) => plugin.uuid === pluginLoad.uuid && plugin.file_name === pluginLoad.name) ?? null
        : null;

    const requestPluginStatus = useCallback(async function <T>(
        command: "refresh_plugin" | "switch_status_plugin",
        args: { pluginUuid?: string } = {},
    ): Promise<T> {
        const { requestId, promise } = createPendingRequest<T>();
        pendingStatusRequests.current.add(requestId);
        try {
            const [, result] = await Promise.all([
                invoke(command, { ...args, requestId }).catch((err) => {
                    if (pendingStatusRequests.current.delete(requestId)) {
                        rejectPendingRequest(requestId, err);
                    }
                }),
                promise,
            ]);
            return result;
        } finally {
            pendingStatusRequests.current.delete(requestId);
        }
    }, []);

    async function callPluginFunction(fnName: string, args: string[]): Promise<string> {
        if (!currentPlugin) {
            throw new Error("No plugin loaded");
        }

        if (currentPlugin.status !== "healthy") {
            throw new Error(`Plugin ${currentPlugin.display_name} is not enabled`);
        }

        await initializeRequestManager();
        const { requestId, promise } = createPendingRequest<string>();

        if (args.length === 0) {
            args = ["{}"];
        }

        await invoke("call_plugin", {
            pluginUuid: currentPlugin.uuid,
            fnName,
            args,
            requestId,
        });

        const result = await promise;
        return result;
    }

    async function switchPluginStatus(pluginUuid: string): Promise<void> {
        const connection = daemonConnection.current;
        if (connection.connected === false) return;

        const uuid = pluginUuid.toLowerCase();
        const previousSwitch = pluginSwitches.current.get(uuid);
        if (previousSwitch?.pending) return;

        const revision = (previousSwitch?.revision ?? 0) + 1;
        pluginSwitches.current.set(uuid, { pending: true, revision });

        function setSwitchStatus(status: Plugin["status"]) {
            setPlugins((previous) =>
                previous.map((plugin) =>
                    plugin.uuid.toLowerCase() === uuid ? { ...plugin, status } : plugin
                )
            );
        }

        setSwitchStatus("busy");
        let status: Plugin["status"] = "error";
        try {
            await initializeRequestManager();
            if (daemonConnection.current !== connection) return;
            const result = await requestPluginStatus<{ enable: boolean }>("switch_status_plugin", { pluginUuid });
            status = result.enable ? "healthy" : "disabled";
            debugLog("Plugin status switched successfully:", result);
        } catch (err) {
            error(`Failed to switch plugin status: ${err}`);
        } finally {
            if (daemonConnection.current === connection) {
                pluginSwitches.current.set(uuid, { pending: false, revision: revision + 1 });
                setSwitchStatus(status);
            }
        }

        if (status === "error" && daemonConnection.current === connection) {
            await refreshPlugins();
        }
    }

    async function switchPluginNotificationStatus(pluginUuid: string): Promise<void> {
        setPlugins((previous) =>
            previous.map((plugin) =>
                plugin.uuid === pluginUuid
                    ? { ...plugin, notification_status: "busy" }
                    : plugin
            )
        );

        try {
            await initializeRequestManager();
            const { requestId, promise } = createPendingRequest<{ enable: boolean }>();
            const [, result] = await Promise.all([
                invoke("switch_status_notification", { pluginUuid, requestId })
                    .catch((err) => rejectPendingRequest(requestId, err)),
                promise,
            ]);

            setPlugins((previous) =>
                previous.map((plugin) =>
                    plugin.uuid === pluginUuid
                        ? {
                            ...plugin,
                            notifications_enabled: result.enable,
                            notification_status: "idle",
                        }
                        : plugin
                )
            );
        } catch (err) {
            setPlugins((previous) =>
                previous.map((plugin) =>
                    plugin.uuid === pluginUuid
                        ? { ...plugin, notification_status: "error" }
                        : plugin
                )
            );
            error(`Failed to switch plugin notification status: ${err}`);
        }
    }

    const refreshPlugins = useCallback(async () => {
        debugLog("Refreshing plugins...");
        const connection = daemonConnection.current;
        const switchesAtStart = new Map(pluginSwitches.current);

        function applyDaemonStatuses(statuses?: ReadonlyMap<string, Plugin["status"]>) {
            if (daemonConnection.current !== connection) return;

            const protectedUuids = new Set<string>();
            for (const [uuid, current] of pluginSwitches.current) {
                const originalRevision = switchesAtStart.get(uuid)?.revision ?? 0;
                if (current.pending || current.revision !== originalRevision) {
                    protectedUuids.add(uuid);
                }
            }

            setPlugins((previous) =>
                previous.map((plugin) => {
                    const uuid = plugin.uuid.toLowerCase();
                    return protectedUuids.has(uuid)
                        ? plugin
                        : { ...plugin, status: statuses?.get(uuid) ?? "error" };
                })
            );
        }

        let pluginList: Array<Omit<Plugin, "manifest" | "status" | "notification_status">>;
        setPluginListStatus((status) => status === "error" ? "loading" : status);
        try {
            pluginList = await invoke("list_plugins");
        } catch (err) {
            error(`Failed to load plugins: ${err}`);
            if (daemonConnection.current === connection) setPluginListStatus("error");
            return;
        }
        if (daemonConnection.current !== connection) return;
        const disconnected = connection.connected === false;

        setPlugins((previous) =>
            pluginList.map((plugin) => {
                const existing = previous.find((item) => item.uuid === plugin.uuid);

                return {
                    ...plugin,
                    manifest: existing?.manifest ?? null,
                    // Unknown until the daemon confirms it below.
                    status: disconnected ? "disabled" : existing?.status ?? "busy",
                    notification_status: existing?.notification_status ?? "idle",
                };
            })
        );
        setPluginListStatus("ready");
        if (disconnected) return;

        try {
            // The daemon reply arrives as a Tauri event: make sure the
            // listeners exist before sending the request.
            await initializeRequestManager();
            if (daemonConnection.current !== connection) return;
            const result = await requestPluginStatus<DaemonPlugin[]>("refresh_plugin");

            // The daemon reports `status: false` both for plugins the user
            // disabled and for failed enable attempts; both can be re-enabled
            // from Settings, so show them as "disabled". Plugins the daemon
            // does not report (or reports without a UUID after a failed
            // handshake) are not usable: show them as "error".
            const daemonStatuses = new Map<string, Plugin["status"]>(
                result.map((plugin) => [
                    uuidBytesToString(plugin.plugin_uuid),
                    plugin.status ? "healthy" : "disabled",
                ])
            );

            applyDaemonStatuses(daemonStatuses);
            debugLog("Plugin statuses refreshed:", result);
        } catch (err) {
            error(`Failed to refresh plugin statuses: ${err}`);
            // Without a daemon answer no plugin state is confirmed.
            applyDaemonStatuses();
        }
    }, [requestPluginStatus]);

    async function loadPlugin(pluginName: string) {
        const plugin = plugins.find((p) => p.file_name === pluginName);
        if (!plugin || plugin.status !== "healthy") {
            pendingPluginLoad.current = null;
            setPluginLoad({
                name: pluginName,
                uuid: plugin?.uuid ?? null,
                status: "error",
                message: plugin ? "This extension is unavailable." : `Extension “${pluginName}” was not found.`,
            });
            return;
        }

        const request = { name: pluginName, uuid: plugin.uuid };
        if (plugin.manifest) {
            pendingPluginLoad.current = null;
            setPluginLoad({ ...request, status: "ready" });
            return;
        }

        const pending = pendingPluginLoad.current;
        if (pending?.name === request.name && pending.uuid === request.uuid) return;
        pendingPluginLoad.current = request;
        setPluginLoad({ ...request, status: "loading" });

        try {
            const manifest = await invoke<PluginManifest>("get_plugin_manifest", {
                name: plugin.file_name,
            });
            if (pendingPluginLoad.current !== request) return;

            const normalizedManifest: PluginManifest = {
                ...manifest,
                store: manifest.store ?? {},
                interactions: manifest.interactions ?? [],
            };

            setPlugins((prev) =>
                prev.map((p) => p.uuid === request.uuid && p.file_name === request.name
                    ? { ...p, manifest: normalizedManifest }
                    : p)
            );
            setPluginLoad({ ...request, status: "ready" });
        } catch (err) {
            error(`Failed to load plugin manifest for\nname: ${pluginName}\nuuid: ${plugin.uuid}\nerror: ${err}`);
            if (pendingPluginLoad.current === request) {
                setPluginLoad({ ...request, status: "error", message: "Could not load the extension manifest." });
            }
        } finally {
            if (pendingPluginLoad.current === request) pendingPluginLoad.current = null;
        }
    }

    async function deletePlugin(pluginUuid: string) {
        try {
            setPlugins((prev) =>
                prev.map((plugin) =>
                    plugin.uuid === pluginUuid
                        ? { ...plugin, status: "busy" }
                        : plugin
                )
            );

            await invoke("delete_plugin", {
                pluginUuid,
            });

            setPlugins((prev) =>
                prev.filter((plugin) => plugin.uuid !== pluginUuid)
            );

            await refreshPlugins();
        } catch (err) {
            error("Failed to delete plugin: " + err);
            throw err;
        }
    }

    useEffect(() => {
        let disposed = false;
        let unlisten: (() => void) | undefined;

        function updateDaemonConnection(connected: boolean) {
            const previous = daemonConnection.current;
            if (previous.connected === connected) return;
            daemonConnection.current = { connected };
            setIsDaemonDisconnected(!connected);

            if (!connected) {
                pluginSwitches.current.clear();
                for (const requestId of pendingStatusRequests.current) {
                    rejectPendingRequest(requestId, "Daemon disconnected");
                }
                pendingStatusRequests.current.clear();
                setPlugins((plugins) => plugins.map((plugin) => ({ ...plugin, status: "disabled" })));
            }

            // Load local metadata on startup and ask the daemon for fresh status on reconnect.
            void refreshPlugins();
        }

        listen<{ status: string } | string>("daemon-status", ({ payload }) => {
            if (disposed) return;
            const status = typeof payload === "string" ? payload : payload?.status;
            if (status === "Connected" || status === "Disconnected") {
                updateDaemonConnection(status === "Connected");
            }
        })
            .then(async (fn) => {
                if (disposed) {
                    fn();
                    return;
                }
                unlisten = fn;
                const connected = await invoke<boolean>("get_daemon_status");
                if (!disposed && daemonConnection.current.connected === null) updateDaemonConnection(connected);
            })
            .catch((err) => {
                error(`Failed to read daemon connection status: ${err}`);
                if (!disposed && daemonConnection.current.connected === null) void refreshPlugins();
            });

        return () => {
            disposed = true;
            unlisten?.();
        };
    }, [refreshPlugins]);

    return (
        <PluginContext.Provider
            value={{
                plugins,
                currentPlugin,
                isDaemonDisconnected,
                pluginListStatus,
                pluginLoad,
                refreshPlugins,
                loadPlugin,
                deletePlugin,
                callPluginFunction,
                switchPluginStatus,
                switchPluginNotificationStatus,
            }}
        >
            {children}
        </PluginContext.Provider>
    );
}

export function usePlugins() {
    const context = useContext(PluginContext);

    if (context === undefined) {
        throw new Error("usePlugins must be used within a PluginProvider");
    }

    return context;
}
