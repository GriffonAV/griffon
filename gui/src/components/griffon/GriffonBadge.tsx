import { Badge } from "@/components/ui/badge";
import type { BadgeElement, GriffonStore } from "@/components/types";
import { resolveTemplate } from "@/lib/utils";

type Props = {
  element: BadgeElement;
  store?: GriffonStore;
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
  const content = resolveTemplate(element.name, { store });

  return (
    <Badge
      id={element.id}
      variant={mapVariant(element.variant)}
      className={isSuccess ? "bg-green-600 hover:bg-green-600 text-white" : ""}
    >
      {content}
    </Badge>
  );
}
