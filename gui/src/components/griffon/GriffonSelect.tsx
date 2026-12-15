import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { GriffonActionHandler, SelectElement } from "@/components/types";
import { useEffect, useState } from "react";

type Props = {
  element: SelectElement;
  onAction?: GriffonActionHandler;
};

export default function GriffonSelect({ element, onAction }: Props) {
  const [localValue, setLocalValue] = useState(element.value ?? "");

  useEffect(() => {
    setLocalValue(element.value ?? "");
  }, [element.value]);

  const value = element.bind ? (element.value ?? "") : localValue;

  async function handleValueChange(nextValue: string) {
    setLocalValue(nextValue);
    if (!element.action || !onAction) return;

    const outcome = await onAction(element.action, {
      id: element.id,
      bind: element.bind,
      source: element.id ?? element.bind ?? element.action,
      value: nextValue,
    });
    if (outcome.status === "error") {
      setLocalValue(element.value ?? "");
    }
  }

  return (
    <div id={element.id} className="flex flex-col gap-2">
      {element.label ? (
        <label className="text-sm font-medium leading-none">{element.label}</label>
      ) : null}

      <Select
        value={value}
        disabled={element.disabled}
        onValueChange={(value) => {
          void handleValueChange(value);
        }}
      >
        <SelectTrigger className="w-full" aria-busy={element.pending}>
          <SelectValue placeholder={element.placeholder ?? "Select an option"} />
        </SelectTrigger>

        <SelectContent>
          {element.options?.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {element.description ? (
        <p className="text-xs text-muted-foreground">{element.description}</p>
      ) : null}
    </div>
  );
}
