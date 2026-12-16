import { useCallback, useEffect, useRef, useState } from "react";

import type { PluginManifest } from "@/bindings/PluginContext";
import { usePlugins } from "@/bindings/PluginContext";
import type { GriffonStore } from "@/components/types";
import {
  deferCoordinatorInvalidation,
  ManifestActionCoordinator,
  type ActionOutcome,
  type ActionState,
} from "@/lib/griffonStore";

const emptyActionState = (): ActionState => ({
  isBusy: false,
  pendingAction: null,
  pendingTarget: null,
  error: null,
});

function targetFromEvent(action: string, event: unknown): string {
  if (typeof event !== "object" || event === null) return action;

  const record = event as Record<string, unknown>;
  for (const key of ["id", "bind", "source"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
  }

  return action;
}

export function useGriffonStore(manifest: PluginManifest | null) {
  const { callPluginFunction } = usePlugins();
  const callPluginFunctionRef = useRef(callPluginFunction);
  callPluginFunctionRef.current = callPluginFunction;

  const coordinatorRef = useRef<ManifestActionCoordinator | null>(null);
  const [store, setStore] = useState<GriffonStore>(manifest?.store ?? {});
  const [actionState, setActionState] = useState<ActionState>(emptyActionState);

  useEffect(() => {
    coordinatorRef.current?.invalidate();

    if (!manifest) {
      coordinatorRef.current = null;
      setStore({});
      setActionState(emptyActionState());
      return;
    }

    const coordinator = new ManifestActionCoordinator(
      manifest,
      (name, args) => callPluginFunctionRef.current(name, args),
      setStore,
      setActionState
    );
    coordinatorRef.current = coordinator;

    const snapshot = coordinator.snapshot();
    setStore(snapshot.store);
    setActionState(snapshot.actionState);

    return () => {
      // Other passive cleanups may still dispatch this manifest's unmount
      // action; retire it one microtask later, before any result can publish.
      deferCoordinatorInvalidation(coordinator, () => {
        if (coordinatorRef.current === coordinator) {
          coordinatorRef.current = null;
        }
      });
    };
  }, [manifest]);

  const handleAction = useCallback(
    async (action: string, event?: unknown): Promise<ActionOutcome> => {
      const coordinator = coordinatorRef.current;
      if (!coordinator) {
        return { status: "ignored", store: {} };
      }

      return coordinator.run(action, event, targetFromEvent(action, event));
    },
    []
  );

  const clearActionError = useCallback(() => {
    setActionState((current) => ({ ...current, error: null }));
  }, []);

  return {
    store,
    handleAction,
    actionState,
    clearActionError,
  };
}
