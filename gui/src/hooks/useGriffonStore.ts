import { useEffect, useMemo, useState } from "react";
import type { PluginManifest, InteractionStep } from "@/bindings/PluginContext";
import { usePlugins } from "@/bindings/PluginContext";
import { resolveFromPath, resolveTemplate } from "@/lib/utils";
import { errorMessage, pluginFailureMessage, removeMatching, toggleInArray } from "@/lib/griffonSteps";

export type GriffonStore = Record<string, any>;

function setByPath(
    obj: Record<string, any>,
    path: string | null | undefined,
    value: any,
    allowNewKey = false
) {
    if (typeof path !== "string") return false;

    let trimmed = path.trim();
    if (!trimmed) return false;

    if (trimmed.startsWith("event.")) {
        console.warn(`setByPath: cannot write to event ("${path}")`);
        return false;
    }

    if (trimmed.startsWith("store.")) {
        trimmed = trimmed.slice("store.".length);
    }

    const parts = trimmed.split(".").filter(Boolean);
    if (!parts.length) return false;

    let current: any = obj;

    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];

        if (
            current[part] === undefined ||
            typeof current[part] !== "object" ||
            current[part] === null
        ) {
            console.warn(`setByPath: path does not exist ("${path}")`);
            return false;
        }

        current = current[part];
    }

    const lastKey = parts[parts.length - 1];

    if (!allowNewKey && !(lastKey in current)) {
        console.warn(`setByPath: key does not exist ("${path}")`);
        return false;
    }

    console.debug(`setByPath: setting "${path}" to`, value);

    current[lastKey] = value;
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
    next: GriffonStore,
    callPluginFunction: (fnName: string, args: string[]) => Promise<any>,
    event?: any
): Promise<GriffonStore> {
    if (step.fn === undefined) {
        console.warn("fn param is required for execute_function step");
        return next;
    }

    if (typeof step.fn !== "string") {
        console.warn("fn param must be a string");
        return next;
    }

    if (step.from && typeof step.from !== "string") {
        console.warn("from param must be a string for execute_function step");
        return next;
    }

    if (step.args && !Array.isArray(step.args)) {
        console.warn("args param must be an array for execute_function step");
        return next;
    }

    const errorKey = typeof step.errorKey === "string" ? step.errorKey : undefined;

    let returnValue: any;
    try {
        const resolvedValue = step.from
            ? resolveFromPath(step.from, { store: next, event })
            : step.args;

        const args = buildPluginArgs(resolvedValue);

        returnValue = await callPluginFunction(step.fn, args);
    } catch (err) {
        console.error(`Error executing plugin function "${step.fn}":`, err);
        if (errorKey) {
            setByPath(next, errorKey, errorMessage(err), true);
        }
        return next;
    }

    let result: any = returnValue;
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
        // With an errorKey the manifest has a dedicated place for the error,
        // so the error envelope must not replace the previous result shape.
        if (errorKey) {
            setByPath(next, errorKey, failure, true);
            return next;
        }
    }

    if (step.key) {
        setByPath(next, step.key, result);
    }

    return next;
}

async function executeStep(
    draft: GriffonStore,
    step: InteractionStep,
    callPluginFunction: (fnName: string, args: string[]) => Promise<any>,
    event?: any
): Promise<GriffonStore> {
    const next = { ...draft };

    switch (step.type) {
        case "set": {
            if (!step.key) return next;

            const hasFrom = typeof step.from === "string" && step.from.trim().length > 0;

            // Literal objects/arrays are cloned: later steps mutate store
            // values in place and must not alter the manifest's literal.
            const value = hasFrom
                ? resolveFromPath(step.from, { store: next, event })
                : step.value !== null && typeof step.value === "object"
                    ? structuredClone(step.value)
                    : step.value;

            setByPath(next, step.key, value);
            return next;
        }

        case "append_remove": {
            if (!step.key) return next;

            const current = resolveFromPath(step.key, { store: next }) ?? [];
            const value = resolveTemplate(step.value ?? "", { store: next, event });

            if (!Array.isArray(current)) {
                console.warn(`Current value at "${step.key}" is not an array. Cannot append or remove.`);
                return next;
            }

            const hasFrom = typeof step.from === "string" && step.from.trim().length > 0;
            if (!hasFrom && value === undefined) {
                console.warn(`No value provided for append_remove step at "${step.key}".`);
                return next;
            }

            const toggleValue = resolveFromPath(step.from, { store: next, event });
            if (toggleValue === undefined) {
                console.warn(`No value resolved from "${step.from}" for append_remove step at "${step.key}".`);
                return next;
            }

            // Idempotent: selecting an item twice must not send it twice.
            setByPath(next, step.key, toggleInArray(current, value, toggleValue === true));
            return next;
        }

        case "remove_matching": {
            // Removes the items of the array at `key` whose `field` value is
            // listed in the array at `from` (e.g. rows handled by an action).
            if (!step.key || typeof step.from !== "string") return next;

            const current = resolveFromPath(step.key, { store: next });
            const values = resolveFromPath(step.from, { store: next, event });
            if (!Array.isArray(current) || !Array.isArray(values) || values.length === 0) {
                return next;
            }

            const field = typeof step.field === "string" ? step.field : undefined;
            setByPath(next, step.key, removeMatching(current, values, field));
            return next;
        }

        case "increment": {
            if (!step.key) return next;

            const current = Number(resolveFromPath(step.key, { store: next }) ?? 0);
            const amount = Number(step.amount ?? 1);

            setByPath(next, step.key, current + amount);
            return next;
        }

        case "decrement": {
            if (!step.key) return next;

            const current = Number(resolveFromPath(step.key, { store: next }) ?? 0);
            const amount = Number(step.amount ?? 1);

            setByPath(next, step.key, current - amount);
            return next;
        }

        case "toggle": {
            if (!step.key) return next;

            const current = !!resolveFromPath(step.key, { store: next });
            setByPath(next, step.key, !current);
            return next;
        }

        case "execute_function": {
            return await CallPlgFnStep(step, next, callPluginFunction, event);
        }

        case "log": {
            if (!step.key) return next;

            const value = resolveFromPath(step.key, { store: next, event });
            console.log(`Log step for key "${step.key}":`, value);
            return next;
        }

        default: {
            console.warn(`Unknown step type: ${(step as any).type}`);
            return next;
        }
    }
}

export function useGriffonStore(manifest: PluginManifest | null) {
    const initialStore = useMemo(() => manifest?.store ?? {}, [manifest]);
    const [store, setStore] = useState<GriffonStore>(initialStore);
    const { callPluginFunction } = usePlugins();

    useEffect(() => {
        setStore(manifest?.store ?? {});
    }, [manifest]);

    async function handleAction(action: string, event?: any) {
        if (!manifest?.interactions?.length) return;

        const matching = manifest.interactions.filter(
            (interaction) => interaction.on === action
        );

        if (!matching.length) return;

        const prev = store;
        let next = { ...prev };

        for (const interaction of matching) {
            for (const step of interaction.steps ?? []) {
                next = await executeStep(next, step, callPluginFunction, event);
            }
        }

        setStore(next);
    }

    function setValue(key: string, value: any) {
        setStore((prev) => ({
            ...prev,
            [key]: value,
        }));
    }

    return {
        store,
        handleAction,
        setValue,
    };
}