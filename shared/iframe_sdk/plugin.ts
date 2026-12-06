import {
    CONNECTION_MESSAGE,
    DEFAULT_TIMEOUT_MS,
    isRecord,
    isRequestId,
    READY_MESSAGE,
} from "./protocol";

export interface IframeClient {
    call(method: string, params?: unknown): Promise<unknown>;
    close(): void;
}

interface PendingCall {
    resolve(result: unknown): void;
    reject(error: Error): void;
    timer: number;
}

/**
 * Connect an embedded app to its parent over a dedicated message port.
 *
 * @param timeoutMs - Timeout for the handshake and each request, in milliseconds.
 *
 * @returns The connected client.
 */
export async function connectToHost(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<IframeClient> {
    if (window.parent === window) {
        throw new Error("The iframe SDK must run inside an iframe.");
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error("The iframe SDK requires a positive timeout.");
    }

    const { port1: port, port2: hostPort } = new MessageChannel();
    // Concurrent calls share a port, so each request ID owns its promise and timeout.
    const pending = new Map<number, PendingCall>();
    let nextId = 0;
    let closed = false;

    /** Release the bridge connection and its resources. */
    function close() {
        closed = true;
        port.close();
        for (const call of pending.values()) {
            window.clearTimeout(call.timer);
            call.reject(new Error("The iframe connection closed."));
        }
        pending.clear();
    }

    try {
        await new Promise<void>((resolve, reject) => {
            const timer = window.setTimeout(
                () => reject(new Error("The iframe connection timed out.")),
                timeoutMs,
            );
            port.onmessage = (event: MessageEvent<unknown>) => {
                if (event.data === READY_MESSAGE) {
                    window.clearTimeout(timer);
                    resolve();
                }
            };
            port.onmessageerror = () => {
                window.clearTimeout(timer);
                reject(new Error("The iframe connection failed."));
            };

            try {
                // "/" lets the browser match the sender's origin, including custom schemes.
                window.parent.postMessage(CONNECTION_MESSAGE, { targetOrigin: "/", transfer: [hostPort] });
            } catch (error) {
                window.clearTimeout(timer);
                reject(error);
            }
        });
    } catch (error) {
        close();
        hostPort.close();
        throw error;
    }

    // After the handshake, the same port carries responses without further window messages.
    port.onmessage = (event: MessageEvent<unknown>) => {
        const response = event.data;
        if (!isRecord(response) || response.type !== "response" || !isRequestId(response.id)) {
            return;
        }

        const call = pending.get(response.id);
        if (!call) {
            return;
        }

        if (response.ok === true && Object.hasOwn(response, "result")) {
            call.resolve(response.result);
        } else if (response.ok === false && typeof response.error === "string") {
            call.reject(new Error(response.error));
        } else {
            return;
        }
        window.clearTimeout(call.timer);
        pending.delete(response.id);
    };
    port.onmessageerror = close;

    return {
        /**
         * Send one method call and match its reply by request ID.
         *
         * @param method - Name registered by the host.
         *
         * @param params - Optional structured-cloneable payload.
         *
         * @returns The host result, or a rejected promise on failure.
         */
        async call(method, params) {
            if (closed) {
                throw new Error("The iframe connection closed.");
            }
            if (typeof method !== "string" || method.length === 0) {
                throw new Error("A method name is required.");
            }

            const id = ++nextId;
            return new Promise<unknown>((resolve, reject) => {
                const timer = window.setTimeout(() => {
                    pending.delete(id);
                    reject(new Error("The iframe request timed out."));
                }, timeoutMs);

                pending.set(id, { resolve, reject, timer });
                try {
                    port.postMessage({ type: "request", id, method, params });
                } catch (error) {
                    window.clearTimeout(timer);
                    pending.delete(id);
                    reject(error);
                }
            });
        },
        close,
    };
}
