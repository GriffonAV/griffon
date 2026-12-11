import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { usePlugins } from "@/bindings/PluginContext";
import type { PluginManifest } from "@/bindings/PluginContext";
import { createPendingRequest, initializeRequestManager } from "@/services/requestManager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import SchedulerExecutionResult from "@/components/settings/SchedulerExecutionResult";
import {
  deleteSchedule,
  listSchedules,
  saveSchedule,
  setScheduleEnabled,
} from "@/services/schedulerService";
import type {
  ScheduleDto,
  ScheduleExecutionOutcome,
  ScheduleRecurrence,
} from "@/services/schedulerService";

const WEEKDAYS = [
  { value: 1, label: "Monday", short: "Mon" },
  { value: 2, label: "Tuesday", short: "Tue" },
  { value: 3, label: "Wednesday", short: "Wed" },
  { value: 4, label: "Thursday", short: "Thu" },
  { value: 5, label: "Friday", short: "Fri" },
  { value: 6, label: "Saturday", short: "Sat" },
  { value: 7, label: "Sunday", short: "Sun" },
];

const fieldClassName = "flex flex-col gap-2";
const labelClassName = "text-sm font-medium";
const helperClassName = "text-xs leading-5 text-muted-foreground";

interface DaemonPluginInfo {
  plugin_uuid: number[];
  status: boolean;
  functions: string[];
}

interface PluginCatalogEvent {
  request_id: number;
  plugins: DaemonPluginInfo[];
}

interface PluginFunctionCatalogEntry {
  enabled: boolean;
  functions: string[];
}

interface EditorState {
  id: string | null;
  pluginUuid: string;
  functionName: string;
  argsText: string;
  recurrenceKind: "Weekly" | "Interval";
  weekdays: number[];
  time: string;
  every: string;
  intervalUnit: "Minutes" | "Hours";
}

const emptyEditor: EditorState = {
  id: null,
  pluginUuid: "",
  functionName: "",
  argsText: "[]",
  recurrenceKind: "Weekly",
  weekdays: [1],
  time: "09:00",
  every: "1",
  intervalUnit: "Hours",
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeUuid(uuid: string): string {
  return uuid.replaceAll("-", "").toLowerCase();
}

function uuidBytesToHex(uuid: number[]): string {
  return uuid.map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function payloadTemplateFromManifest(
  manifest: PluginManifest,
  functionName: string,
): Record<string, unknown> | null {
  const matchingSteps = (manifest.interactions ?? [])
    .flatMap((interaction) => interaction.steps ?? [])
    .filter((step) => step.type === "execute_function" && step.fn === functionName);

  for (const step of matchingSteps) {
    if (typeof step.from !== "string" || !step.from.startsWith("store.")) continue;

    const value = step.from
      .split(".")
      .slice(1)
      .reduce<unknown>((current, key) =>
        isRecord(current) ? current[key] : undefined,
      manifest.store ?? {});

    if (isRecord(value)) return value;
  }

  if (matchingSteps.some((step) => !step.from)) return {};
  return null;
}

function payloadFromArgsText(argsText: string): Record<string, unknown> | null {
  try {
    const args: unknown = JSON.parse(argsText);
    if (!Array.isArray(args) || !args.every((item) => typeof item === "string") || args.length !== 1) {
      return null;
    }
    const payload: unknown = JSON.parse(args[0]);
    return isRecord(payload) ? payload : null;
  } catch {
    return null;
  }
}

function displayFieldName(key: string): string {
  return key
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDate(timestamp: number | null): string {
  if (timestamp === null) return "Not scheduled";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function recurrenceLabel(recurrence: ScheduleRecurrence): string {
  if (recurrence.kind === "Interval") {
    const unit = recurrence.unit === "Hours" ? "hour" : "minute";
    return `Every ${recurrence.every} ${unit}${recurrence.every === 1 ? "" : "s"}`;
  }

  const days = recurrence.weekdays
    .map((day) => WEEKDAYS.find((item) => item.value === day)?.label)
    .filter(Boolean)
    .join(", ");
  return `Weekly on ${days} at ${String(recurrence.hour).padStart(2, "0")}:${String(recurrence.minute).padStart(2, "0")}`;
}

function outcomeVariant(
  outcome: ScheduleExecutionOutcome,
): "default" | "secondary" | "destructive" | "outline" {
  if (outcome === "Succeeded") return "default";
  if (outcome === "Failed") return "destructive";
  if (outcome === "Running") return "secondary";
  return "outline";
}

export function SchedulerSettings() {
  const { plugins } = usePlugins();
  const [schedules, setSchedules] = useState<ScheduleDto[]>([]);
  const [editor, setEditor] = useState<EditorState>(emptyEditor);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pageError, setPageError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isFunctionCatalogLoading, setIsFunctionCatalogLoading] = useState(true);
  const [functionCatalog, setFunctionCatalog] = useState<Record<string, PluginFunctionCatalogEntry>>({});
  const [busyScheduleId, setBusyScheduleId] = useState<string | null>(null);
  const [payloadTemplate, setPayloadTemplate] = useState<Record<string, unknown> | null>(null);
  const [isPayloadTemplateLoading, setIsPayloadTemplateLoading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ScheduleDto | null>(null);

  const selectedPlugin = plugins.find(
    (plugin) => normalizeUuid(plugin.uuid) === normalizeUuid(editor.pluginUuid),
  );
  const savedPayload = payloadFromArgsText(editor.argsText);
  const selectedPayload = savedPayload && payloadTemplate
    ? { ...payloadTemplate, ...savedPayload }
    : savedPayload ?? payloadTemplate;
  const canRenderPayloadFields = selectedPayload !== null &&
    Object.values(selectedPayload).every((value) =>
      value === null || ["string", "number", "boolean"].includes(typeof value),
    );

  const pluginNames = useMemo(
    () => new Map(plugins.map((plugin) => [normalizeUuid(plugin.uuid), plugin.display_name])),
    [plugins],
  );

  const refreshSchedules = useCallback(async () => {
    setIsLoading(true);
    setPageError("");
    try {
      setSchedules(await listSchedules());
    } catch (error) {
      setPageError(errorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }, []);

  const refreshFunctionCatalog = useCallback(async () => {
    setIsFunctionCatalogLoading(true);
    try {
      await initializeRequestManager();
      const { requestId, promise } = createPendingRequest<DaemonPluginInfo[]>();
      await invoke("refresh_plugin", { requestId });
      await promise;
    } catch (error) {
      setPageError(errorMessage(error));
      setIsFunctionCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSchedules();
  }, [refreshSchedules]);

  useEffect(() => {
    let active = true;
    const functionName = editor.functionName;
    const pluginUuid = editor.pluginUuid;

    if (!functionName || !selectedPlugin) {
      setPayloadTemplate(null);
      setIsPayloadTemplateLoading(false);
      return () => {
        active = false;
      };
    }

    setPayloadTemplate(null);
    setIsPayloadTemplateLoading(true);
    void invoke<PluginManifest>("get_plugin_manifest", { name: selectedPlugin.file_name })
      .then((manifest) => {
        if (!active) return;
        const template = payloadTemplateFromManifest(
          {
            ...manifest,
            store: manifest.store ?? {},
            interactions: manifest.interactions ?? [],
          },
          functionName,
        );
        setPayloadTemplate(template);

        if (template && Object.keys(template).length > 0) {
          setEditor((current) => {
            if (
              current.pluginUuid !== pluginUuid ||
              current.functionName !== functionName ||
              current.argsText.trim() !== "[]"
            ) {
              return current;
            }
            return {
              ...current,
              argsText: JSON.stringify([JSON.stringify(template)], null, 2),
            };
          });
        }
      })
      .catch((error) => {
        if (active) setPageError(errorMessage(error));
      })
      .finally(() => {
        if (active) setIsPayloadTemplateLoading(false);
      });

    return () => {
      active = false;
    };
  }, [editor.functionName, editor.pluginUuid, plugins, selectedPlugin]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    const listenForCatalog = async () => {
      try {
        unlisten = await listen<PluginCatalogEvent>("plugins-updated", (event) => {
          const catalog = Object.fromEntries(
            event.payload.plugins.map((plugin) => [
              uuidBytesToHex(plugin.plugin_uuid),
              { enabled: plugin.status, functions: plugin.functions },
            ]),
          );
          if (active) {
            setFunctionCatalog(catalog);
            setIsFunctionCatalogLoading(false);
          }
        });
        if (!active) {
          unlisten();
          return;
        }
        await refreshFunctionCatalog();
      } catch (error) {
        if (active) {
          setPageError(errorMessage(error));
          setIsFunctionCatalogLoading(false);
        }
      }
    };

    void listenForCatalog();
    return () => {
      active = false;
      unlisten?.();
    };
  }, [refreshFunctionCatalog]);

  const resetEditor = () => {
    setEditor(emptyEditor);
    setFieldErrors({});
  };

  const startEditing = (schedule: ScheduleDto) => {
    const recurrence = schedule.definition.recurrence;
    setEditor({
      id: schedule.id,
      pluginUuid: schedule.definition.plugin_uuid
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
      functionName: schedule.definition.function_name,
      argsText: JSON.stringify(schedule.definition.args, null, 2),
      recurrenceKind: recurrence.kind,
      weekdays: recurrence.kind === "Weekly" ? recurrence.weekdays : [1],
      time:
        recurrence.kind === "Weekly"
          ? `${String(recurrence.hour).padStart(2, "0")}:${String(recurrence.minute).padStart(2, "0")}`
          : "09:00",
      every: recurrence.kind === "Interval" ? String(recurrence.every) : "1",
      intervalUnit: recurrence.kind === "Interval" ? recurrence.unit : "Hours",
    });
    setFieldErrors({});
    setPageError("");
  };

  const handleWeekdaysChange = (values: string[]) => {
    setEditor((current) => ({
      ...current,
      weekdays: values.map(Number).sort((left, right) => left - right),
    }));
    setFieldErrors((current) => ({ ...current, weekdays: "" }));
  };

  const selectedPluginCatalog = functionCatalog[normalizeUuid(editor.pluginUuid)];

  const handlePayloadFieldChange = (key: string, value: unknown) => {
    const payload = { ...(selectedPayload ?? {}), [key]: value };
    setEditor((current) => ({
      ...current,
      argsText: JSON.stringify([JSON.stringify(payload)], null, 2),
    }));
    setFieldErrors((current) => ({ ...current, argsText: "" }));
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPageError("");
    const errors: Record<string, string> = {};

    if (!editor.pluginUuid || !selectedPluginCatalog?.enabled) {
      errors.pluginUuid = "Choose an enabled extension.";
    }
    if (!editor.functionName.trim()) {
      errors.functionName = "Choose an exposed function.";
    } else if (editor.functionName.trim().length > 256) {
      errors.functionName = "Function names must be 256 characters or fewer.";
    } else if (!selectedPluginCatalog?.functions.includes(editor.functionName.trim())) {
      errors.functionName = "Choose a function from the selected extension's list.";
    }

    let args: unknown;
    try {
      args = JSON.parse(editor.argsText);
      if (!Array.isArray(args) || !args.every((item) => typeof item === "string")) {
        errors.argsText = "Arguments must be a JSON array of strings, for example [\"path\"].";
      } else if (new TextEncoder().encode(JSON.stringify(args)).length > 4096) {
        errors.argsText = "Serialized arguments must be 4 KiB or smaller.";
      }
    } catch {
      errors.argsText = "Enter valid JSON containing an array of strings.";
    }

    let recurrence: ScheduleRecurrence | null = null;
    if (editor.recurrenceKind === "Weekly") {
      if (editor.weekdays.length === 0) {
        errors.weekdays = "Choose at least one weekday.";
      }
      const timeMatch = /^(\d{2}):(\d{2})$/.exec(editor.time);
      if (!timeMatch) {
        errors.time = "Choose a valid local time.";
      } else {
        const hour = Number(timeMatch[1]);
        const minute = Number(timeMatch[2]);
        if (hour > 23 || minute > 59) {
          errors.time = "Choose a valid local time.";
        } else {
          recurrence = {
            kind: "Weekly",
            weekdays: [...editor.weekdays].sort((left, right) => left - right),
            hour,
            minute,
          };
        }
      }
    } else {
      const every = Number(editor.every);
      const max = editor.intervalUnit === "Minutes" ? 10_080 : 168;
      if (!Number.isInteger(every) || every < 1 || every > max) {
        errors.every = `Enter a whole number from 1 to ${max}.`;
      } else {
        recurrence = {
          kind: "Interval",
          every,
          unit: editor.intervalUnit,
        };
      }
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || recurrence === null || !Array.isArray(args)) {
      return;
    }

    setIsSaving(true);
    try {
      await saveSchedule(editor.id, {
        plugin_uuid: editor.pluginUuid,
        function_name: editor.functionName.trim(),
        args,
        recurrence,
      });
      resetEditor();
      await refreshSchedules();
    } catch (error) {
      setPageError(errorMessage(error));
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggle = async (schedule: ScheduleDto) => {
    setBusyScheduleId(schedule.id);
    setPageError("");
    try {
      await setScheduleEnabled(schedule.id, !schedule.enabled);
      await refreshSchedules();
    } catch (error) {
      setPageError(errorMessage(error));
    } finally {
      setBusyScheduleId(null);
    }
  };

  const handleDelete = async (schedule: ScheduleDto) => {
    setPendingDelete(null);
    setBusyScheduleId(schedule.id);
    setPageError("");
    try {
      await deleteSchedule(schedule.id);
      if (editor.id === schedule.id) resetEditor();
      await refreshSchedules();
    } catch (error) {
      setPageError(errorMessage(error));
    } finally {
      setBusyScheduleId(null);
    }
  };

  return (
    <section className="flex min-h-0 w-full flex-1 flex-col rounded-md border border-border bg-card p-4 text-card-foreground shadow-sm sm:p-6">
      <div className="flex shrink-0 flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
            Run an exposed extension function on selected weekdays or at a repeating interval.
            The daemon keeps schedules active while the app is closed.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void refreshSchedules();
            void refreshFunctionCatalog();
          }}
          disabled={isLoading || isFunctionCatalogLoading || isSaving}
          className="min-h-10"
        >
          {isLoading || isFunctionCatalogLoading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {pageError && (
        <p role="alert" className="mt-4 shrink-0 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {pageError}
        </p>
      )}

      <div className="mt-6 grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-y-auto xl:grid-cols-[minmax(0,1.4fr)_minmax(18rem,0.8fr)] xl:grid-rows-[minmax(0,1fr)] xl:overflow-hidden">
        <div className="flex min-w-0 flex-col xl:min-h-0">
          <div className="flex shrink-0 items-center justify-between gap-3">
            <h3 className="text-base font-semibold">Recurring schedules</h3>
            <span className="text-sm text-muted-foreground">{schedules.length} / 100</span>
          </div>

          {isLoading ? (
            <p role="status" className="mt-4 text-sm text-muted-foreground">Loading schedules…</p>
          ) : schedules.length === 0 ? (
            <div className="mt-4 rounded-md border border-dashed border-border p-6 text-sm text-muted-foreground">
              No schedules yet. Create a recurring schedule using the form.
            </div>
          ) : (
            <ul className="mt-4 flex flex-col gap-3 xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:pr-2">
              {schedules.map((schedule) => {
                const schedulePluginUuid = schedule.definition.plugin_uuid
                  .map((byte) => byte.toString(16).padStart(2, "0"))
                  .join("")
                  .toLowerCase();
                const pluginName = pluginNames.get(schedulePluginUuid) ?? "Unknown extension";
                const pluginFileName = plugins.find(
                  (plugin) => normalizeUuid(plugin.uuid) === schedulePluginUuid,
                )?.file_name;
                const busy = busyScheduleId === schedule.id;
                return (
                  <li key={schedule.id} className="min-w-0 rounded-md border border-border p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="font-semibold">{pluginName}</h4>
                          <Badge variant={schedule.enabled ? "default" : "outline"}>
                            {schedule.enabled ? "Enabled" : "Paused"}
                          </Badge>
                        </div>
                        <p className="mt-1 break-all font-mono text-sm">{schedule.definition.function_name}</p>
                        <p className="mt-1 min-w-0 break-words text-sm text-muted-foreground">
                          {recurrenceLabel(schedule.definition.recurrence)}
                        </p>
                        <p className="mt-2 text-sm">
                          <span className="font-medium">Next run: </span>
                          <span className="min-w-0 break-words text-muted-foreground">{schedule.enabled ? formatDate(schedule.next_run_unix_ms) : "Paused"}</span>
                        </p>
                        <p className="mt-1 min-w-0 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">
                          Args: {JSON.stringify(schedule.definition.args)}
                        </p>
                        {schedule.last_execution && (
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <Badge variant={outcomeVariant(schedule.last_execution.outcome)}>
                              {schedule.last_execution.outcome}
                            </Badge>
                            <span className="max-w-full break-words text-xs text-muted-foreground">
                              {formatDate(schedule.last_execution.finished_at_unix_ms ?? schedule.last_execution.started_at_unix_ms)}
                            </span>
                            <SchedulerExecutionResult schedule={schedule} pluginName={pluginFileName} />
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <Button type="button" variant="outline" disabled={busy || isSaving} onClick={() => startEditing(schedule)}>
                          Edit
                        </Button>
                        <Button type="button" variant="outline" disabled={busy || isSaving} onClick={() => void handleToggle(schedule)}>
                          {busy ? "Saving…" : schedule.enabled ? "Pause" : "Enable"}
                        </Button>
                        <Button type="button" variant="destructive" disabled={busy || isSaving} onClick={() => setPendingDelete(schedule)}>
                          Delete
                        </Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <form onSubmit={handleSubmit} className="min-w-0 rounded-md border border-border p-4 sm:p-5 xl:min-h-0 xl:overflow-y-auto" noValidate>
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-base font-semibold">{editor.id ? "Edit schedule" : "Create schedule"}</h3>
            {editor.id && (
              <Button type="button" variant="ghost" onClick={resetEditor} disabled={isSaving}>
                Cancel
              </Button>
            )}
          </div>

          <div className="mt-4 flex flex-col gap-4">
            <div className={fieldClassName}>
              <Label htmlFor="schedule-plugin">Extension</Label>
              <Select
                value={editor.pluginUuid}
                onValueChange={(value) => {
                  setEditor((current) => ({
                    ...current,
                    pluginUuid: value,
                    functionName: "",
                    argsText: "[]",
                  }));
                  setFieldErrors((current) => ({
                    ...current,
                    pluginUuid: "",
                    functionName: "",
                  }));
                }}
                disabled={isSaving}
              >
                <SelectTrigger
                  id="schedule-plugin"
                  className="w-full"
                  aria-invalid={Boolean(fieldErrors.pluginUuid)}
                  aria-describedby={fieldErrors.pluginUuid ? "schedule-plugin-error" : undefined}
                >
                  <SelectValue placeholder="Choose an extension" />
                </SelectTrigger>
                <SelectContent>
                  {plugins.map((plugin) => (
                    <SelectItem
                      key={plugin.uuid}
                      value={normalizeUuid(plugin.uuid)}
                      disabled={!functionCatalog[normalizeUuid(plugin.uuid)]?.enabled}
                    >
                      {plugin.display_name}
                      {!functionCatalog[normalizeUuid(plugin.uuid)]?.enabled ? " (enable to schedule)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldErrors.pluginUuid && <p id="schedule-plugin-error" className="text-sm text-destructive">{fieldErrors.pluginUuid}</p>}
            </div>

            <div className={fieldClassName}>
              <Label htmlFor="schedule-function">Exposed function</Label>
              <Select
                value={editor.functionName}
                onValueChange={(value) => {
                  setEditor((current) => ({
                    ...current,
                    functionName: value,
                    argsText: "[]",
                  }));
                  setFieldErrors((current) => ({ ...current, functionName: "" }));
                }}
                disabled={isSaving || isFunctionCatalogLoading || !selectedPluginCatalog?.enabled}
              >
                <SelectTrigger
                  id="schedule-function"
                  className="w-full"
                  aria-invalid={Boolean(fieldErrors.functionName)}
                  aria-describedby="schedule-function-help schedule-function-error"
                >
                  <SelectValue
                    placeholder={
                      isFunctionCatalogLoading
                        ? "Loading exposed functions…"
                        : selectedPluginCatalog?.enabled
                          ? "Choose a function"
                          : "Choose an enabled extension first"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {editor.functionName && !selectedPluginCatalog?.functions.includes(editor.functionName) && (
                    <SelectItem value={editor.functionName} disabled>
                      {editor.functionName} (no longer exposed)
                    </SelectItem>
                  )}
                  {selectedPluginCatalog?.functions.map((functionName) => (
                    <SelectItem key={functionName} value={functionName}>{functionName}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="schedule-function-help" className={helperClassName}>
                Choose from the functions exposed by the selected enabled extension.
              </p>
              {fieldErrors.functionName && <p id="schedule-function-error" className="text-sm text-destructive">{fieldErrors.functionName}</p>}
            </div>

            <div className={fieldClassName}>
              <p className={labelClassName}>Function inputs</p>
              {!editor.functionName ? (
                <p id="schedule-args-help" className={helperClassName}>Choose a function to see its inputs.</p>
              ) : isPayloadTemplateLoading ? (
                <p role="status" className={helperClassName}>Loading default inputs…</p>
              ) : canRenderPayloadFields && selectedPayload ? (
                Object.entries(selectedPayload).length > 0 ? (
                  <div className="flex flex-col gap-3">
                    {Object.entries(selectedPayload).map(([key, value], index) => (
                      <div key={key} className={fieldClassName}>
                        <Label htmlFor={`schedule-payload-${index}`}>
                          {displayFieldName(key)}
                        </Label>
                        {typeof value === "boolean" ? (
                          <div className="flex min-h-9 items-center gap-2 text-sm">
                            <Switch
                              id={`schedule-payload-${index}`}
                              checked={value}
                              onCheckedChange={(checked) => handlePayloadFieldChange(key, checked)}
                              disabled={isSaving}
                            />
                            <span className="text-muted-foreground">{value ? "On" : "Off"}</span>
                          </div>
                        ) : (
                          <Input
                            id={`schedule-payload-${index}`}
                            type={typeof value === "number" ? "number" : "text"}
                            value={value === null ? "" : String(value)}
                            onChange={(event) => handlePayloadFieldChange(
                              key,
                              typeof value === "number" && event.target.value !== ""
                                ? Number(event.target.value)
                                : event.target.value,
                            )}
                            disabled={isSaving}
                          />
                        )}
                      </div>
                    ))}
                    <p id="schedule-args-help" className={helperClassName}>
                      These fields come from the selected function’s existing TOML interaction defaults.
                    </p>
                  </div>
                ) : (
                  <p id="schedule-args-help" className={helperClassName}>
                    This function has no configurable inputs. It will run without arguments.
                  </p>
                )
              ) : (
                <>
                  <Textarea
                    id="schedule-args"
                    value={editor.argsText}
                    onChange={(event) => {
                      setEditor((current) => ({ ...current, argsText: event.target.value }));
                      setFieldErrors((current) => ({ ...current, argsText: "" }));
                    }}
                    rows={4}
                    spellCheck={false}
                    className="resize-y font-mono"
                    aria-invalid={Boolean(fieldErrors.argsText)}
                    aria-describedby="schedule-args-help schedule-args-error"
                    disabled={isSaving}
                  />
                  <p id="schedule-args-help" className={helperClassName}>
                    This function has no simple defaults to build a form from. Enter its arguments as a JSON array of strings.
                  </p>
                </>
              )}
              {fieldErrors.argsText && <p id="schedule-args-error" className="text-sm text-destructive">{fieldErrors.argsText}</p>}
            </div>

            <div className={fieldClassName}>
              <Label htmlFor="schedule-type">Repeat</Label>
              <Select
                value={editor.recurrenceKind}
                onValueChange={(value) => setEditor((current) => ({ ...current, recurrenceKind: value as EditorState["recurrenceKind"] }))}
                disabled={isSaving}
              >
                <SelectTrigger id="schedule-type" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Weekly">On selected weekdays</SelectItem>
                  <SelectItem value="Interval">Every set number of minutes or hours</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {editor.recurrenceKind === "Weekly" ? (
              <>
                <fieldset className={fieldClassName}>
                  <legend className={labelClassName}>Weekdays</legend>
                  <ToggleGroup
                    type="multiple"
                    variant="outline"
                    spacing={2}
                    value={editor.weekdays.map(String)}
                    onValueChange={handleWeekdaysChange}
                    disabled={isSaving}
                    className="w-full flex-wrap"
                  >
                    {WEEKDAYS.map((day) => (
                      <ToggleGroupItem
                        key={day.value}
                        value={String(day.value)}
                        aria-label={day.label}
                        title={day.label}
                        className="flex-1 cursor-pointer data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                      >
                        {day.short}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  {fieldErrors.weekdays && <p role="alert" className="text-sm text-destructive">{fieldErrors.weekdays}</p>}
                </fieldset>
                <div className={fieldClassName}>
                  <Label htmlFor="schedule-time">Local time</Label>
                  <Input
                    id="schedule-time"
                    type="time"
                    className="dark:[color-scheme:dark]"
                    value={editor.time}
                    onChange={(event) => {
                      setEditor((current) => ({ ...current, time: event.target.value }));
                      setFieldErrors((current) => ({ ...current, time: "" }));
                    }}
                    aria-invalid={Boolean(fieldErrors.time)}
                    aria-describedby={fieldErrors.time ? "schedule-time-error" : undefined}
                    disabled={isSaving}
                  />
                  <p className={helperClassName}>Uses this computer’s local timezone.</p>
                  {fieldErrors.time && <p id="schedule-time-error" className="text-sm text-destructive">{fieldErrors.time}</p>}
                </div>
              </>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className={fieldClassName}>
                  <Label htmlFor="schedule-every">Repeat every</Label>
                  <Input
                    id="schedule-every"
                    type="number"
                    className="dark:[color-scheme:dark]"
                    min={1}
                    max={editor.intervalUnit === "Minutes" ? 10080 : 168}
                    step={1}
                    value={editor.every}
                    onChange={(event) => {
                      setEditor((current) => ({ ...current, every: event.target.value }));
                      setFieldErrors((current) => ({ ...current, every: "" }));
                    }}
                    aria-invalid={Boolean(fieldErrors.every)}
                    aria-describedby={fieldErrors.every ? "schedule-every-error" : undefined}
                    disabled={isSaving}
                  />
                </div>
                <div className={fieldClassName}>
                  <Label htmlFor="schedule-unit">Unit</Label>
                  <Select
                    value={editor.intervalUnit}
                    onValueChange={(value) => setEditor((current) => ({ ...current, intervalUnit: value as EditorState["intervalUnit"] }))}
                    disabled={isSaving}
                  >
                    <SelectTrigger id="schedule-unit" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Minutes">Minutes</SelectItem>
                      <SelectItem value="Hours">Hours</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {fieldErrors.every && <p id="schedule-every-error" className="-mt-2 text-sm text-destructive sm:col-span-2">{fieldErrors.every}</p>}
              </div>
            )}

            <div className="flex flex-wrap gap-2 border-t border-border pt-4">
              <Button
                type="submit"
                disabled={isSaving || isFunctionCatalogLoading || plugins.length === 0}
                className="min-h-10"
              >
                {isSaving ? "Saving…" : editor.id ? "Save changes" : "Create schedule"}
              </Button>
              {editor.id && (
                <Button type="button" variant="outline" onClick={resetEditor} disabled={isSaving}>
                  Cancel editing
                </Button>
              )}
            </div>
          </div>
        </form>
      </div>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this schedule?</AlertDialogTitle>
            <AlertDialogDescription>
              The schedule for{" "}
              <span className="font-mono text-foreground">{pendingDelete?.definition.function_name}</span>{" "}
              will be removed and will no longer run. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (pendingDelete) void handleDelete(pendingDelete);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
