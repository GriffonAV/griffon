import { useState } from "react";
import { Input } from "@/components/ui/input";
import type { GriffonActionHandler, InputElement } from "@/manifest/types";
import { bindableInputValue } from "@/manifest/engine/griffonManifest";

type Props = {
  element: InputElement;
  onAction?: GriffonActionHandler;
  boundValue?: unknown;
  onBoundChange?: (value: unknown) => void;
};

export default function GriffonInput({ element, onAction, boundValue, onBoundChange }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftMatchesStore =
    draft !== null && Object.is(bindableInputValue(draft, element.input_type), boundValue ?? null);
  const valueProps = onBoundChange
    ? { value: draftMatchesStore ? draft : boundValue === undefined || boundValue === null ? "" : String(boundValue) }
    : { defaultValue: element.value };

  return (
    <div id={element.id} className="flex flex-col gap-2">
      {element.label ? (
        <label
          htmlFor={element.id}
          className="text-sm font-medium leading-none"
        >
          {element.label}
        </label>
      ) : null}

      <Input
        id={element.id}
        type={element.input_type ?? "text"}
        placeholder={element.placeholder}
        {...valueProps}
        disabled={element.disabled}
        onChange={(e) => {
          if (onBoundChange) {
            setDraft(e.target.value);
            onBoundChange(bindableInputValue(e.target.value, element.input_type));
          }
          if (element.action && onAction) {
            onAction(element.action, {
              ...element,
              value: e.target.value,
            });
          }
        }}
      />

      {element.description ? (
        <p className="text-xs text-muted-foreground">{element.description}</p>
      ) : null}
    </div>
  );
}
