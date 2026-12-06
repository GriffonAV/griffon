# Griffon iframe SDK

The host registers typed handlers and the iframe calls them over a dedicated
`MessageChannel`. The browser restricts the connection to the sender's own
origin, so callers can use the same code with Vite and Tauri. The host also
checks that the connection came from the registered iframe.

## Host

Set the iframe's `src` to a same-origin URL and register the bridge before its
script calls `connectToHost()`. Call `bridge.close()` when removing the iframe
or unmounting its host.

```ts
import { attachIframe, defineHandler } from "./gui";

const bridge = attachIframe(iframe, {
    ping: defineHandler(
        (value): value is string => typeof value === "string",
        (name) => `Hello, ${name}!`,
    ),
});
```

## Iframe

```ts
import { connectToHost } from "./plugin";

const client = await connectToHost();
const reply = await client.call("ping", "Griffon");
console.log(reply);
client.close();
```

Handlers can return promises. Arguments and results must support structured
cloning. The optional timeout passed to `connectToHost(timeoutMs)` applies
separately to the connection and each call. Callers should handle rejected
promises. Closing the iframe client rejects its pending calls immediately.
