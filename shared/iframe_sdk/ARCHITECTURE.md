# Griffon iframe SDK architecture

The SDK lets an embedded app call functions that Griffon registers for that
iframe. The initial handshake uses window messaging. Calls and replies then
travel over a dedicated `MessageChannel`.

| Module | Responsibility |
| --- | --- |
| [`gui.ts`](./gui.ts) | Attaches the host bridge to a specific iframe, validates connection messages, and dispatches calls to registered handlers. |
| [`plugin.ts`](./plugin.ts) | Connects from inside the iframe, tracks pending calls, validates responses, and manages timeouts. |
| [`protocol.ts`](./protocol.ts) | Defines versioned handshake messages, the default timeout, and common validation helpers. |

## Connection

1. Griffon calls `attachIframe(iframe, handlers)` after setting the iframe URL.
   The bridge checks the configured URL and starts listening for a connection.
2. The iframe calls `connectToHost()`, creates a `MessageChannel`, and transfers
   one port to its parent with the `griffon:iframe-sdk:connect:v1` message.
   `postMessage()` uses `targetOrigin: "/"`, which asks the browser to match
   the sender's own origin. This avoids a hardcoded Vite or Tauri address.
3. Griffon checks that the message came from the attached iframe's window, that
   the event origin matches the host's effective origin, and that exactly one
   port arrived with the expected handshake message. For an origin serialized
   as `"null"`, the bridge also requires a local Tauri URL and verifies that it
   can read the iframe's current local Tauri location.
4. The host closes any previous port for that bridge and acknowledges on the
   new port with `griffon:iframe-sdk:ready:v1`. The client resolves the
   connection promise after receiving the acknowledgement.

## Requests and replies

| Direction | Message fields |
| --- | --- |
| Iframe to host | `{ type: "request", id, method, params }` |
| Host to iframe, success | `{ type: "response", id, ok: true, result }` |
| Host to iframe, failure | `{ type: "response", id, ok: false, error }` |

The iframe assigns each call a positive integer ID. The host checks the request
shape and dispatches by method name using the handler map supplied to
`attachIframe()`. A handler created with `defineHandler()` validates the
parameters with a runtime type guard before running. A handler can return a
value or a promise. The host sends a generic error if the handler throws or its
result cannot be cloned.

The client matches each response to a pending call by ID. Concurrent handlers
can finish in any order. Replies with invalid fields or unknown IDs are ignored.

## Lifecycle and trust

The handshake and each call have independent timeouts. A call timeout clears the
client's pending entry while the host handler may continue running. Closing the
iframe client rejects its pending calls immediately. Closing the host bridge
removes the window listener and closes its port. The protocol has no disconnect
message, so pending client calls can run until their timeout if only the host
closes.

The bridge is intended for trusted iframe code served from Griffon's origin.
The host controls which operations it exposes and supplies parameter validators
for those operations. The origin and source checks establish which iframe
connected. They provide no isolation from JavaScript that already shares the
host's origin. The custom-protocol handshake depends on the Tauri webview
treating both documents as same-origin.

See [iframe integration](./IFRAME_INTEGRATION.md) for setup and a client example.
