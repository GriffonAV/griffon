import assert from "node:assert/strict";
import test from "node:test";

import type { PluginLifecycle } from "../components/types.ts";
import {
  type ActionOutcome,
  PluginInvocationError,
} from "./griffonStore.ts";
import {
  type LifecycleClock,
  type LifecycleState,
  PluginLifecycleController,
} from "./pluginLifecycle.ts";

class FakeClock implements LifecycleClock {
  private currentTime = 0;
  private nextId = 1;
  private readonly tasks = new Map<
    number,
    { at: number; callback: () => void | Promise<void> }
  >();

  now(): number {
    return this.currentTime;
  }

  setTimeout(
    callback: () => void | Promise<void>,
    delayMs: number,
  ): number {
    const id = this.nextId;
    this.nextId += 1;
    this.tasks.set(id, { at: this.currentTime + delayMs, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") this.tasks.delete(handle);
  }

  pendingCount(): number {
    return this.tasks.size;
  }

  async advance(delayMs: number): Promise<void> {
    const target = this.currentTime + delayMs;

    while (true) {
      const next = [...this.tasks.entries()]
        .filter(([, task]) => task.at <= target)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!next) break;

      const [id, task] = next;
      this.tasks.delete(id);
      this.currentTime = task.at;
      await task.callback();
    }

    this.currentTime = target;
  }
}

function lifecycle(overrides: Partial<PluginLifecycle> = {}): PluginLifecycle {
  return {
    mount_action: "mount",
    unmount_action: "unmount",
    poll_action: "poll",
    poll_interval_ms: 2000,
    pause_when_hidden: true,
    status_path: "asus.availability",
    stop_polling_when: [
      "missing_service",
      "incompatible_service",
      "unsupported_hardware",
    ],
    ...overrides,
  };
}

function success(store: Record<string, unknown> = {}): ActionOutcome {
  return { status: "success", store, didCallPlugin: true };
}

function failure(message = "temporary failure"): ActionOutcome {
  return {
    status: "error",
    store: {},
    error: new PluginInvocationError(1199, message),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

test("mounts once and polls every configured 2000 milliseconds", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      return success({ asus: { availability: "ready" } });
    },
    () => undefined,
    clock,
  );

  await controller.activate();
  assert.deepEqual(calls, ["mount"]);
  await clock.advance(1999);
  assert.deepEqual(calls, ["mount"]);
  await clock.advance(1);
  assert.deepEqual(calls, ["mount", "poll"]);
  await clock.advance(2000);
  assert.deepEqual(calls, ["mount", "poll", "poll"]);
});

test("clamps a 250 millisecond poll interval to 1000 milliseconds", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  const controller = new PluginLifecycleController(
    lifecycle({ poll_interval_ms: 250 }),
    async (action) => {
      calls.push(action);
      return success();
    },
    () => undefined,
    clock,
  );

  await controller.activate();
  await clock.advance(999);
  assert.deepEqual(calls, ["mount"]);
  await clock.advance(1);
  assert.deepEqual(calls, ["mount", "poll"]);
});

test("a busy poll tick is skipped instead of queued", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  let polls = 0;
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      if (action === "poll" && polls++ === 0) {
        return { status: "busy", store: {} };
      }
      return success();
    },
    () => undefined,
    clock,
  );

  await controller.activate();
  await clock.advance(2000);
  assert.deepEqual(calls, ["mount", "poll"]);
  assert.equal(clock.pendingCount(), 1);
  await clock.advance(1999);
  assert.deepEqual(calls, ["mount", "poll"]);
  await clock.advance(1);
  assert.deepEqual(calls, ["mount", "poll", "poll"]);
});

test("poll failures back off to 5 then 15 seconds and reset after success", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  let polls = 0;
  const states: LifecycleState[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      if (action === "poll" && polls++ < 2) return failure();
      return success();
    },
    (state) => states.push(state),
    clock,
  );

  await controller.activate();
  await clock.advance(2000);
  assert.equal(states.at(-1)?.phase, "stale");
  await clock.advance(4999);
  assert.equal(calls.filter((action) => action === "poll").length, 1);
  await clock.advance(1);
  assert.equal(calls.filter((action) => action === "poll").length, 2);
  await clock.advance(14999);
  assert.equal(calls.filter((action) => action === "poll").length, 2);
  await clock.advance(1);
  assert.equal(calls.filter((action) => action === "poll").length, 3);
  assert.equal(states.at(-1)?.phase, "ready");
  await clock.advance(1999);
  assert.equal(calls.filter((action) => action === "poll").length, 3);
  await clock.advance(1);
  assert.equal(calls.filter((action) => action === "poll").length, 4);
});

test("a configured stable availability stops automatic polling", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  const states: LifecycleState[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      return success({ asus: { availability: "missing_service" } });
    },
    (state) => states.push(state),
    clock,
  );

  await controller.activate();
  assert.equal(states.at(-1)?.phase, "stopped");
  await clock.advance(60_000);
  assert.deepEqual(calls, ["mount"]);
  assert.equal(clock.pendingCount(), 0);
});

test("a stable stopped lifecycle stays stopped across hide and show", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      return success({ asus: { availability: "missing_service" } });
    },
    () => undefined,
    clock,
  );

  await controller.activate();
  await controller.setVisible(false);
  await controller.setVisible(true);

  assert.deepEqual(calls, ["mount", "unmount"]);
  assert.equal(controller.snapshot().phase, "stopped");
});

test("rapid hidden and visible transitions deactivate and remount once", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      return success();
    },
    () => undefined,
    clock,
  );

  await controller.activate();
  await controller.setVisible(false);
  await controller.setVisible(false);
  await clock.advance(10_000);
  await controller.setVisible(true);
  await controller.setVisible(true);

  assert.deepEqual(calls, ["mount", "unmount", "mount"]);
  assert.equal(clock.pendingCount(), 1);
});

test("pause_when_hidden false keeps the active polling session running", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  const controller = new PluginLifecycleController(
    lifecycle({ pause_when_hidden: false }),
    async (action) => {
      calls.push(action);
      return success();
    },
    () => undefined,
    clock,
  );

  await controller.activate();
  await controller.setVisible(false);
  await clock.advance(2000);

  assert.deepEqual(calls, ["mount", "poll"]);
});

test("dispose ignores a late mount result and leaves no timer", async () => {
  const clock = new FakeClock();
  const pendingMount = deferred<ActionOutcome>();
  const calls: string[] = [];
  const states: LifecycleState[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      if (action === "mount") return pendingMount.promise;
      return success();
    },
    (state) => states.push(state),
    clock,
  );

  const activation = controller.activate();
  controller.dispose();
  const stateCountAfterDispose = states.length;
  pendingMount.resolve(success());
  await activation;

  assert.deepEqual(calls, ["mount", "unmount"]);
  assert.equal(states.length, stateCountAfterDispose);
  assert.equal(clock.pendingCount(), 0);
});

test("hide invalidates an in-flight mount before deactivating and remounting", async () => {
  const clock = new FakeClock();
  const pendingMount = deferred<ActionOutcome>();
  const calls: string[] = [];
  let invalidations = 0;
  let mounts = 0;
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      if (action === "mount" && mounts++ === 0) return pendingMount.promise;
      return success({ asus: { availability: "ready" } });
    },
    () => undefined,
    clock,
    () => {
      invalidations += 1;
    },
  );

  const activation = controller.activate();
  const hidden = controller.setVisible(false);
  const shown = controller.setVisible(true);
  assert.equal(invalidations, 1);
  assert.deepEqual(calls, ["mount"]);

  pendingMount.resolve({ status: "ignored", store: {} });
  await Promise.all([activation, hidden, shown]);

  assert.deepEqual(calls, ["mount", "unmount", "mount"]);
  assert.equal(controller.snapshot().phase, "ready");
});

test("hide waits for an in-flight poll before deactivating", async () => {
  const clock = new FakeClock();
  const pendingPoll = deferred<ActionOutcome>();
  const calls: string[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      if (action === "poll") return pendingPoll.promise;
      return success();
    },
    () => undefined,
    clock,
    () => undefined,
  );

  await controller.activate();
  const tick = clock.advance(2000);
  const hidden = controller.setVisible(false);
  assert.deepEqual(calls, ["mount", "poll"]);
  pendingPoll.resolve({ status: "ignored", store: {} });
  await Promise.all([tick, hidden]);
  assert.deepEqual(calls, ["mount", "poll", "unmount"]);
});

test("manual refresh restarts a stable stopped lifecycle", async () => {
  const clock = new FakeClock();
  let mounts = 0;
  const states: LifecycleState[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      if (action === "mount" && mounts++ === 0) {
        return success({ asus: { availability: "unsupported_hardware" } });
      }
      return success({ asus: { availability: "ready" } });
    },
    (state) => states.push(state),
    clock,
  );

  await controller.activate();
  assert.equal(states.at(-1)?.phase, "stopped");
  await controller.refresh();
  assert.equal(states.at(-1)?.phase, "ready");
  assert.equal(clock.pendingCount(), 1);
});

test("a successful user write schedules one immediate reconciliation poll", async () => {
  const clock = new FakeClock();
  const calls: string[] = [];
  const controller = new PluginLifecycleController(
    lifecycle(),
    async (action) => {
      calls.push(action);
      return success();
    },
    () => undefined,
    clock,
  );

  await controller.activate();
  controller.reconcileAfterWrite();
  assert.equal(clock.pendingCount(), 1);
  await clock.advance(0);
  assert.deepEqual(calls, ["mount", "poll"]);
  assert.equal(clock.pendingCount(), 1);
});
