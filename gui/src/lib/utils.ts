import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { renderTemplate } from "@/manifest/engine/griffonTemplate";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export type ResolveContext = {
  store: Record<string, unknown>;
  event?: unknown;
};

export function resolveTemplate(value: string, context: ResolveContext) {
  return renderTemplate(value, (path) => resolveFromPath(path, context));
}

export function resolveFromPath(
  path: string | null | undefined,
  context: ResolveContext
): unknown {
  if (typeof path !== "string") return undefined;

  let trimmed = path.trim();
  if (!trimmed) return undefined;

  let current: unknown;

  if (trimmed.startsWith("store.")) {
    current = context.store;
    trimmed = trimmed.slice("store.".length);
  } else if (trimmed.startsWith("event.")) {
    current = context.event;
    trimmed = trimmed.slice("event.".length);
  } else {
    current = context.store;
  }

  const parts = trimmed.split(".");

  for (const part of parts) {
    if (!part) continue;
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string, unknown>)[part];
    if (current === undefined) return undefined;
  }

  return current;
}

export function uuidBytesToString(bytes: number[]): string {
    const hex = bytes
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}