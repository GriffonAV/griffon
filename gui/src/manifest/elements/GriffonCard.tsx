import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { CardElement } from "../types";
import { resolveTemplate } from "@/lib/utils";

type Props = {
  element: CardElement;
  store?: Record<string, unknown>;
};

export default function GriffonCard({ element, store = {} }: Props) {
  const title = typeof element.name === "string" ? resolveTemplate(element.name, { store }) : element.name;
  const description =
    typeof element.description === "string" ? resolveTemplate(element.description, { store }) : "";

  return (
    <Card id={element.id}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent />
    </Card>
  );
}