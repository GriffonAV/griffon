# Integrate a Griffon iframe app

The iframe app imports the SDK client, opens a connection to Griffon, and calls
methods that the host has registered for that iframe.

## 1. Include the client in your app

Import `connectToHost` from [`plugin.ts`](./plugin.ts) in your app's browser entry
point. Adjust the import path to match your project. The example below uses the
path from `gui/test/index.ts` in the Griffon repository.

Load that entry point as a module and have your build tool compile TypeScript.
Serve the iframe on Griffon's own origin in development. When packaging the
desktop app, include the iframe HTML and its built assets in the frontend output
that Tauri embeds. With Vite, add the iframe HTML as a build entry if it lives
outside the main page. The SDK discovers the current origin at runtime.

Agree on startup order and the method contract with the host before connecting.

- The host calls `attachIframe()` for your iframe before your entry point calls
  `connectToHost()`.
- The host and iframe agree on each method name, the accepted parameters, and the
  expected result. The sample below assumes the host registers `ping` with a
  string parameter and a string result.

## 2. Connect and call a method

```ts
import { connectToHost } from "../../shared/iframe_sdk/plugin";

async function checkHost() {
    const client = await connectToHost();

    try {
        const reply = await client.call("ping", "Griffon");
        if (typeof reply !== "string") {
            throw new Error("Expected a text reply from ping.");
        }

        console.log(reply);
    } finally {
        client.close();
    }
}

void checkHost().catch((error: unknown) => {
    console.error("Could not check the Griffon connection.", error);
});
```

In an interactive app, keep one client for the lifetime of the app and reuse it
for calls from buttons, forms, or other actions. Close it in your app's teardown
hook. The example closes immediately because it makes one call.

`call(method, params?)` accepts a single optional parameter value. Use an object
if the method needs several fields. Parameters and results must support
structured cloning, which supports plain objects and arrays and excludes
functions and DOM nodes. The return type is `unknown`, so check the result shape
before using it.

## 3. Handle failures

| What you see | What to check |
| --- | --- |
| The connection times out | Confirm the page is inside the iframe, both pages are on the same origin, and the host attached the bridge before the app connected. |
| `Unknown method.` | Check the method name against the handlers registered for this iframe. |
| `Invalid parameters.` | Check the shape and types expected by the host handler. |
| A request times out | The host may still be running the handler. Retrying a call can repeat its side effects. |

`connectToHost()` defaults to five seconds for the handshake and five seconds
for each call. Pass a custom duration in milliseconds when connecting if your
app needs a different limit. Closing the client rejects any pending calls.

See [SDK architecture](./ARCHITECTURE.md) for message validation and lifecycle
details.
