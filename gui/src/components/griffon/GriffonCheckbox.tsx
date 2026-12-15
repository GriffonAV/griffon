import { Checkbox } from "@/components/ui/checkbox";
import type { GriffonActionHandler, CheckboxElement } from "@/components/types";
import { useEffect, useState } from "react";

type Props = {
  element: CheckboxElement;
  onAction?: GriffonActionHandler;
};

export default function GriffonCheckbox({ element, onAction }: Props) {
  const [localChecked, setLocalChecked] = useState(Boolean(element.checked));
  const checkboxId = `${element.id ?? element.bind ?? "checkbox"}-checkbox`;

  useEffect(() => {
    setLocalChecked(Boolean(element.checked));
  }, [element.checked]);

  const checked = element.bind ? Boolean(element.checked) : localChecked;

  async function handleCheckedChange(nextChecked: boolean) {
    setLocalChecked(nextChecked);
    if (!element.action || !onAction) return;

    const outcome = await onAction(element.action, {
      id: element.id,
      bind: element.bind,
      source: element.id ?? element.bind ?? element.action,
      checked: nextChecked,
    });
    if (outcome.status === "error") {
      setLocalChecked(Boolean(element.checked));
    }
  }

  return (
    <div id={element.id} className="flex items-start gap-3">
      <Checkbox
        id={checkboxId}
        checked={checked}
        disabled={element.disabled}
        aria-busy={element.pending}
        onCheckedChange={(checked) => {
          void handleCheckedChange(checked === true);
        }}
      />

      <div className="grid gap-1.5 leading-none">
        <label
          htmlFor={checkboxId}
          className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
        >
          {element.label}
        </label>

        {element.description ? (
          <p className="text-xs text-muted-foreground">{element.description}</p>
        ) : null}
      </div>
    </div>
  );
}
