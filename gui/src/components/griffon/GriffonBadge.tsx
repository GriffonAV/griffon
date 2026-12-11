import { Badge } from "@/components/ui/badge";
import type { BadgeElement } from "@/components/types";
import { resolveTemplate } from "@/lib/utils";

type Props = {
  element: BadgeElement;
  store?: Record<string, unknown>;
};

function mapVariant(
  variant?: "default" | "secondary" | "outline" | "destructive" | "success"
): "default" | "secondary" | "outline" | "destructive" {
  switch (variant) {
    case "secondary":
      return "secondary";
    case "outline":
      return "outline";
    case "destructive":
      return "destructive";
    case "success":
      return "default";
    case "default":
    default:
      return "default";
  }
}

export default function GriffonBadge({ element, store = {} }: Props) {
  const isSuccess = element.variant === "success";
  const label = typeof element.name === "string" ? resolveTemplate(element.name, { store }) : element.name;

  return (
    <Badge
      id={element.id}
      variant={mapVariant(element.variant)}
      className={isSuccess ? "bg-green-600 hover:bg-green-600 text-white" : ""}
    >
      {label}
    </Badge>
  );
}