import { useEffect, useState } from "react";

import type { GriffonActionHandler, SegmentedSelectElement } from "@/components/types";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type Props = {
  element: SegmentedSelectElement;
  onAction?: GriffonActionHandler;
};

export default function GriffonSegmentedSelect({ element, onAction }: Props) {
  const [localValue, setLocalValue] = useState(element.value ?? "");

  useEffect(() => {
    setLocalValue(element.value ?? "");
  }, [element.value]);

  const value = element.bind ? (element.value ?? "") : localValue;

  async function handleValueChange(nextValue: string) {
    if (!nextValue) return;
    setLocalValue(nextValue);
    if (!element.action || !onAction) return;

    const outcome = await onAction(element.action, {
      ...element,
      value: nextValue,
    });
    if (outcome.status === "error") {
      setLocalValue(element.value ?? "");
    }
  }

  return (
    <div id={element.id} className="space-y-2">
      {element.label ? <div className="text-sm font-medium">{element.label}</div> : null}

      <ToggleGroup
        type="single"
        value={value}
        disabled={element.disabled}
        aria-busy={element.pending}
        variant="outline"
        className="w-full"
        onValueChange={(nextValue) => {
          void handleValueChange(nextValue);
        }}
      >
        {element.options?.map((option) => (
          <ToggleGroupItem key={option.value} value={option.value} className="flex-1">
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {element.description ? (
        <p className="text-xs text-muted-foreground">{element.description}</p>
      ) : null}
    </div>
  );
}
