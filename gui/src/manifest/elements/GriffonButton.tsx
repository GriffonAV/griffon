import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { resolveTemplate } from "@/lib/utils";
import type { ButtonElement } from "@/manifest/types";

interface GriffonButtonProps {
    element: ButtonElement;
    store?: Record<string, unknown>;
    confirmation?: "Are you sure you want to perform this action?";
    onAction?: (action: string, event?: unknown) => unknown;
}

export default function GriffonButton({
    element,
    store = {},
    onAction,
}: GriffonButtonProps) {
    const label = typeof element.name === "string" ? resolveTemplate(element.name, { store }) : element.name;
    const confirmation =
        typeof element.confirmation === "string"
            ? resolveTemplate(element.confirmation, { store })
            : element.confirmation;
    const disabled = element.disabled === true;
    const variant =
        element.variant === "primary"
            ? "default"
            : element.variant === "secondary"
                ? "secondary"
                : element.variant === "outline"
                    ? "outline"
                    : "default";

    const size =
        element.size === "sm"
            ? "sm"
            : element.size === "lg"
                ? "lg"
                : "default";

    async function handleClick() {
        if (!element.action || loading || disabled) return;

        setLoading(true);


        try {
            await onAction?.(element.action, {
                source: element.id,
                type: "click",
            });
        } finally {
            setLoading(false);
        }

    }

    const [loading, setLoading] = useState(false);

    return (
        <div>
            {
                element.confirmation ? (
                    <AlertDialog>
                        <AlertDialogTrigger asChild>
                            <Button variant={variant} size={size} disabled={disabled}>
                                {label}
                            </Button>
                        </AlertDialogTrigger>

                        <AlertDialogContent>
                            <AlertDialogHeader>
                                <AlertDialogTitle>Are you sure?</AlertDialogTitle>
                                {/* Changed to asChild so we can render a custom div structure inside the description without HTML validation errors */}
                                <AlertDialogDescription asChild>
                                    <div className="flex flex-col gap-3 mt-2 text-sm text-muted-foreground">
                                        <p>
                                            {confirmation}
                                        </p>
                                        {element.irreversible === true && (
                                            <p className="text-xs text-muted-foreground">
                                                This action cannot be undone.
                                            </p>
                                        )}
                                    </div>
                                </AlertDialogDescription>
                            </AlertDialogHeader>

                            <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction
                                    onClick={handleClick}
                                    className={
                                        element.irreversible === true
                                            ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                            : undefined
                                    }
                                >
                                    Confirm
                                </AlertDialogAction>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                    </AlertDialog>
                ) : (

                    <Button variant={variant} size={size} onClick={handleClick} disabled={disabled}>
                        {label}
                        { loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" /> }
                    </Button>
                )

            }
        </div >
    );
}
