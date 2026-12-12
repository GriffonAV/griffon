import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ScannerTableElement, Threat } from "@/plugins/types";
import { Checkbox } from "@/components/ui/checkbox";
import { resolveFromPath } from "@/lib/utils";
import { pluginFailureMessage } from "@/manifest/engine/griffonSteps";

type Props = {
  element: ScannerTableElement;
  store: Record<string, unknown>;
  onAction?: (action: string, event?: unknown) => void;
};

type ScanData = {
  total_scanned: number;
  total_skipped: number;
  total_errors: number;
  total_threats: number;
  time_taken: number;
  threats: Threat[];
};

type ParsedScanResult =
  | { kind: "empty" }
  | { kind: "error"; message: string }
  | { kind: "data"; data: ScanData };

/** Accepts the scan response as a JSON string or an already parsed object. */
function parseScanResult(raw: unknown): ParsedScanResult {
  if (raw === undefined || raw === null || raw === "") return { kind: "empty" };

  const failure = pluginFailureMessage(raw);
  if (failure !== null) return { kind: "error", message: failure };

  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return { kind: "error", message: "Unreadable scan result" };
    }
  }
  const data = value as Partial<ScanData> | null;
  if (data === null || typeof data !== "object" || typeof data.total_scanned !== "number") {
    return { kind: "error", message: "Unexpected scan result format" };
  }
  return {
    kind: "data",
    data: { ...(data as ScanData), threats: Array.isArray(data.threats) ? data.threats : [] },
  };
}

function SummaryItem({
  label,
  value,
  isWarning = false,
}: {
  label: string;
  value: string | number;
  isWarning?: boolean;
}) {
  return (
    <div className={isWarning ? "text-destructive" : undefined}>
      <span className={isWarning ? "font-medium" : "font-medium text-foreground"}>{label}:</span>{" "}
      {value}
    </div>
  );
}

export default function ScannerTable({ element, store = {}, onAction }: Props) {
  const parsed = parseScanResult(resolveFromPath(element.scan_result, { store }));
  const scanData = parsed.kind === "data" ? parsed.data : null;
  const rows: Threat[] = scanData?.threats ?? [];

  const selectedValue = element.selected
    ? resolveFromPath(element.selected, { store })
    : undefined;
  const selected: string[] = Array.isArray(selectedValue) ? selectedValue : [];

  return (
    <div>
      {parsed.kind === "error" && (
        <p role="alert" className="text-sm text-destructive mb-4">
          Scan failed: {parsed.message}
        </p>
      )}
      {scanData && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-muted-foreground mb-4">
          <SummaryItem label="Files scanned" value={scanData.total_scanned} />
          <SummaryItem label="Threats found" value={scanData.total_threats} />
          <SummaryItem label="Skipped" value={scanData.total_skipped ?? 0} />
          <SummaryItem
            label="Errors"
            value={scanData.total_errors ?? 0}
            isWarning={(scanData.total_errors ?? 0) > 0}
          />
          <SummaryItem
            label="Time taken"
            value={`${Number(scanData.time_taken ?? 0).toFixed(2)} s`}
          />
        </div>
      )}
      <div id={element.id} className="w-full overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {element.columns?.map((column) => (
                <TableHead key={column.key}>{column.label}</TableHead>
              ))}
              {onAction && <TableHead key="select">Select</TableHead>}
            </TableRow>
          </TableHeader>

          <TableBody>
            {rows.map((row) => {
              // Several rules can match one file: the row key needs the rule too.
              const rowKey = `${row.path}\u0000${row.name}`;
              return (
                <TableRow key={rowKey}>
                  {element.columns?.map((column) => (
                    <TableCell key={column.key}>{String(row[column.key] ?? "")}</TableCell>
                  ))}
                  {onAction && (
                    <TableCell>
                      <Checkbox
                        checked={element.selected ? selected.includes(row.path) : undefined}
                        onCheckedChange={(checked) => {
                          onAction(element.action ?? "", {
                            value: row.path,
                            checked: checked === true,
                          });
                        }}
                      />
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
