import { useCallback, useEffect, useRef, useState } from "react";
import { connectToHost, type IframeClient } from "../../../../../shared/iframe_sdk/plugin";
import { scannerApi } from "./scanner-api";

export type Scanner = ReturnType<typeof scannerApi>;

type EngineStatus = {
    state?: string;
    message: string;
    error?: boolean;
};

type Connection = {
    scanner?: Scanner;
    engine: EngineStatus;
};

/**
 * Share the latest user-triggered engine check across tabs.
 *
 * @returns Connection state and explicit refresh and invalidation actions.
 */
export function useScannerConnection() {
    const embedded = window.parent !== window;
    const [connection, setConnection] = useState<Connection>({
        engine: {
            message: embedded
                ? "Engine status unknown. Refresh to check."
                : "Open this page inside Griffon or use the local preview.",
        },
    });
    const refresh = useRef<() => Promise<Connection | undefined> | undefined>(undefined);

    useEffect(() => {
        if (!embedded) return;

        let disposed = false;
        let pageActive = true;
        let client: IframeClient | undefined;
        let scanner: Scanner | undefined;
        let pendingCheck: Promise<Connection | undefined> | undefined;

        /**
         * Publish a fresh status while this iframe is active.
         *
         * @param engine - Latest engine status or connection error.
         *
         * @returns The connection snapshot when it is still active.
         */
        function publish(engine: EngineStatus) {
            if (disposed || !pageActive) return;
            setConnection((previous) => (
                previous.scanner === scanner &&
                previous.engine.state === engine.state &&
                previous.engine.message === engine.message &&
                previous.engine.error === engine.error
                    ? previous
                    : { scanner, engine }
            ));
            return { scanner, engine };
        }

        /**
         * Lazily connect and coalesce concurrent user-triggered checks.
         *
         * @returns The pending check result, if the iframe is active.
         */
        function checkEngine() {
            if (disposed || !pageActive) return;
            if (pendingCheck) return pendingCheck;

            pendingCheck = (async () => {
                try {
                    if (!scanner) {
                        const nextClient = await connectToHost(120_000);
                        if (disposed || !pageActive) {
                            nextClient.close();
                            return;
                        }
                        client = nextClient;
                        scanner = scannerApi(client);
                    }
                    const result = await scanner.check();
                    return publish({ ...result, error: result.state === "error" });
                } catch (error) {
                    client?.close();
                    client = undefined;
                    scanner = undefined;
                    return publish({
                        message: error instanceof Error ? error.message : "Could not check the scanner engine.",
                        error: true,
                    });
                } finally {
                    pendingCheck = undefined;
                }
            })();
            return pendingCheck;
        }

        refresh.current = checkEngine;

        /**
         * Close the connection on navigation away unless the page is cached.
         *
         * @param event - Page lifecycle event.
         */
        function pause(event: PageTransitionEvent) {
            pageActive = false;
            if (!event.persisted) client?.close();
        }

        /**
         * Allow explicit checks after the iframe returns from the page cache.
         *
         * @param event - Page lifecycle event.
         */
        function resume(event: PageTransitionEvent) {
            if (!event.persisted) return;
            pageActive = true;
        }

        window.addEventListener("pagehide", pause);
        window.addEventListener("pageshow", resume);

        return () => {
            disposed = true;
            refresh.current = undefined;
            client?.close();
            window.removeEventListener("pagehide", pause);
            window.removeEventListener("pageshow", resume);
        };
    }, [embedded]);

    /**
     * Request an engine check through the active iframe lifecycle.
     *
     * @returns The refreshed connection snapshot when available.
     */
    const refreshEngine = useCallback(() => refresh.current?.(), []);
    /** Discard the old engine status after changing the signatures. */
    function invalidateEngineStatus() {
        setConnection((current) => ({
            ...current,
            engine: { message: "Refresh to check the engine after the update." },
        }));
    }
    return { ...connection, embedded, refreshEngine, invalidateEngineStatus };
}
