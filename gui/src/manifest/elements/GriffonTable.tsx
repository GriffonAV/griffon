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
import { isSelectableTable, tableColumns, tableRows } from "@/manifest/engine/griffonTable";
import { removeAt } from "@/manifest/engine/griffonSteps";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { X } from "lucide-react";

type Props = {
  element: TableElement;
  store: Record<string, unknown>;
  onAction?: (action: string, event?: unknown) => unknown;
  boundValue?: unknown;
  onBoundChange?: (value: unknown) => void;
};

/** Values of the `transmit` columns, sent with the row's select action. */
function getTransmitValues(columns: TableColumn[], row: TableRowData): unknown[] {
  return columns.filter((column) => column.transmit).map((column) => row[column.key]);
}


export default function GriffonTable({ element, store = {}, onAction, boundValue, onBoundChange }: Props) {
  const source = element.from
    ? resolveFromPath(element.from, { store })
    : onBoundChange
      ? boundValue
      : element.rows;
  const rows = tableRows(source) as TableRowData[];
  const columns = tableColumns(element.columns, source, element.label) as TableColumn[];
  const visibleColumns = columns.filter((column) => !column.hide);
  const removable = element.removable === true && onBoundChange !== undefined && Array.isArray(boundValue);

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
            {removable && <TableHead key="remove" className="w-12" />}
          </TableRow>
        </TableHeader>

        <TableBody>
          {rows.length === 0 && emptyText && (
            <TableRow>
              <TableCell
                colSpan={visibleColumns.length + (selectable ? 1 : 0) + (removable ? 1 : 0)}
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
                {removable && (
                  <TableCell className="w-12">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Remove"
                      disabled={element.disabled}
                      onClick={() => onBoundChange?.(removeAt(boundValue, rowIndex))}
                    >
                      <X />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
