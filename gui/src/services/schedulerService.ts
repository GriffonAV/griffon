import { invoke } from "@tauri-apps/api/core";
import {
  createPendingRequest,
  rejectPendingRequest,
} from "@/services/requestManager";

export type ScheduleIntervalUnit = "Minutes" | "Hours";

export type ScheduleRecurrence =
  | {
      kind: "Weekly";
      weekdays: number[];
      hour: number;
      minute: number;
    }
  | {
      kind: "Interval";
      every: number;
      unit: ScheduleIntervalUnit;
    };

export interface ScheduleDefinition {
  plugin_uuid: number[];
  function_name: string;
  args: string[];
  recurrence: ScheduleRecurrence;
}

export type ScheduleExecutionOutcome =
  | "Running"
  | "Succeeded"
  | "Failed"
  | "Skipped";

export interface ScheduleExecutionSummary {
  occurrence_key: string;
  started_at_unix_ms: number;
  finished_at_unix_ms: number | null;
  outcome: ScheduleExecutionOutcome;
  message: string;
}

export interface ScheduleDto {
  id: string;
  definition: ScheduleDefinition;
  enabled: boolean;
  created_at_unix_ms: number;
  updated_at_unix_ms: number;
  anchor_unix_ms: number;
  next_run_unix_ms: number | null;
  next_occurrence_key: string | null;
  last_execution: ScheduleExecutionSummary | null;
}

interface SchedulesResponse {
  request_id: number;
  schedules: ScheduleDto[];
}

interface ScheduleSavedResponse {
  request_id: number;
  schedule: ScheduleDto;
}

interface ScheduleDeletedResponse {
  request_id: number;
}

function uuidToBytes(uuid: string): number[] {
  const hex = uuid.replaceAll("-", "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) {
    throw new Error("Select a valid plugin.");
  }

  return Array.from({ length: 16 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
}

async function sendScheduleRequest<T>(
  command: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { requestId, promise } = createPendingRequest<T>();
  try {
    await invoke(command, { ...args, requestId });
  } catch (error) {
    rejectPendingRequest(requestId, error);
  }
  return promise;
}

export async function listSchedules(): Promise<ScheduleDto[]> {
  const response = await sendScheduleRequest<SchedulesResponse>(
    "list_schedules",
    {},
  );
  return response.schedules;
}

export async function saveSchedule(
  id: string | null,
  definition: Omit<ScheduleDefinition, "plugin_uuid"> & {
    plugin_uuid: string;
  },
): Promise<ScheduleDto> {
  const response = await sendScheduleRequest<ScheduleSavedResponse>(
    "save_schedule",
    {
      id,
      definition: {
        ...definition,
        plugin_uuid: uuidToBytes(definition.plugin_uuid),
      } satisfies ScheduleDefinition,
    },
  );
  return response.schedule;
}

export async function setScheduleEnabled(
  id: string,
  enabled: boolean,
): Promise<ScheduleDto> {
  const response = await sendScheduleRequest<ScheduleSavedResponse>(
    "set_schedule_enabled",
    { id, enabled },
  );
  return response.schedule;
}

export async function deleteSchedule(id: string): Promise<void> {
  await sendScheduleRequest<ScheduleDeletedResponse>("delete_schedule", {
    id,
  });
}
