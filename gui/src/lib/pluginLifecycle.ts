import type { PluginLifecycle } from "../components/types.ts";
import type {
  ActionOutcome,
  PluginInvocationError,
} from "./griffonStore.ts";

const DEFAULT_POLL_INTERVAL_MS = 2000;
const MINIMUM_POLL_INTERVAL_MS = 1000;
const FIRST_FAILURE_DELAY_MS = 5000;
const REPEATED_FAILURE_DELAY_MS = 15_000;

export type LifecycleState = {
  phase: "idle" | "mounting" | "ready" | "stopped" | "stale";
  error: PluginInvocationError | null;
  lastSuccessAt: number | null;
};

export interface LifecycleClock {
  now(): number;
  setTimeout(
    callback: () => void | Promise<void>,
    delayMs: number,
  ): unknown;
  clearTimeout(handle: unknown): void;
}

export type LifecycleActionRunner = (action: string) => Promise<ActionOutcome>;

export const systemLifecycleClock: LifecycleClock = {
  now: () => Date.now(),
  setTimeout(callback, delayMs) {
    return globalThis.setTimeout(() => void callback(), delayMs);
  },
  clearTimeout(handle) {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

const initialState = (): LifecycleState => ({
  phase: "idle",
  error: null,
  lastSuccessAt: null,
});

function ignoredOutcome(): ActionOutcome {
  return { status: "ignored", store: {} };
}

function valueAtPath(store: Record<string, unknown>, path?: string): unknown {
  if (!path?.trim()) return undefined;

  let trimmed = path.trim();
  if (trimmed.startsWith("store.")) {
    trimmed = trimmed.slice("store.".length);
  }

  let current: unknown = store;
  for (const part of trimmed.split(".").filter(Boolean)) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export class PluginLifecycleController {
  private readonly lifecycle: PluginLifecycle;
  private readonly runAction: LifecycleActionRunner;
  private readonly onStateChange: (state: LifecycleState) => void;
  private readonly clock: LifecycleClock;
  private readonly invalidatePendingAction: () => void;
  private state = initialState();
  private timer: unknown;
  private visible = true;
  private disposed = false;
  private sessionActive = false;
  private sessionToken = 0;
  private consecutiveFailures = 0;
  private stableStopped = false;
  private inFlight: Promise<ActionOutcome> | null = null;
  private visibilityTransition: Promise<void> = Promise.resolve();

  constructor(
    lifecycle: PluginLifecycle,
    runAction: LifecycleActionRunner,
    onStateChange: (state: LifecycleState) => void,
    clock: LifecycleClock = systemLifecycleClock,
    invalidatePendingAction: () => void = () => undefined,
  ) {
    this.lifecycle = lifecycle;
    this.runAction = runAction;
    this.onStateChange = onStateChange;
    this.clock = clock;
    this.invalidatePendingAction = invalidatePendingAction;
  }

  activate(): Promise<ActionOutcome> {
    return this.startMount(false);
  }

  refresh(): Promise<ActionOutcome> {
    this.stableStopped = false;
    return this.startMount(true);
  }

  setVisible(visible: boolean): Promise<void> {
    if (this.disposed || visible === this.visible) return Promise.resolve();
    if (!this.lifecycle.pause_when_hidden) return Promise.resolve();

    this.visible = visible;
    if (!visible) {
      this.cancelTimer();
      this.sessionToken += 1;
      this.invalidatePendingAction();
    }

    this.visibilityTransition = this.visibilityTransition.then(async () => {
      if (!visible) {
        const shouldDeactivate = this.sessionActive;
        this.sessionActive = false;
        this.consecutiveFailures = 0;
        if (!this.stableStopped) {
          this.setState({ ...this.state, phase: "idle", error: null });
        }
        await this.inFlight;
        if (shouldDeactivate && this.lifecycle.unmount_action) {
          await this.runAction(this.lifecycle.unmount_action);
        }
        return;
      }

      if (this.stableStopped) return;
      await this.startMount(true);
    });
    return this.visibilityTransition;
  }

  reconcileAfterWrite(): void {
    if (
      this.disposed ||
      !this.visible ||
      !this.sessionActive ||
      !this.lifecycle.poll_action ||
      this.state.phase === "stopped"
    ) {
      return;
    }

    const token = this.sessionToken;
    this.schedule(() => this.poll(token), 0);
  }

  dispose(): void {
    if (this.disposed) return;

    const shouldDeactivate = this.sessionActive;
    this.disposed = true;
    this.sessionActive = false;
    this.sessionToken += 1;
    this.cancelTimer();
    this.invalidatePendingAction();

    if (shouldDeactivate && this.lifecycle.unmount_action) {
      void (async () => {
        await this.inFlight;
        await this.runAction(this.lifecycle.unmount_action!);
      })();
    }
  }

  snapshot(): LifecycleState {
    return { ...this.state };
  }

  private async startMount(force: boolean): Promise<ActionOutcome> {
    if (this.disposed || !this.visible) return ignoredOutcome();
    if (this.sessionActive && !force) return ignoredOutcome();

    this.cancelTimer();
    this.sessionActive = true;
    this.sessionToken += 1;
    const token = this.sessionToken;
    this.setState({ ...this.state, phase: "mounting", error: null });

    const operation = this.runAction(this.lifecycle.mount_action);
    this.inFlight = operation;
    const outcome = await operation;
    if (this.inFlight === operation) this.inFlight = null;
    if (!this.isCurrent(token)) return ignoredOutcome();

    switch (outcome.status) {
      case "success":
        this.handleSuccess(outcome, token);
        break;
      case "error":
        this.handleFailure(outcome.error, async () => {
          await this.startMount(true);
        });
        break;
      case "busy":
        this.schedule(async () => {
          await this.startMount(true);
        }, this.pollIntervalMilliseconds());
        break;
      case "ignored":
        break;
    }

    return outcome;
  }

  private async poll(token: number): Promise<void> {
    if (!this.isCurrent(token) || !this.lifecycle.poll_action) return;

    const operation = this.runAction(this.lifecycle.poll_action);
    this.inFlight = operation;
    const outcome = await operation;
    if (this.inFlight === operation) this.inFlight = null;
    if (!this.isCurrent(token)) return;

    switch (outcome.status) {
      case "success":
        this.handleSuccess(outcome, token);
        break;
      case "error":
        this.handleFailure(outcome.error, () => this.poll(token));
        break;
      case "busy":
        this.schedule(
          () => this.poll(token),
          this.pollIntervalMilliseconds(),
        );
        break;
      case "ignored":
        break;
    }
  }

  private handleSuccess(
    outcome: Extract<ActionOutcome, { status: "success" }>,
    token: number,
  ): void {
    this.consecutiveFailures = 0;
    const state: LifecycleState = {
      phase: this.isStableStop(outcome.store) ? "stopped" : "ready",
      error: null,
      lastSuccessAt: this.clock.now(),
    };
    this.stableStopped = state.phase === "stopped";
    this.setState(state);

    if (state.phase === "ready" && this.lifecycle.poll_action) {
      this.schedule(() => this.poll(token), this.pollIntervalMilliseconds());
    }
  }

  private handleFailure(
    error: PluginInvocationError,
    retry: () => void | Promise<void>,
  ): void {
    this.consecutiveFailures += 1;
    this.setState({ ...this.state, phase: "stale", error });
    const delay =
      this.consecutiveFailures === 1
        ? FIRST_FAILURE_DELAY_MS
        : REPEATED_FAILURE_DELAY_MS;
    this.schedule(retry, delay);
  }

  private isStableStop(store: Record<string, unknown>): boolean {
    const status = valueAtPath(store, this.lifecycle.status_path);
    return (
      typeof status === "string" &&
      this.lifecycle.stop_polling_when.includes(status)
    );
  }

  private pollIntervalMilliseconds(): number {
    return Math.max(
      MINIMUM_POLL_INTERVAL_MS,
      this.lifecycle.poll_interval_ms ?? DEFAULT_POLL_INTERVAL_MS,
    );
  }

  private isCurrent(token: number): boolean {
    return (
      !this.disposed &&
      this.visible &&
      this.sessionActive &&
      token === this.sessionToken
    );
  }

  private schedule(
    callback: () => void | Promise<void>,
    delayMs: number,
  ): void {
    this.cancelTimer();
    this.timer = this.clock.setTimeout(async () => {
      this.timer = undefined;
      await callback();
    }, delayMs);
  }

  private cancelTimer(): void {
    if (this.timer === undefined) return;
    this.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private setState(state: LifecycleState): void {
    if (this.disposed) return;
    this.state = state;
    this.onStateChange({ ...state });
  }
}
