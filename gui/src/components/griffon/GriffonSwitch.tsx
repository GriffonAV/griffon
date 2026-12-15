import { Switch } from "@/components/ui/switch";
import type { GriffonActionHandler, SwitchElement } from "@/components/types";
import { useEffect, useState } from "react";

type Props = {
  element: SwitchElement;
  onAction?: GriffonActionHandler;
};

export default function GriffonSwitch({ element, onAction }: Props) {
  const [localChecked, setLocalChecked] = useState(Boolean(element.checked));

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
    <div id={element.id} className="flex items-center justify-between gap-4 rounded-lg border p-3">
      <div className="flex flex-col gap-1">
        <label className="text-sm font-medium leading-none">{element.label}</label>
        {element.description ? (
          <p className="text-xs text-muted-foreground">{element.description}</p>
        ) : null}
      </div>

      <Switch
        checked={checked}
        disabled={element.disabled}
        aria-busy={element.pending}
        onCheckedChange={(checked) => {
          void handleCheckedChange(checked);
        }}
      />
    </div>
  );
}
