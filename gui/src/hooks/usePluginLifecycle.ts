import { useCallback, useEffect, useRef, useState } from "react";

import type { PluginLifecycle } from "@/components/types";
import type { ActionOutcome } from "@/lib/griffonStore";
import {
  PluginLifecycleController,
  type LifecycleState,
} from "@/lib/pluginLifecycle";

const idleLifecycleState = (): LifecycleState => ({
  phase: "idle",
  error: null,
  lastSuccessAt: null,
});

export function usePluginLifecycle(
  lifecycle: PluginLifecycle | undefined,
  runAction: (action: string, event?: unknown) => Promise<ActionOutcome>,
  invalidatePendingAction: () => void,
) {
  const runActionRef = useRef(runAction);
  runActionRef.current = runAction;

  const controllerRef = useRef<PluginLifecycleController | null>(null);
  const [state, setState] = useState<LifecycleState>(idleLifecycleState);

  useEffect(() => {
    if (!lifecycle) {
      controllerRef.current = null;
      setState(idleLifecycleState());
      return;
    }

    const controller = new PluginLifecycleController(
      lifecycle,
      (action) => runAction(action),
      setState,
      undefined,
      invalidatePendingAction,
    );
    controllerRef.current = controller;
    setState(controller.snapshot());

    const updateVisibility = () => {
      void controller.setVisible(document.visibilityState === "visible");
    };

    if (document.visibilityState === "visible" || !lifecycle.pause_when_hidden) {
      void controller.activate();
    } else {
      void controller.setVisible(false);
    }

    document.addEventListener("visibilitychange", updateVisibility);

    return () => {
      document.removeEventListener("visibilitychange", updateVisibility);
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [invalidatePendingAction, lifecycle, runAction]);

  const refresh = useCallback(async (): Promise<ActionOutcome> => {
    const controller = controllerRef.current;
    if (!controller) {
      return { status: "ignored", store: {} };
    }
    return controller.refresh();
  }, []);

  const runPageAction = useCallback(
    async (action: string, event?: unknown): Promise<ActionOutcome> => {
      const controller = controllerRef.current;
      if (controller && action === lifecycle?.mount_action) {
        return controller.refresh();
      }

      const outcome = await runActionRef.current(action, event);
      if (
        controller &&
        outcome.status === "success" &&
        outcome.didCallPlugin
      ) {
        controller.reconcileAfterWrite();
      }
      return outcome;
    },
    [lifecycle?.mount_action],
  );

  return {
    state,
    refresh,
    runPageAction,
  };
}
