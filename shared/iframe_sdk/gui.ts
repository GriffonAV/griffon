import {
    CONNECTION_MESSAGE,
    isLocalTauriUrl,
    isRecord,
    isRequestId,
    READY_MESSAGE,
} from "./protocol";

type Handler = (params: unknown) => unknown;

class InvalidParamsError extends Error {}

/**
 * Validate the wire payload before calling a typed handler.
 *
 * @param validate - Runtime type guard.
 *
 * @param run - Handler for validated parameters.
 *
 * @returns A function suitable for the host handler map.
 */
export function defineHandler<Params>(
    validate: (params: unknown) => params is Params,
    run: (params: Params) => unknown,
): Handler {
    return (params) => {
        if (!validate(params)) {
            throw new InvalidParamsError();
        }

        return run(params);
    };
}

/**
 * Attach an SDK bridge to one same-origin iframe.
 *
 * @param iframe - Frame allowed to connect.
 *
 * @param handlers - Methods exposed to that frame.
 *
 * @returns A handle for closing the bridge.
 */
export function attachIframe(iframe: HTMLIFrameElement, handlers: Record<string, Handler>) {
    const iframeUrl = new URL(iframe.src, window.location.href);
    const fromLocalTauri = isLocalTauriUrl(window.location) && isLocalTauriUrl(iframeUrl);
    const sameOrigin = iframeUrl.origin !== "null" && iframeUrl.origin === window.location.origin;

    if (iframe.srcdoc || (!fromLocalTauri && !sameOrigin)) {
        throw new Error("The iframe SDK requires a same-origin iframe URL.");
    }

    const registeredHandlers = new Map(Object.entries(handlers));
    let activePort: MessagePort | undefined;

    /**
     * Validate a request and reply with the same request ID.
     *
     * @param port - Port that received the request.
     *
     * @param request - Untrusted message payload.
     */
    async function handleRequest(port: MessagePort, request: unknown) {
        if (!isRecord(request) || request.type !== "request" || !isRequestId(request.id)) {
            return;
        }

        const { id, method, params } = request;
        if (typeof method !== "string" || !Object.hasOwn(request, "params")) {
            port.postMessage({ type: "response", id, ok: false, error: "Invalid request." });
            return;
        }

        const handler = registeredHandlers.get(method);
        if (!handler) {
            port.postMessage({ type: "response", id, ok: false, error: "Unknown method." });
            return;
        }

        try {
            const result = await handler(params);
            port.postMessage({ type: "response", id, ok: true, result });
        } catch (error) {
            const message = error instanceof InvalidParamsError
                ? "Invalid parameters."
                : "Handler failed.";
            port.postMessage({ type: "response", id, ok: false, error: message });
        }
    }

    /**
     * Accept a versioned connection from the registered window and origin.
     *
     * @param event - Window message carrying the transferred port.
     */
    function handleConnection(event: MessageEvent<unknown>) {
        const [port] = event.ports;
        if (
            !event.source ||
            event.source !== iframe.contentWindow ||
            event.origin !== window.origin ||
            event.data !== CONNECTION_MESSAGE ||
            !port ||
            event.ports.length !== 1
        ) {
            return;
        }

        // Some Tauri webviews serialize their custom origin as null. Also verify the frame location.
        if (event.origin === "null") {
            try {
                if (!fromLocalTauri || !isLocalTauriUrl(iframe.contentWindow.location)) {
                    return;
                }
            } catch {
                return;
            }
        }

        // A reloaded iframe opens a new connection and replaces the previous port.
        activePort?.close();
        activePort = port;
        port.onmessage = (message: MessageEvent<unknown>) => {
            void handleRequest(port, message.data);
        };
        port.onmessageerror = () => port.close();
        port.postMessage(READY_MESSAGE);
    }

    window.addEventListener("message", handleConnection);

    return {
        /** Release the bridge connection and its resources. */
        close() {
            window.removeEventListener("message", handleConnection);
            activePort?.close();
            activePort = undefined;
        },
    };
}
