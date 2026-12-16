import assert from "node:assert/strict";
import test from "node:test";

import type { GriffonManifest, GriffonStore, InteractionStep } from "../components/types.ts";
import {
  deferCoordinatorInvalidation,
  executeManifestAction,
  ManifestActionCoordinator,
  PluginInvocationError,
} from "./griffonStore.ts";

function manifest(
  store: GriffonStore,
  steps: InteractionStep[],
  action = "change"
): GriffonManifest {
  return {
    plugin: {
      name: "Fixture",
      id: "fixture",
      version: "1.0.0",
      author: "Griffon",
      description: "Store test fixture",
      uuid: "00000000-0000-0000-0000-000000000000",
      tabs: [],
    },
    ui: { sections: [] },
    store,
    interactions: [{ id: `${action}-interaction`, on: action, steps }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test("nested set returns a new store without mutating the manifest store", async () => {
  const initial = { system: { enabled: false } };
  const definition = manifest(initial, [{ type: "set", key: "store.system.enabled", value: true }]);

  const result = await executeManifestAction(definition, "change", initial, async () => "");

  assert.deepEqual(result.store, { system: { enabled: true } });
  assert.notStrictEqual(result.store, initial);
  assert.notStrictEqual(result.store.system, initial.system);
  assert.equal(initial.system.enabled, false);
  assert.equal(result.didCallPlugin, false);
});

test("execute_function stores parsed JSON at a nested key", async () => {
  const initial = { asus: { availability: "loading" } };
  const definition = manifest(initial, [
    {
      type: "execute_function",
      fn: "bootstrap",
      key: "store.asus",
      returnType: "json",
    },
  ]);

  const result = await executeManifestAction(
    definition,
    "change",
    initial,
    async () => '{"availability":"ready","profile":"balanced"}'
  );

  assert.deepEqual(result.store, {
    asus: { availability: "ready", profile: "balanced" },
  });
  assert.equal(result.didCallPlugin, true);
});

test("execute_function serializes event objects as one JSON argument", async () => {
  const definition = manifest({}, [
    {
      type: "execute_function",
      fn: "set_profile",
      from: "event.value",
    },
  ]);
  const calls: Array<{ name: string; args: string[] }> = [];

  await executeManifestAction(
    definition,
    "change",
    {},
    async (name, args) => {
      calls.push({ name, args });
      return "null";
    },
    { value: { profile: "performance", source: "profile-control" } }
  );

  assert.deepEqual(calls, [
    {
      name: "set_profile",
      args: ['{"profile":"performance","source":"profile-control"}'],
    },
  ]);
});

test("an execute_function without a function name does not report a plugin call", async () => {
  const definition = manifest({}, [{ type: "execute_function", returnType: "json" }]);

  const result = await executeManifestAction(definition, "change", {}, async () =>
    assert.fail("the plugin must not be called")
  );

  assert.equal(result.didCallPlugin, false);
});

test("unknown interaction steps leave the store unchanged", async () => {
  const initial = { value: "before" };
  const definition = manifest(initial, [{ type: "future_step" } as unknown as InteractionStep]);

  const result = await executeManifestAction(definition, "change", initial, async () =>
    assert.fail("the plugin must not be called")
  );

  assert.deepEqual(result.store, initial);
  assert.equal(result.didCallPlugin, false);
});

test("router error envelopes preserve the previous store and expose code and message", async () => {
  const initial = { system: { enabled: false } };
  const definition = manifest(initial, [
    { type: "set", key: "store.system.enabled", value: true },
    {
      type: "execute_function",
      fn: "set_enabled",
      returnType: "json",
    },
  ]);
  const coordinator = new ManifestActionCoordinator(
    definition,
    async () => '{"ok":false,"code":1102,"message":"permission denied"}'
  );

  const outcome = await coordinator.run("change");

  assert.equal(outcome.status, "error");
  if (outcome.status !== "error") {
    assert.fail("expected an error outcome");
  }
  assert.equal(outcome.error.code, 1102);
  assert.equal(outcome.error.message, "permission denied");
  assert.deepEqual(outcome.store, initial);
  assert.deepEqual(coordinator.snapshot().store, initial);
});

test("domain responses with ok false remain usable store data", async () => {
  const initial = { result: null };
  const definition = manifest(initial, [
    {
      type: "execute_function",
      fn: "delete_selected",
      key: "store.result",
      returnType: "json",
    },
  ]);
  const response = {
    ok: false,
    deleted_count: 1,
    deleted_bytes: 4096,
    failed: [{ path: "/tmp/busy", message: "in use" }],
  };

  const result = await executeManifestAction(
    definition,
    "change",
    initial,
    async () => JSON.stringify(response),
  );

  assert.deepEqual(result.store, { result: response });
});

test("malformed json requested as json is an action error", async () => {
  const definition = manifest({ result: null }, [
    {
      type: "execute_function",
      fn: "snapshot",
      key: "store.result",
      returnType: "json",
    },
  ]);

  await assert.rejects(
    executeManifestAction(definition, "change", { result: null }, async () => "not-json"),
    (error: unknown) =>
      error instanceof PluginInvocationError &&
      error.code === -32603 &&
      error.message === "Plugin returned malformed JSON"
  );
});

test("transport errors are bounded instead of exposing backend details", async () => {
  const definition = manifest({}, [{ type: "execute_function", fn: "poll", returnType: "json" }]);
  const coordinator = new ManifestActionCoordinator(definition, async () => {
    throw new Error("socket /run/griffon/griffon.sock disconnected");
  });

  const outcome = await coordinator.run("change");

  assert.equal(outcome.status, "error");
  if (outcome.status !== "error") {
    assert.fail("expected an error outcome");
  }
  assert.equal(outcome.error.code, -32603);
  assert.equal(outcome.error.message, "Plugin call failed");
});

test("a second action is busy instead of queued", async () => {
  const pending = deferred<string>();
  let calls = 0;
  const definition = manifest({}, [{ type: "execute_function", fn: "poll", returnType: "json" }]);
  const coordinator = new ManifestActionCoordinator(definition, async () => {
    calls += 1;
    return pending.promise;
  });

  const first = coordinator.run("change", undefined, "poll-button");
  const second = await coordinator.run("change", undefined, "poll-button");

  assert.equal(second.status, "busy");
  assert.equal(calls, 1);
  pending.resolve("{}");
  assert.equal((await first).status, "success");
});

test("invalidate causes an unresolved action result to be ignored", async () => {
  const pending = deferred<string>();
  const publishedStores: GriffonStore[] = [];
  const initial = { result: "before" };
  const definition = manifest(initial, [
    {
      type: "execute_function",
      fn: "snapshot",
      key: "store.result",
      returnType: "json",
    },
  ]);
  const coordinator = new ManifestActionCoordinator(
    definition,
    async () => pending.promise,
    (store) => publishedStores.push(store)
  );

  const running = coordinator.run("change");
  coordinator.invalidate();
  pending.resolve('"after"');

  const outcome = await running;
  assert.equal(outcome.status, "ignored");
  assert.deepEqual(coordinator.snapshot().store, initial);
  assert.deepEqual(publishedStores, []);
});

test("invalidate prevents later steps of an unresolved action from dispatching", async () => {
  const pending = deferred<string>();
  const calls: string[] = [];
  const definition = manifest({}, [
    { type: "execute_function", fn: "restore", returnType: "json" },
    { type: "execute_function", fn: "list", returnType: "json" },
  ]);
  const coordinator = new ManifestActionCoordinator(
    definition,
    async (name) => {
      calls.push(name);
      return name === "restore" ? pending.promise : "{}";
    },
  );

  const running = coordinator.run("change");
  coordinator.invalidate();
  pending.resolve("{}");

  assert.equal((await running).status, "ignored");
  assert.deepEqual(calls, ["restore"]);
});

test("deferred retirement lets lifecycle unmount dispatch before invalidation", async () => {
  const pending = deferred<string>();
  let calls = 0;
  let released = false;
  const definition = manifest(
    {},
    [{ type: "execute_function", fn: "deactivate", returnType: "json" }],
    "unmount"
  );
  const coordinator = new ManifestActionCoordinator(definition, async () => {
    calls += 1;
    return pending.promise;
  });

  deferCoordinatorInvalidation(coordinator, () => {
    released = true;
  });
  const unmount = coordinator.run("unmount");

  assert.equal(calls, 1);
  await Promise.resolve();
  assert.equal(released, true);
  pending.resolve("{}");
  assert.equal((await unmount).status, "ignored");
});

test("replaceManifest resets the coordinator to the new manifest store", () => {
  const coordinator = new ManifestActionCoordinator(
    manifest({ generation: 1 }, []),
    async () => "null"
  );

  coordinator.replaceManifest(manifest({ generation: 2 }, []));

  assert.deepEqual(coordinator.snapshot().store, { generation: 2 });
});
