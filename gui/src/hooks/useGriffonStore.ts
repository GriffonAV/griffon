import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { PluginManifest } from "@/bindings/PluginContext";
import { usePlugins } from "@/bindings/PluginContext";
import type { GriffonStore } from "@/components/types";
import {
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

export function useGriffonStore(manifest: PluginManifest | null, pluginUuid?: string) {
  const { callPluginFunctionFor } = usePlugins();
  const callPluginFunctionForRef = useRef(callPluginFunctionFor);
  callPluginFunctionForRef.current = callPluginFunctionFor;
  const slot = useMemo<{
    coordinator: ManifestActionCoordinator | null;
    active: boolean;
    identity: readonly [PluginManifest | null, string | undefined];
  }>(
    () => ({ coordinator: null, active: true, identity: [manifest, pluginUuid] }),
    [manifest, pluginUuid],
  );
  const [store, setStore] = useState<GriffonStore>(manifest?.store ?? {});
  const [actionState, setActionState] = useState<ActionState>(emptyActionState);

  useEffect(() => {
    slot.active = true;
    if (!manifest || !pluginUuid) {
      setStore({});
      setActionState(emptyActionState());
      return;
    }

    const coordinator = new ManifestActionCoordinator(
      manifest,
      (name, args) => callPluginFunctionForRef.current(pluginUuid, name, args),
      (next) => { if (slot.active) setStore(next); },
      (next) => { if (slot.active) setActionState(next); },
    );
    slot.coordinator = coordinator;

    const snapshot = coordinator.snapshot();
    setStore(snapshot.store);
    setActionState(snapshot.actionState);

    return () => {
      slot.active = false;
    };
  }, [manifest, pluginUuid, slot]);

  const handleAction = useCallback(
    async (action: string, event?: unknown): Promise<ActionOutcome> => {
      const coordinator = slot.coordinator;
      if (!coordinator) {
        return { status: "ignored", store: {} };
      }

      return coordinator.run(action, event, targetFromEvent(action, event));
    },
    [slot]
  );

  const invalidatePendingAction = useCallback(() => {
    slot.coordinator?.invalidate();
  }, [slot]);

  const clearActionError = useCallback(() => {
    setActionState((current) => ({ ...current, error: null }));
  }, []);

  return {
    store,
    handleAction,
    actionState,
    clearActionError,
    invalidatePendingAction,
  };
}
