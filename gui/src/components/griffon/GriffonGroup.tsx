import type { GriffonActionHandler, GriffonStore, GroupElement } from "@/components/types";
import { gapClass } from "@/components/utils";
import type { ActionState } from "@/lib/griffonStore";
import GriffonElementRenderer from "@/renderer/GriffonElementRenderer";

type Props = {
  element: GroupElement;
  store?: GriffonStore;
  onAction?: GriffonActionHandler;
  actionState?: ActionState;
};

export default function GriffonGroup({ element, store, onAction, actionState }: Props) {
  return (
    <div id={element.id} className={["flex flex-col", gapClass(element.gap)].join(" ")}>
      {element.title ? (
        <div className="text-lg font-semibold tracking-tight">{element.title}</div>
      ) : null}

      {element.description ? (
        <div className="text-sm text-muted-foreground">{element.description}</div>
      ) : null}

      {element.children?.map((child, index) => (
        <GriffonElementRenderer
          key={child.id ?? `${element.id ?? "group"}-${index}`}
          element={child}
          store={store}
          onAction={onAction}
          actionState={actionState}
        />
      ))}
    </div>
  );
}
