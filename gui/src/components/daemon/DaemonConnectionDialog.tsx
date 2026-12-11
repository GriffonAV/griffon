import { useState } from "react";
import { Check, ChevronRight, Copy, RefreshCw, ServerCrash } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { diagnoseDaemonError } from "@/components/daemon/daemonDiagnostics";

interface DaemonConnectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  error: string;
  lastAttemptAt: Date | null;
  isRetrying: boolean;
  retryError: string;
  onRetry: () => void;
}

function CommandLine({ command }: { command: string }) {
  const [isCopied, setIsCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setIsCopied(true);
      window.setTimeout(() => setIsCopied(false), 1500);
    } catch {
      setIsCopied(false);
    }
  };

  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-muted/50 py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 font-mono text-xs break-all select-text">{command}</code>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 shrink-0 cursor-pointer text-muted-foreground"
        onClick={() => void handleCopy()}
        aria-label={isCopied ? "Copied" : `Copy ${command}`}
        title={isCopied ? "Copied" : "Copy"}
      >
        {isCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </Button>
    </div>
  );
}

export function DaemonConnectionDialog({
  open,
  onOpenChange,
  error,
  lastAttemptAt,
  isRetrying,
  retryError,
  onRetry,
}: DaemonConnectionDialogProps) {
  const diagnosis = diagnoseDaemonError(error, import.meta.env.DEV);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100vh-4rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="flex-row items-start gap-3 text-left">
          <div className="shrink-0 rounded-full bg-destructive/10 p-2 text-destructive">
            <ServerCrash className="size-5" />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <DialogTitle>{diagnosis.title}</DialogTitle>
            <DialogDescription>{diagnosis.explanation}</DialogDescription>
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium">How to fix it</p>
          <ol className="flex flex-col gap-3 text-sm">
            {diagnosis.steps.map((step, index) => (
              <li key={step.text} className="flex gap-3">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
                  {index + 1}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <p>{step.text}</p>
                  {step.command && <CommandLine command={step.command} />}
                </div>
              </li>
            ))}
          </ol>
        </div>

        <p className="text-xs text-muted-foreground">
          Griffon tries to reconnect automatically every 10 seconds.
          {lastAttemptAt && ` Last attempt: ${lastAttemptAt.toLocaleTimeString()}.`}
        </p>

        {retryError && (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            Couldn't start a new connection attempt: {retryError}
          </p>
        )}

        {error && (
          <Collapsible className="group/details rounded-md border border-border">
            <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50">
              <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-[state=open]/details:rotate-90" />
              Technical details
            </CollapsibleTrigger>
            <CollapsibleContent className="border-t border-border p-3">
              <pre className="font-mono text-xs whitespace-pre-wrap text-muted-foreground select-text [overflow-wrap:anywhere]">
                {error}
              </pre>
            </CollapsibleContent>
          </Collapsible>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" className="cursor-pointer" onClick={() => onOpenChange(false)}>
            Dismiss
          </Button>
          <Button type="button" className="cursor-pointer gap-2" disabled={isRetrying} onClick={onRetry}>
            <RefreshCw className={`size-4 ${isRetrying ? "animate-spin" : ""}`} />
            {isRetrying ? "Retrying…" : "Retry now"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
