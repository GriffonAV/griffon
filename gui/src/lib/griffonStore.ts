import type {
  GriffonManifest,
  GriffonStore,
  InteractionStep,
} from "../components/types.ts";
import { resolveFromPath, resolveTemplate } from "./utils.ts";

const INTERNAL_ERROR_CODE = -32603;

export class PluginInvocationError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "PluginInvocationError";
    this.code = code;
  }
}

export type ExecuteActionResult = {
  store: GriffonStore;
  didCallPlugin: boolean;
};

export type ActionState = {
  isBusy: boolean;
  pendingAction: string | null;
  pendingTarget: string | null;
  error: PluginInvocationError | null;
};

export type ActionOutcome =
  | {
      status: "success";
      store: GriffonStore;
      didCallPlugin: boolean;
    }
  | {
      status: "error";
      store: GriffonStore;
      error: PluginInvocationError;
    }
  | { status: "busy"; store: GriffonStore }
  | { status: "ignored"; store: GriffonStore };

type CallPluginFunction = (name: string, args: string[]) => Promise<string>;
type StoreListener = (store: GriffonStore) => void;
type ActionStateListener = (state: ActionState) => void;

const idleActionState = (): ActionState => ({
  isBusy: false,
  pendingAction: null,
  pendingTarget: null,
  error: null,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneValue);
  }

  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, cloneValue(nested)]),
    );
  }

  return value;
}

function cloneStore(store: GriffonStore): GriffonStore {
  return cloneValue(store) as GriffonStore;
}

function setByPath(
  store: GriffonStore,
  path: string | null | undefined,
  value: unknown,
): boolean {
  if (typeof path !== "string") return false;

  let trimmed = path.trim();
  if (!trimmed || trimmed.startsWith("event.")) return false;

  if (trimmed.startsWith("store.")) {
    trimmed = trimmed.slice("store.".length);
  }

  const parts = trimmed.split(".").filter(Boolean);
  if (parts.length === 0) return false;

  let current: Record<string, unknown> = store;
  for (const part of parts.slice(0, -1)) {
    const nested = current[part];
    if (!isRecord(nested)) return false;
    current = nested;
  }

  const last = parts.at(-1);
  if (!last || !Object.hasOwn(current, last)) return false;

  current[last] = cloneValue(value);
  return true;
}

function buildPluginArgs(value: unknown): string[] {
  if (value === undefined || value === null) return [];

  if (Array.isArray(value)) {
    return value.map((item) =>
      typeof item === "string" ? item : JSON.stringify(item),
    );
  }

  if (typeof value === "object") {
    return [JSON.stringify(value)];
  }

  return [String(value)];
}

function routerError(value: unknown): PluginInvocationError | null {
  if (!isRecord(value) || value.ok !== false) return null;

  const code = typeof value.code === "number" ? value.code : INTERNAL_ERROR_CODE;
  const message =
    typeof value.message === "string"
      ? value.message
      : "Plugin returned an error without a message";
  return new PluginInvocationError(code, message);
}

function normalizeInvocationError(error: unknown): PluginInvocationError {
  if (error instanceof PluginInvocationError) return error;
  return new PluginInvocationError(INTERNAL_ERROR_CODE, "Plugin call failed");
}

async function executeFunctionStep(
  step: Extract<InteractionStep, { type: "execute_function" }>,
  store: GriffonStore,
  callPluginFunction: CallPluginFunction,
  event?: unknown,
): Promise<GriffonStore> {
  if (!step.fn) return store;

  const resolvedValue = step.from
    ? resolveFromPath(step.from, { store, event })
    : step.args;
  const raw = await callPluginFunction(step.fn, buildPluginArgs(resolvedValue));

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (step.returnType === "json") {
      throw new PluginInvocationError(
        INTERNAL_ERROR_CODE,
        "Plugin returned malformed JSON",
      );
    }
  }

  const invocationError = routerError(parsed);
  if (invocationError) throw invocationError;

  if (step.key) {
    setByPath(store, step.key, step.returnType === "json" ? parsed : raw);
  }

  return store;
}

async function executeStep(
  current: GriffonStore,
  step: InteractionStep,
  callPluginFunction: CallPluginFunction,
  event?: unknown,
): Promise<ExecuteActionResult> {
  const next = cloneStore(current);

  switch (step.type) {
    case "set": {
      if (step.key) {
        const value = step.from
          ? resolveFromPath(step.from, { store: next, event })
          : step.value;
        setByPath(next, step.key, value);
      }
      return { store: next, didCallPlugin: false };
    }
    case "append_remove": {
      if (!step.key || !step.from) {
        return { store: next, didCallPlugin: false };
      }

      const currentValue = resolveFromPath(step.key, { store: next });
      if (!Array.isArray(currentValue)) {
        return { store: next, didCallPlugin: false };
      }

      const value = resolveTemplate(step.value ?? "", { store: next, event });
      const shouldAppend = resolveFromPath(step.from, { store: next, event });
      const updated =
        shouldAppend === true
          ? [...currentValue, value]
          : currentValue.filter((item: unknown) => item !== value);
      setByPath(next, step.key, updated);
      return { store: next, didCallPlugin: false };
    }
    case "increment":
    case "decrement": {
      if (step.key) {
        const value = Number(resolveFromPath(step.key, { store: next }) ?? 0);
        const amount = Number(step.amount ?? 1);
        setByPath(
          next,
          step.key,
          step.type === "increment" ? value + amount : value - amount,
        );
      }
      return { store: next, didCallPlugin: false };
    }
    case "toggle": {
      if (step.key) {
        const value = Boolean(resolveFromPath(step.key, { store: next }));
        setByPath(next, step.key, !value);
      }
      return { store: next, didCallPlugin: false };
    }
    case "execute_function":
      if (!step.fn) {
        return { store: next, didCallPlugin: false };
      }
      return {
        store: await executeFunctionStep(
          step,
          next,
          callPluginFunction,
          event,
        ),
        didCallPlugin: true,
      };
    case "log":
      if (step.key) {
        const value = resolveFromPath(step.key, { store: next, event });
        console.log(`Log step for key "${step.key}":`, value);
      }
      return { store: next, didCallPlugin: false };
    default:
      return { store: next, didCallPlugin: false };
  }
}

export async function executeManifestAction(
  manifest: GriffonManifest,
  action: string,
  store: GriffonStore,
  callPluginFunction: CallPluginFunction,
  event?: unknown,
): Promise<ExecuteActionResult> {
  let next = cloneStore(store);
  let didCallPlugin = false;

  for (const interaction of manifest.interactions ?? []) {
    if (interaction.on !== action) continue;

    for (const step of interaction.steps ?? []) {
      const result = await executeStep(
        next,
        step,
        callPluginFunction,
        event,
      );
      next = result.store;
      didCallPlugin ||= result.didCallPlugin;
    }
  }

  return { store: next, didCallPlugin };
}

export class ManifestActionCoordinator {
  private manifest: GriffonManifest;
  private readonly callPluginFunction: CallPluginFunction;
  private readonly onStoreChange: StoreListener;
  private readonly onActionStateChange: ActionStateListener;
  private store: GriffonStore;
  private actionState: ActionState = idleActionState();
  private generation = 0;

  constructor(
    manifest: GriffonManifest,
    callPluginFunction: CallPluginFunction,
    onStoreChange: StoreListener = () => undefined,
    onActionStateChange: ActionStateListener = () => undefined,
  ) {
    this.manifest = manifest;
    this.callPluginFunction = callPluginFunction;
    this.onStoreChange = onStoreChange;
    this.onActionStateChange = onActionStateChange;
    this.store = cloneStore(manifest.store ?? {});
  }

  async run(
    action: string,
    event?: unknown,
    target?: string,
  ): Promise<ActionOutcome> {
    if (this.actionState.isBusy) {
      return { status: "busy", store: cloneStore(this.store) };
    }

    const generation = this.generation;
    this.setActionState({
      isBusy: true,
      pendingAction: action,
      pendingTarget: target ?? action,
      error: null,
    });

    try {
      const result = await executeManifestAction(
        this.manifest,
        action,
        this.store,
        this.callPluginFunction,
        event,
      );

      if (generation !== this.generation) {
        return { status: "ignored", store: cloneStore(this.store) };
      }

      this.store = cloneStore(result.store);
      this.onStoreChange(cloneStore(this.store));
      this.setActionState(idleActionState());
      return {
        status: "success",
        store: cloneStore(this.store),
        didCallPlugin: result.didCallPlugin,
      };
    } catch (error) {
      if (generation !== this.generation) {
        return { status: "ignored", store: cloneStore(this.store) };
      }

      const invocationError = normalizeInvocationError(error);
      this.setActionState({
        isBusy: false,
        pendingAction: null,
        pendingTarget: null,
        error: invocationError,
      });
      return {
        status: "error",
        store: cloneStore(this.store),
        error: invocationError,
      };
    }
  }

  replaceManifest(manifest: GriffonManifest): void {
    this.generation += 1;
    this.manifest = manifest;
    this.store = cloneStore(manifest.store ?? {});
    this.actionState = idleActionState();
    this.onStoreChange(cloneStore(this.store));
    this.onActionStateChange({ ...this.actionState });
  }

  invalidate(): void {
    this.generation += 1;
    this.actionState = idleActionState();
  }

  snapshot(): { store: GriffonStore; actionState: ActionState } {
    return {
      store: cloneStore(this.store),
      actionState: { ...this.actionState },
    };
  }

  private setActionState(state: ActionState): void {
    this.actionState = state;
    this.onActionStateChange({ ...state });
  }
}
