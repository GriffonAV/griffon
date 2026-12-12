import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { TableColumn, TableElement, TableRowData } from "@/manifest/types";
import { resolveFromPath, resolveTemplate } from "@/lib/utils";
import { formatValue } from "@/manifest/engine/griffonTemplate";
import { isSelectableTable } from "@/manifest/engine/griffonTable";
import { Checkbox } from "@/components/ui/checkbox";

type Props = {
  element: TableElement;
  store: Record<string, unknown>;
  onAction?: (action: string, event?: unknown) => unknown;
};

/** Values of the `transmit` columns, sent with the row's select action. */
function getTransmitValues(columns: TableColumn[], row: TableRowData): unknown[] {
  return columns.filter((column) => column.transmit).map((column) => row[column.key]);
}


export default function GriffonTable({ element, store = {}, onAction }: Props) {
  const store_data = element.from ? resolveFromPath(element.from, { store }) : null;
  const rows: TableRowData[] = Array.isArray(store_data) ? store_data : (element.rows ?? []);
  const columns = element.columns ?? [];
  const visibleColumns = columns.filter((column) => !column.hide);

  const selectedValue = element.selected
    ? resolveFromPath(element.selected, { store })
    : undefined;
  const selected: unknown[] = Array.isArray(selectedValue) ? selectedValue : [];
  const selectable = isSelectableTable(element);
  const emptyText =
    typeof element.empty_text === "string" ? resolveTemplate(element.empty_text, { store }) : "";

  return (
    <div id={element.id} className="w-full overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            {selectable && <TableHead key="select">Select</TableHead>}
            {visibleColumns.map((column) => (
              <TableHead key={column.key}>{column.label}</TableHead>
            ))}
          </TableRow>
        </TableHeader>

        <TableBody>
          {rows.length === 0 && emptyText && (
            <TableRow>
              <TableCell
                colSpan={visibleColumns.length + (selectable ? 1 : 0)}
                className="text-center text-muted-foreground"
              >
                {emptyText}
              </TableCell>
            </TableRow>
          )}
          {rows.map((row, rowIndex) => {
            const transmitted = getTransmitValues(columns, row);
            // Same string form as the `{{event.value}}` template stored by
            // append_remove, so selection is matched by identity, not index.
            const selectionValue = resolveTemplate("{{event.value}}", {
              store,
              event: { value: transmitted },
            });
            const rowKey =
              row.id ?? (transmitted.length > 0 ? selectionValue : `row-${rowIndex}`);

            return (
              <TableRow key={rowKey}>
                {selectable && (
                  <TableCell>
                    <Checkbox
                      checked={element.selected ? selected.includes(selectionValue) : undefined}
                      onCheckedChange={(checked) => {
                        onAction?.(element.action ?? "", {
                          value: transmitted,
                          checked: checked === true,
                        });
                      }}
                    />
                  </TableCell>
                )}
                {visibleColumns.map((column) => (
                  <TableCell key={column.key}>{formatValue(row[column.key], column.format)}</TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
