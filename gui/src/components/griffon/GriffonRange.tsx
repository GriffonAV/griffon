import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { GriffonActionHandler, RangeElement } from "@/components/types";
import { normalizeRangeValue, RangeCommitCoordinator } from "@/lib/rangeCommit";
import { resolveFromPath } from "@/lib/utils";

type Props = {
  element: RangeElement;
  onAction?: GriffonActionHandler;
};

function boundsKey(element: RangeElement): string {
  return `${element.min}:${element.max}:${element.step ?? 1}`;
}

function authoritativeValue(element: RangeElement): number {
  return normalizeRangeValue(element.value ?? element.min, element);
}

export default function GriffonRange({ element, onAction }: Props) {
  const authoritative = authoritativeValue(element);
  const [draft, setDraft] = useState(authoritative);
  const coordinatorRef = useRef<{
    key: string;
    coordinator: RangeCommitCoordinator;
  } | null>(null);
  const key = boundsKey(element);

  if (!coordinatorRef.current || coordinatorRef.current.key !== key) {
    coordinatorRef.current = {
      key,
      coordinator: new RangeCommitCoordinator(element),
    };
  }

  useEffect(() => {
    setDraft(authoritative);
    coordinatorRef.current?.coordinator.acknowledge();
  }, [authoritative]);

  async function commit(rawDraft: number) {
    const coordinator = coordinatorRef.current?.coordinator;
    if (!coordinator || !element.action || !onAction) return;

    const value = coordinator.next(rawDraft, authoritative);
    if (value === null) return;

    const outcome = await onAction(element.action, { ...element, value });
    if (outcome.status === "success") {
      coordinator.acknowledge();
      const returned = element.bind
        ? resolveFromPath(element.bind, { store: outcome.store })
        : undefined;
      if (typeof returned === "number") {
        setDraft(normalizeRangeValue(returned, element));
      }
    } else if (outcome.status === "error") {
      coordinator.reset();
      setDraft(authoritative);
    } else {
      coordinator.reset();
    }
  }

  const commitFromInput = (input: HTMLInputElement) => {
    void commit(Number(input.value));
  };

  return (
    <div id={element.id} className="space-y-2">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <label
            htmlFor={`${element.id ?? element.bind ?? "range"}-input`}
            className="text-sm font-medium"
          >
            {element.label}
          </label>
          {element.description ? (
            <p className="text-xs text-muted-foreground">{element.description}</p>
          ) : null}
        </div>

        <div className="flex min-w-20 items-center justify-end gap-1 text-sm font-medium tabular-nums">
          {element.pending ? (
            <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
          ) : null}
          <span>{draft}</span>
          {element.unit ? <span className="text-muted-foreground">{element.unit}</span> : null}
        </div>
      </div>

      <input
        id={`${element.id ?? element.bind ?? "range"}-input`}
        type="range"
        min={element.min}
        max={element.max}
        step={element.step ?? 1}
        value={draft}
        disabled={element.disabled}
        aria-busy={element.pending}
        className="h-2 w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
        onChange={(event) => {
          setDraft(normalizeRangeValue(Number(event.currentTarget.value), element));
        }}
        onPointerUp={(event) => commitFromInput(event.currentTarget)}
        onKeyUp={(event) => {
          if (
            [
              "ArrowDown",
              "ArrowLeft",
              "ArrowRight",
              "ArrowUp",
              "End",
              "Home",
              "PageDown",
              "PageUp",
            ].includes(event.key)
          ) {
            commitFromInput(event.currentTarget);
          }
        }}
        onBlur={(event) => commitFromInput(event.currentTarget)}
      />
    </div>
  );
}
