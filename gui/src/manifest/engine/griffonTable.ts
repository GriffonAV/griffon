export type SelectableTableShape = {
  selectable?: unknown;
  action?: unknown;
  selected?: unknown;
};

export function isSelectableTable(table: SelectableTableShape): boolean {
  if (typeof table.selectable === "boolean") return table.selectable;
  return (typeof table.action === "string" && table.action !== "") ||
    (typeof table.selected === "string" && table.selected !== "");
}

export type TableRow = Record<string, unknown>;
export type TableColumnShape = { key: string; label: string };

export function tableRows(source: unknown): TableRow[] {
  if (!Array.isArray(source)) return [];
  return source.map((row) =>
    row !== null && typeof row === "object" && !Array.isArray(row) ? (row as TableRow) : { value: row },
  );
}

export function tableColumns<T extends TableColumnShape>(
  columns: T[] | undefined,
  source: unknown,
  label?: string,
): (T | TableColumnShape)[] {
  if (columns && columns.length > 0) return columns;
  const hasPlainValues =
    Array.isArray(source) && source.some((row) => row === null || typeof row !== "object" || Array.isArray(row));
  return hasPlainValues ? [{ key: "value", label: label ?? "" }] : [];
}
