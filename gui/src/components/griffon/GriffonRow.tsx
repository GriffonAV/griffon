import type { GriffonActionHandler, GriffonStore, RowElement } from "@/components/types";
import { alignItemsClass, gapClass, justifyClass } from "@/components/utils";
import type { ActionState } from "@/lib/griffonStore";
import GriffonElementRenderer from "@/renderer/GriffonElementRenderer";

type Props = {
  element: RowElement;
  store?: GriffonStore;
  onAction?: GriffonActionHandler;
  actionState?: ActionState;
};

export default function GriffonRow({ element, store, onAction, actionState }: Props) {
  return (
    <div
      id={element.id}
      className={[
        "flex flex-row",
        gapClass(element.gap),
        alignItemsClass(element.align),
        justifyClass(element.justify),
        element.wrap ? "flex-wrap" : "flex-nowrap",
      ].join(" ")}
    >
      {element.children?.map((child, index) => (
        <GriffonElementRenderer
          key={child.id ?? `${element.id ?? "row"}-${index}`}
          element={child}
          store={store}
          onAction={onAction}
          actionState={actionState}
        />
      ))}
    </div>
  );
}
