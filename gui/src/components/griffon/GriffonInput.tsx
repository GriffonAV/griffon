import { Input } from "@/components/ui/input";
import type { GriffonActionHandler, InputElement } from "@/components/types";
import { useEffect, useState } from "react";

type Props = {
  element: InputElement;
  onAction?: GriffonActionHandler;
};

export default function GriffonInput({ element, onAction }: Props) {
  const [draft, setDraft] = useState(element.value ?? "");

  useEffect(() => {
    setDraft(element.value ?? "");
  }, [element.value]);

  async function handleChange(value: string) {
    setDraft(value);
    if (!element.action || !onAction) return;

    const outcome = await onAction(element.action, {
      id: element.id,
      bind: element.bind,
      source: element.id ?? element.bind ?? element.action,
      value,
    });
    if (outcome.status === "error") {
      setDraft(element.value ?? "");
    }
  }

  return (
    <div id={element.id} className="flex flex-col gap-2">
      {element.label ? (
        <label htmlFor={element.id} className="text-sm font-medium leading-none">
          {element.label}
        </label>
      ) : null}

      <Input
        id={element.id}
        type={element.input_type ?? "text"}
        placeholder={element.placeholder}
        value={draft}
        disabled={element.disabled}
        aria-busy={element.pending}
        onChange={(e) => {
          void handleChange(e.target.value);
        }}
      />

      {element.description ? (
        <p className="text-xs text-muted-foreground">{element.description}</p>
      ) : null}
    </div>
  );
}
