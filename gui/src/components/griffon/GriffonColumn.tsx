import type { ColumnElement, GriffonActionHandler, GriffonStore } from "../types";
import { alignItemsClass, gapClass, justifyClass } from "../utils";
import type { ActionState } from "@/lib/griffonStore";
import GriffonElementRenderer from "@/renderer/GriffonElementRenderer";

type Props = {
  element: ColumnElement;
  store?: GriffonStore;
  onAction?: GriffonActionHandler;
  actionState?: ActionState;
};

export default function GriffonColumn({ element, store, onAction, actionState }: Props) {
  return (
    <div
      id={element.id}
      className={[
        "flex flex-col",
        gapClass(element.gap),
        alignItemsClass(element.align),
        justifyClass(element.justify),
      ].join(" ")}
    >
      {element.children?.map((child, index) => (
        <GriffonElementRenderer
          key={child.id ?? `${element.id ?? "column"}-${index}`}
          element={child}
          store={store}
          onAction={onAction}
          actionState={actionState}
        />
      ))}
    </div>
  );
}
