import { formatDateTime } from "../../lib/formatDateTime.ts";

export const VALUE_FORMATS = ["bytes", "duration", "datetime", "number"] as const;
export type ValueFormat = (typeof VALUE_FORMATS)[number];

type Resolve = (path: string) => unknown;

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];
const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function trimDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

export function formatBytes(value: unknown): string {
  const bytes = toFiniteNumber(value);
  if (bytes === null || bytes < 0) return value === undefined || value === null ? "" : String(value);
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${bytes} B` : `${trimDecimal(size)} ${BYTE_UNITS[unit]}`;
}

export function formatDuration(value: unknown): string {
  const milliseconds = toFiniteNumber(value);
  if (milliseconds === null || milliseconds < 0) {
    return value === undefined || value === null ? "" : String(value);
  }
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  const seconds = milliseconds / 1000;
  if (seconds < 60) return `${trimDecimal(seconds)} s`;
  const totalSeconds = Math.round(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const rest = totalSeconds % 60;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
}

export function formatNumber(value: unknown): string {
  const number = toFiniteNumber(value);
  if (number === null) return value === undefined || value === null ? "" : String(value);
  return NUMBER_FORMAT.format(number);
}

export function formatValue(value: unknown, format?: string, locale?: string): string {
  switch (format) {
    case "bytes":
      return formatBytes(value);
    case "duration":
      return formatDuration(value);
    case "number":
      return formatNumber(value);
    case "datetime":
      return typeof value === "number" && Number.isFinite(value)
        ? formatDateTime(new Date(value).toISOString(), locale)
        : formatDateTime(value, locale);
    default:
      return value === undefined || value === null ? "" : String(value);
  }
}

export function isValueFormat(format: string): format is ValueFormat {
  return (VALUE_FORMATS as readonly string[]).includes(format);
}

export type TemplateExpression = { path: string; format?: string };

export function parseTemplateExpression(raw: string): TemplateExpression {
  const [path, format] = raw.split("|").map((part) => part.trim());
  return format ? { path, format } : { path };
}

export function templateExpressions(template: string): TemplateExpression[] {
  return [...template.matchAll(/\{\{(.*?)\}\}/g)].map((match) => parseTemplateExpression(match[1]));
}

export function renderTemplate(template: string, resolve: Resolve, locale?: string): string {
  return template.replace(/\{\{(.*?)\}\}/g, (_, raw: string) => {
    const { path, format } = parseTemplateExpression(raw);
    return formatValue(resolve(path), format, locale);
  });
}

type Comparison = "==" | "!=" | ">" | "<" | ">=" | "<=";

type Condition =
  | { kind: "truthy"; path: string; negate: boolean }
  | { kind: "compare"; path: string; operator: Comparison; literal: string | number | boolean | null };

const CONDITION_PATTERN = /^\s*(!)?\s*([A-Za-z_][\w.]*)\s*(?:(==|!=|>=|<=|>|<)\s*(.+?))?\s*$/;

function parseLiteral(raw: string): string | number | boolean | null {
  const quoted = /^(['"])(.*)\1$/.exec(raw);
  if (quoted) return quoted[2];
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  const number = Number(raw);
  return raw !== "" && Number.isFinite(number) ? number : raw;
}

export function parseCondition(expression: string): Condition | string {
  const match = CONDITION_PATTERN.exec(expression);
  if (!match) {
    return `cannot read condition ${JSON.stringify(expression)}; write a store path, "!path" or "path == value" (also !=, >, <, >=, <=).`;
  }
  const [, negate, path, operator, literal] = match;
  if (!operator) return { kind: "truthy", path, negate: negate === "!" };
  if (negate) return `"!" cannot be combined with "${operator}" in ${JSON.stringify(expression)}; use "!=" instead.`;
  return { kind: "compare", path, operator: operator as Comparison, literal: parseLiteral(literal) };
}

export function isTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  return Boolean(value);
}

function isEqual(value: unknown, literal: string | number | boolean | null): boolean {
  if (literal === null) return value === null || value === undefined;
  if (typeof literal === "number") return toFiniteNumber(value) === literal;
  if (typeof literal === "boolean") return value === literal;
  return value !== undefined && value !== null && String(value) === literal;
}

export function evaluateCondition(expression: string, resolve: Resolve): boolean {
  const condition = parseCondition(expression);
  if (typeof condition === "string") return false;
  const value = resolve(condition.path);
  if (condition.kind === "truthy") return condition.negate ? !isTruthy(value) : isTruthy(value);

  const { operator, literal } = condition;
  if (operator === "==") return isEqual(value, literal);
  if (operator === "!=") return !isEqual(value, literal);

  const left = toFiniteNumber(value);
  const right = toFiniteNumber(literal);
  if (left === null || right === null) return false;
  switch (operator) {
    case ">":
      return left > right;
    case "<":
      return left < right;
    case ">=":
      return left >= right;
    case "<=":
      return left <= right;
  }
}
