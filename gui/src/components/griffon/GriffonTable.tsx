import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { TableElement, TableRowData } from "@/components/types";
import { resolveFromPath } from "@/lib/utils";
import { Checkbox } from "../ui/checkbox";
import { isTableValueSelected } from "@/lib/tableSelection";

type Props = {
  element: TableElement;
  store: Record<string, any>;
  onAction?: (action: string, event?: any) => void;
};

function getFirstTransmitValue(element: TableElement, rows: TableRowData[], rowID: number) {
  if (element.columns == null)
    return;

  const value_arr: Array<any> = []
  for (let i = 0; i < element.columns.length; i++) {
    if (element.columns[i].transmit) {
      value_arr.push(rows[rowID][element.columns[i].key]);
    }
  }
  return value_arr;
}


export default function GriffonTable({ element, store = {}, onAction }: Props) {
  const store_data = element.from ? resolveFromPath(element.from, { store }) : null;
  const rows: TableRowData[] = store_data ? store_data : (element.rows ?? [])
  const selected = element.selected_from ? resolveFromPath(element.selected_from, { store }) : [];

  return (
    <div id={element.id} className="w-full overflow-x-auto rounded-md border">
      {/* display store */}
      {/* {element.from && (
        <div className="p-2 text-sm text-gray-500">
          <pre>{JSON.stringify(store_data, null, 2)}</pre>
        </div>
      )} */}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead key="select">Select</TableHead>
            {element.columns?.map((column) => (
              column.hide ? <></> : <TableHead key={column.key}>{column.label}</TableHead>
            ))}
          </TableRow>
        </TableHeader>

        <TableBody>
          {rows.map((row, rowIndex) => (
            <TableRow key={rowIndex}>
              <TableCell>
                <Checkbox
                  checked={isTableValueSelected(
                    selected,
                    getFirstTransmitValue(element, rows, rowIndex) ?? [],
                  )}
                  disabled={element.disabled}
                  onCheckedChange={(checked) => {
                    onAction?.(element.action ?? "", {
                      ...element,
                      value: getFirstTransmitValue(element, rows, rowIndex),
                      checked: checked,
                    });
                  }}
                />
              </TableCell>
              {element.columns?.map((column) => (
                column.hide ? <></> :
                  <TableCell key={`${rowIndex}-${column.key}`}>
                    {String(row[column.key] ?? "")}
                  </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
