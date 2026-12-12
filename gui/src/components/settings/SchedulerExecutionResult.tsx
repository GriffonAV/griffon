import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronRight } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { PluginManifest } from "@/bindings/PluginContext";
import GriffonElementRenderer from "@/manifest/renderer/GriffonElementRenderer";
import type { GriffonElement } from "@/manifest/types";
import type { ScheduleDto } from "@/services/schedulerService";
import {
  SCHEDULED_MESSAGE_LIMIT_BYTES,
  scheduledResultStatus,
} from "@/components/settings/scheduledResult";

type ManifestElement = PluginManifest["ui"]["sections"][number]["contents"][number];

const manifestRequests = new Map<string, Promise<PluginManifest>>();

function loadManifest(pluginName: string): Promise<PluginManifest> {
  const cached = manifestRequests.get(pluginName);
  if (cached) return cached;

  const request = invoke<PluginManifest>("get_plugin_manifest", { name: pluginName })
    .then((manifest) => ({
      ...manifest,
      store: manifest.store ?? {},
      interactions: manifest.interactions ?? [],
    }))
    .catch((error) => {
      manifestRequests.delete(pluginName);
      throw error;
    });
  manifestRequests.set(pluginName, request);
  return request;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.replace(/^store\./, "").split(".").filter(Boolean);
  if (parts.length === 0) return;

  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (!next || typeof next !== "object" || Array.isArray(next)) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
}

function parseScheduledPayload(args: string[]): unknown {
  if (args.length !== 1) return undefined;
  try {
    return JSON.parse(args[0]);
  } catch {
    return undefined;
  }
}

function parseExecutionMessage(message: string, returnType?: string): unknown {
  if (returnType !== "json") return message;
  try {
    return JSON.parse(message);
  } catch {
    return message;
  }
}

function isResultElement(element: ManifestElement, outputKey: string): boolean {
  if (element.from === outputKey) return true;
  return Object.entries(element).some(
    ([key, value]) => key !== "id" && key !== "type" && value === outputKey,
  );
}

function findResultElement(
  manifest: PluginManifest,
  functionName: string,
): { element: ManifestElement; outputKey: string; inputPath?: string; returnType?: string } | null {
  const step = manifest.interactions
    .flatMap((interaction) => interaction.steps ?? [])
    .find((candidate) => candidate.type === "execute_function" && candidate.fn === functionName && candidate.key);
  if (!step?.key) return null;

  const element = manifest.ui.sections
    .flatMap((section) => section.contents ?? [])
    .find((content) => isResultElement(content, step.key!));
  if (!element) return null;

  return {
    element,
    outputKey: step.key,
    inputPath: step.from,
    returnType: step.returnType,
  };
}

function prettyMessage(message: string): string {
  try {
    return JSON.stringify(JSON.parse(message), null, 2);
  } catch {
    return message;
  }
}

function SchedulerResultBody({
  schedule,
  pluginName,
}: {
  schedule: ScheduleDto;
  pluginName?: string;
}) {
  const message = schedule.last_execution?.message ?? "";
  const resultStatus = scheduledResultStatus(message);
  // Only a complete result may be shown in the plugin's own result view;
  // anything else is displayed as plain text with an explanation.
  const canUseResultView =
    schedule.last_execution?.outcome === "Succeeded" && resultStatus === "complete";
  const [manifest, setManifest] = useState<PluginManifest | null>(null);
  const [manifestError, setManifestError] = useState(false);

  useEffect(() => {
    let active = true;
    setManifest(null);
    setManifestError(false);

    if (!canUseResultView || !pluginName) {
      return () => {
        active = false;
      };
    }

    void loadManifest(pluginName)
      .then((loaded) => {
        if (active) setManifest(loaded);
      })
      .catch(() => {
        if (active) setManifestError(true);
      });

    return () => {
      active = false;
    };
  }, [pluginName, canUseResultView]);

  if (!message) {
    return <p className="text-sm text-muted-foreground">No result message was returned.</p>;
  }

  if (resultStatus !== "complete") {
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">
          {resultStatus === "truncated"
            ? `This result exceeded the ${SCHEDULED_MESSAGE_LIMIT_BYTES / 1024} KiB stored for scheduled runs and is incomplete. Run the function from the plugin page to see the full result.`
            : "This result is not valid JSON and cannot be shown in the plugin's result view."}
        </p>
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 font-mono text-xs [overflow-wrap:anywhere]">
          {message}
        </pre>
      </div>
    );
  }

  if (canUseResultView && manifest) {
    const result = findResultElement(manifest, schedule.definition.function_name);
    if (result) {
      const store = JSON.parse(JSON.stringify(manifest.store ?? {})) as Record<string, unknown>;
      if (result.inputPath?.startsWith("store.")) {
        setPath(store, result.inputPath, parseScheduledPayload(schedule.definition.args));
      }
      setPath(store, result.outputKey, parseExecutionMessage(message, result.returnType));
      return <GriffonElementRenderer element={result.element as GriffonElement} store={store} />;
    }
  }

  if (canUseResultView && pluginName && !manifest && !manifestError) {
    return <p role="status" className="text-sm text-muted-foreground">Loading the plugin result view…</p>;
  }

  return (
    <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 font-mono text-xs [overflow-wrap:anywhere]">
      {prettyMessage(message)}
    </pre>
  );
}

export default function SchedulerExecutionResult({
  schedule,
  pluginName,
}: {
  schedule: ScheduleDto;
  pluginName?: string;
}) {
  if (!schedule.last_execution) return null;

  return (
    <Collapsible className="group/result basis-full min-w-0 rounded-md border border-border">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium transition-colors hover:bg-muted/50">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/result:rotate-90" />
        View execution result
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 border-t border-border p-3">
        <SchedulerResultBody schedule={schedule} pluginName={pluginName} />
      </CollapsibleContent>
    </Collapsible>
  );
}
