import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { CardElement, GriffonActionHandler, GriffonStore } from "../types";
import type { ActionState } from "@/lib/griffonStore";
import GriffonElementRenderer from "@/renderer/GriffonElementRenderer";

type Props = {
  element: CardElement;
  store?: GriffonStore;
  onAction?: GriffonActionHandler;
  actionState?: ActionState;
};

export default function GriffonCard({ element, store, onAction, actionState }: Props) {
  return (
    <Card id={element.id}>
      <CardHeader>
        <CardTitle>{element.name}</CardTitle>
        {element.description ? <CardDescription>{element.description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {element.children?.map((child, index) => (
          <GriffonElementRenderer
            key={child.id ?? `${element.id ?? "card"}-${index}`}
            element={child}
            store={store}
            onAction={onAction}
            actionState={actionState}
          />
        ))}
      </CardContent>
    </Card>
  );
}
