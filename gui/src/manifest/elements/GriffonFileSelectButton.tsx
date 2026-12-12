import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { open } from "@tauri-apps/plugin-dialog";
import type { FileSelectButtonElement } from "@/manifest/types";
import { appendSelectedPaths } from "@/manifest/engine/griffonSteps";

interface GriffonFileSelectProps {
  element: FileSelectButtonElement & { className?: string };
  store?: Record<string, unknown>;
  onAction?: (action: string, event?: unknown) => unknown;
  boundValue?: unknown;
  onBoundChange?: (value: unknown) => void;
}

export default function GriffonFileSelect({
  element,
  onAction,
  boundValue,
  onBoundChange,
}: GriffonFileSelectProps) {

  async function handleClick() {
    const selected = await open({
      multiple: true,
      directory: element?.accept_directory || false,
      filters: element.accept
        ? [
            {
              name: "Files",
              extensions: element.accept
                .split(",")
                .map((e: string) => e.trim().replace(/^\./, "")),
            },
          ]
        : undefined,
    });

    if (!selected) return;

    const paths = Array.isArray(selected) ? selected : [selected];

    onBoundChange?.(appendSelectedPaths(boundValue, paths));

    paths.forEach((path) => {
      if (element.action) {
        onAction?.(element.action, {
          value: path,
          append: true,
        });
      }
    });
  }

  return (
    <div className={cn("flex flex-col gap-2", element.className)}>
      <Button
        type="button"
        variant="outline"
        disabled={element.disabled}
        onClick={handleClick}
      >
        {element.name ?? "Select file"}
      </Button>
    </div>
  );
}