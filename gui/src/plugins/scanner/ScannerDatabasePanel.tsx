import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ScannerDatabasePanelElement } from "@/plugins/types";
import { resolveFromPath } from "@/lib/utils";
import { formatDate } from "@/lib/formatDateTime";

type Props = {
  element: ScannerDatabasePanelElement;
  store?: Record<string, unknown>;
  onAction?: (action: string, event?: unknown) => unknown;
};

/** Shape returned by the scanner's `db_state` method. */
type DatabaseStatus = {
  state?: "stopped" | "loading" | "ready" | "error" | string;
  message?: string;
  rules_count?: number | null;
  version?: string | null;
  release_date?: string | null;
  rules_dir?: string;
  error?: string;
};

/** Shape returned by the scanner's `db_update` method. */
type UpdateResult = {
  message?: string;
  error?: string;
  updated?: boolean;
};

/** Delay between status refreshes while the engine loads signatures. */
const LOADING_POLL_MS = 2000;

function asObject<T>(value: unknown): T {
  return (value && typeof value === "object" ? value : {}) as T;
}

function EngineBadge({ status }: { status: DatabaseStatus }) {
  switch (status.state) {
    case "ready":
      return <Badge className="bg-emerald-600 text-white">Ready</Badge>;
    case "loading":
      return (
        <Badge variant="secondary">
          <Loader2 className="animate-spin" />
          Loading signatures
        </Badge>
      );
    case "error":
      return <Badge variant="destructive">Error</Badge>;
    case "stopped":
      return <Badge variant="outline">Stopped</Badge>;
    default:
      return <Badge variant="outline">Unknown</Badge>;
  }
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

export default function ScannerDatabasePanel({ element, store = {}, onAction }: Props) {
  const rawStatus: unknown = resolveFromPath(element.status, { store });
  const status = asObject<DatabaseStatus>(rawStatus);
  const update = asObject<UpdateResult>(resolveFromPath(element.update_result, { store }));
  const hasState = typeof status.state === "string";
  // Any response counts as loaded, even one without `state` (an older or
  // unexpected plugin build): show what it says instead of waiting forever.
  const hasResponse = Object.keys(status).length > 0;

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);

  // onAction changes identity on every render: keep the latest in a ref so
  // the load/poll effects only depend on the engine state.
  const onActionRef = useRef(onAction);
  useEffect(() => {
    onActionRef.current = onAction;
  }, [onAction]);

  async function refresh() {
    if (!element.load_action) return;
    setIsRefreshing(true);
    try {
      await onActionRef.current?.(element.load_action, { source: element.id });
    } finally {
      setIsRefreshing(false);
    }
  }

  async function runUpdate() {
    if (!element.update_action || isUpdating) return;
    setIsUpdating(true);
    try {
      await onActionRef.current?.(element.update_action, { source: element.id });
    } finally {
      setIsUpdating(false);
    }
  }

  // Load the status when the tab opens: no button press needed.
  useEffect(() => {
    if (element.load_action) {
      void onActionRef.current?.(element.load_action, { source: element.id });
    }
  }, [element.load_action, element.id]);

  // Follow the engine while it (re)loads signatures, e.g. after an update.
  // Each new status object (even one still "loading") re-arms the timer.
  useEffect(() => {
    if (status.state !== "loading" || !element.load_action) return;
    const timer = setTimeout(() => {
      void onActionRef.current?.(element.load_action!, { source: element.id });
    }, LOADING_POLL_MS);
    return () => clearTimeout(timer);
  }, [rawStatus, status.state, element.load_action, element.id]);

  const isLoadingEngine = status.state === "loading";
  const hasRules = Boolean(status.version);
  const updateLabel = hasRules ? "Update rules" : "Download rules";

  return (
    <div id={element.id} className="rounded-md border bg-muted/20 p-4 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{element.title ?? "Signature database"}</h3>
          <p className="text-xs text-muted-foreground">
            {element.description ??
              "YARA rules used by the scanner. Updating downloads the latest release only if it is newer."}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Refresh status"
          title="Refresh status"
          onClick={refresh}
          disabled={isRefreshing || isUpdating}
        >
          <RefreshCw className={isRefreshing ? "animate-spin" : undefined} />
        </Button>
      </div>

      {!hasResponse ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Reading database status...
        </p>
      ) : (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          <Field label="Engine">
            <div className="flex flex-wrap items-center gap-2">
              {hasState ? (
                <EngineBadge status={status} />
              ) : (
                <Badge variant="outline">Unknown</Badge>
              )}
              {status.state === "error" && status.message && (
                <span className="text-destructive">{status.message}</span>
              )}
              {!hasState && status.message && (
                <span className="text-muted-foreground">{status.message}</span>
              )}
            </div>
          </Field>
          <Field label="Signatures">
            {typeof status.rules_count === "number"
              ? `${status.rules_count.toLocaleString()} YARA rules loaded`
              : isLoadingEngine
                ? "Counting..."
                : "Not loaded"}
          </Field>
          <Field label="Rules version">
            {hasRules ? (
              <>
                {status.version}
                {status.release_date && (
                  <span className="text-muted-foreground">
                    {" "}
                    · released {formatDate(status.release_date)}
                  </span>
                )}
              </>
            ) : (
              <span className="text-muted-foreground">No rules installed</span>
            )}
          </Field>
          {status.rules_dir && (
            <Field label="Location">
              <code className="break-all text-xs text-muted-foreground">{status.rules_dir}</code>
            </Field>
          )}
        </dl>
      )}

      {status.error && (
        <p role="alert" className="text-sm text-destructive">
          {status.error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <Button
          onClick={runUpdate}
          disabled={isUpdating || isLoadingEngine || !element.update_action}
          title={isLoadingEngine ? "Wait for the signatures to finish loading" : undefined}
        >
          {isUpdating && <Loader2 className="animate-spin" />}
          {isUpdating ? "Checking for updates..." : updateLabel}
        </Button>

        {!isUpdating && update.error && (
          <p role="alert" className="text-sm text-destructive">
            {update.error}
          </p>
        )}
        {!isUpdating && !update.error && update.message && (
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            {update.message}
          </p>
        )}
      </div>
    </div>
  );
}
