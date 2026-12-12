import { useEffect, useMemo, useRef, useState } from "react";
import type { PluginManifest, InteractionStep } from "@/bindings/PluginContext";
import { usePlugins } from "@/bindings/PluginContext";
import { resolveFromPath, resolveTemplate } from "@/lib/utils";
import {
    buildCallObject,
    callOutcomeWrites,
    errorMessage,
    hasCallObject,
    pluginFailureMessage,
    removeMatching,
    replayWrites,
    setIn,
    storePathKeys,
    toggleInArray,
    type StoreWrite,
} from "@/manifest/engine/griffonSteps";
import { OPEN_ACTION } from "@/manifest/engine/griffonManifest";

export type GriffonStore = Record<string, unknown>;

/**
 * Working state of one action: reads see the action's own writes, and the
 * writes are recorded so they can be replayed onto the latest store.
 */
type ActionContext = {
    state: GriffonStore;
    writes: StoreWrite[];
};

function setByPath(
    ctx: ActionContext,
    path: string | null | undefined,
    value: unknown,
    allowNewKey = false
) {
    const keys = storePathKeys(path);
    if (!keys) {
        console.warn(`setByPath: invalid store path ("${path}")`);
        return false;
    }

    const updated = setIn(ctx.state, keys, value, allowNewKey);
    if (updated === null) {
        console.warn(`setByPath: path does not exist ("${path}")`);
        return false;
    }

    console.debug(`setByPath: setting "${path}" to`, value);
    ctx.state = updated;
    ctx.writes.push({ keys, value, allowNewKey });
    return true;
}

function buildPluginArgs(value: unknown): string[] {
    if (value === undefined || value === null) {
        return [];
    }

    if (Array.isArray(value)) {
        return value.map((item) =>
            typeof item === "string" ? item : JSON.stringify(item)
        );
    }

    if (typeof value === "object") {
        return [JSON.stringify(value)];
    }

    return [String(value)];
}

async function CallPlgFnStep(
    step: InteractionStep,
    ctx: ActionContext,
    callPluginFunction: (fnName: string, args: string[]) => Promise<string>,
    event?: unknown
): Promise<void> {
    if (step.fn === undefined) {
        console.warn("fn param is required for execute_function step");
        return;
    }

    if (typeof step.fn !== "string") {
        console.warn("fn param must be a string");
        return;
    }

    if (step.from && typeof step.from !== "string") {
        console.warn("from param must be a string for execute_function step");
        return;
    }

    if (step.args && !Array.isArray(step.args)) {
        console.warn("args param must be an array for execute_function step");
        return;
    }

    const errorKey = typeof step.errorKey === "string" ? step.errorKey : undefined;

    let returnValue: string;
    try {
        const resolvedValue = hasCallObject(step)
            ? buildCallObject(step, (path) => resolveFromPath(path, { store: ctx.state, event }))
            : step.from
                ? resolveFromPath(step.from, { store: ctx.state, event })
                : step.args;

        const args = buildPluginArgs(resolvedValue);

        returnValue = await callPluginFunction(step.fn, args);
    } catch (err) {
        console.error(`Error executing plugin function "${step.fn}":`, err);
        if (errorKey) {
            setByPath(ctx, errorKey, errorMessage(err), true);
        }
        return;
    }

    let result: unknown = returnValue;
    if (step.returnType === "json") {
        try {
            result = JSON.parse(returnValue);
        } catch {
            result = returnValue;
        }
    }

    const failure = pluginFailureMessage(returnValue);
    if (failure !== null) {
        console.error(`Plugin function "${step.fn}" failed:`, failure);
    }

    for (const write of callOutcomeWrites(result, failure, step.key, errorKey)) {
        setByPath(ctx, write.path, write.value, write.allowNewKey);
    }
}

async function executeStep(
    ctx: ActionContext,
    step: InteractionStep,
    callPluginFunction: (fnName: string, args: string[]) => Promise<string>,
    event?: unknown
): Promise<void> {

    switch (step.type) {
        case "set": {
            if (!step.key) return;

            const hasFrom = typeof step.from === "string" && step.from.trim().length > 0;

            // Literal objects/arrays are cloned so the store never shares
            // them with the manifest.
            const value = hasFrom
                ? resolveFromPath(step.from, { store: ctx.state, event })
                : step.value !== null && typeof step.value === "object"
                    ? structuredClone(step.value)
                    : step.value;

            setByPath(ctx, step.key, value);
            return;
        }

        case "append_remove": {
            if (!step.key) return;

            const current = resolveFromPath(step.key, { store: ctx.state }) ?? [];
            const value = resolveTemplate(String(step.value ?? ""), { store: ctx.state, event });

            if (!Array.isArray(current)) {
                console.warn(`Current value at "${step.key}" is not an array. Cannot append or remove.`);
                return;
            }

            const hasFrom = typeof step.from === "string" && step.from.trim().length > 0;
            if (!hasFrom && value === undefined) {
                console.warn(`No value provided for append_remove step at "${step.key}".`);
                return;
            }

            const toggleValue = resolveFromPath(step.from, { store: ctx.state, event });
            if (toggleValue === undefined) {
                console.warn(`No value resolved from "${step.from}" for append_remove step at "${step.key}".`);
                return;
            }

            // Idempotent: selecting an item twice must not send it twice.
            setByPath(ctx, step.key, toggleInArray(current, value, toggleValue === true));
            return;
        }

        case "remove_matching": {
            // Removes the items of the array at `key` whose `field` value is
            // listed in the array at `from` (e.g. rows handled by an action).
            if (!step.key || typeof step.from !== "string") return;

            const current = resolveFromPath(step.key, { store: ctx.state });
            const values = resolveFromPath(step.from, { store: ctx.state, event });
            if (!Array.isArray(current) || !Array.isArray(values) || values.length === 0) {
                return;
            }

            const field = typeof step.field === "string" ? step.field : undefined;
            setByPath(ctx, step.key, removeMatching(current, values, field));
            return;
        }

        case "increment": {
            if (!step.key) return;

            const current = Number(resolveFromPath(step.key, { store: ctx.state }) ?? 0);
            const amount = Number(step.amount ?? 1);

            setByPath(ctx, step.key, current + amount);
            return;
        }

        case "decrement": {
            if (!step.key) return;

            const current = Number(resolveFromPath(step.key, { store: ctx.state }) ?? 0);
            const amount = Number(step.amount ?? 1);

            setByPath(ctx, step.key, current - amount);
            return;
        }

        case "toggle": {
            if (!step.key) return;

            const current = !!resolveFromPath(step.key, { store: ctx.state });
            setByPath(ctx, step.key, !current);
            return;
        }

        case "execute_function": {
            return CallPlgFnStep(step, ctx, callPluginFunction, event);
        }

        case "log": {
            if (!step.key) return;

            const value = resolveFromPath(step.key, { store: ctx.state, event });
            console.log(`Log step for key "${step.key}":`, value);
            return;
        }

        default: {
            console.warn(`Unknown step type: ${step.type}`);
            return;
        }
    }
}

export function useGriffonStore(manifest: PluginManifest | null) {
    const initialStore = useMemo(() => manifest?.store ?? {}, [manifest]);
    const [store, setStore] = useState<GriffonStore>(initialStore);
    const { callPluginFunction } = usePlugins();
    // Latest committed store, so an action starts from current data even when
    // it was triggered from a stale render (timers, slow handlers).
    const storeRef = useRef<GriffonStore>(initialStore);

    useEffect(() => {
        storeRef.current = store;
    }, [store]);

    useEffect(() => {
        const fresh = manifest?.store ?? {};
        storeRef.current = fresh;
        setStore(fresh);
    }, [manifest]);

    const openedManifest = useRef<PluginManifest | null>(null);

    async function handleAction(action: string, event?: unknown) {
        if (!manifest?.interactions?.length) return;

        const matching = manifest.interactions.filter(
            (interaction) => interaction.on === action
        );

        if (!matching.length) return;

        const ctx: ActionContext = { state: storeRef.current, writes: [] };

        for (const interaction of matching) {
            for (const step of interaction.steps ?? []) {
                await executeStep(ctx, step, callPluginFunction, event);
            }
        }

        if (!ctx.writes.length) return;

        // Only this action's writes are applied on top of the latest store:
        // actions running concurrently (a scan and a status poll, say) no
        // longer overwrite each other's results with a stale snapshot.
        setStore((prev) => {
            const next = replayWrites(prev, ctx.writes);
            storeRef.current = next;
            return next;
        });
    }

    useEffect(() => {
        if (!manifest || openedManifest.current === manifest) return;
        openedManifest.current = manifest;
        if (manifest.interactions?.some((interaction) => interaction.on === OPEN_ACTION)) {
            void handleAction(OPEN_ACTION);
        }
    });

    function setBoundValue(path: string, value: unknown) {
        const keys = storePathKeys(path);
        if (!keys || setIn(storeRef.current, keys, value) === null) {
            console.warn(`bind: path is not declared in [store] ("${path}")`);
            return;
        }

        const write: StoreWrite = { keys, value, allowNewKey: false };
        storeRef.current = replayWrites(storeRef.current, [write]);
        setStore((prev) => {
            const next = replayWrites(prev, [write]);
            storeRef.current = next;
            return next;
        });
    }

    function setValue(key: string, value: unknown) {
        setStore((prev) => {
            const next = { ...prev, [key]: value };
            storeRef.current = next;
            return next;
        });
    }

    return {
        store,
        handleAction,
        setBoundValue,
        setValue,
    };
}
