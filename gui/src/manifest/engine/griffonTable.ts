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
