import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../ui/alert-dialog";
import { Loader2 } from "lucide-react";
import type { ButtonElement, GriffonActionHandler } from "@/components/types";

interface GriffonButtonProps {
  element: ButtonElement;
  onAction?: GriffonActionHandler;
}

export default function GriffonButton({ element, onAction }: GriffonButtonProps) {
  const variant =
    element.variant === "primary"
      ? "default"
      : element.variant === "secondary"
        ? "secondary"
        : element.variant === "outline"
          ? "outline"
          : element.variant === "ghost"
            ? "ghost"
            : element.variant === "danger"
              ? "destructive"
              : "default";

  const size = element.size === "sm" ? "sm" : element.size === "lg" ? "lg" : "default";

  async function handleClick() {
    if (!element.action || element.disabled) return;
    await onAction?.(element.action, {
      id: element.id,
      bind: element.bind,
      source: element.id ?? element.bind ?? element.action,
      type: "click",
    });
  }

  const content = (
    <>
      {element.pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      {element.name}
    </>
  );

  return (
    <div>
      {element.confirmation ? (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant={variant}
              size={size}
              disabled={element.disabled}
              aria-busy={element.pending}
              className={element.full_width ? "w-full" : undefined}
            >
              {content}
            </Button>
          </AlertDialogTrigger>

          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Are you sure?</AlertDialogTitle>
              {/* Changed to asChild so we can render a custom div structure inside the description without HTML validation errors */}
              <AlertDialogDescription asChild>
                <div className="flex flex-col gap-3 mt-2 text-sm text-muted-foreground">
                  <p>{element.confirmation}</p>
                  <p className="text-xs text-muted-foreground">This action cannot be undone.</p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>

            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={handleClick}
                disabled={element.disabled}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {element.pending ? "Working…" : "Confirm"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : (
        <Button
          variant={variant}
          size={size}
          onClick={handleClick}
          disabled={element.disabled}
          aria-busy={element.pending}
          className={element.full_width ? "w-full" : undefined}
        >
          {content}
        </Button>
      )}
    </div>
  );
}
