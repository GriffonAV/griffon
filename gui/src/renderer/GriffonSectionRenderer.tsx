import type { GriffonActionHandler, GriffonSection, GriffonStore } from "@/components/types";
import type { ActionState } from "@/lib/griffonStore";
import GriffonElementRenderer from "@/renderer/GriffonElementRenderer";

interface GriffonSectionRendererProps {
  section: GriffonSection;
  store?: GriffonStore;
  onAction?: GriffonActionHandler;
  actionState?: ActionState;
}

export default function GriffonSectionRenderer({
  section,
  store = {},
  onAction,
  actionState,
}: GriffonSectionRendererProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-row items-center py-2">
        <span className="font-bold text-2xl">
          {section.id.charAt(0).toUpperCase() + section.id.slice(1).replace(/_/g, " ")}
        </span>
      </div>
      {section.contents?.map((element) => (
        <GriffonElementRenderer
          key={element.id}
          element={element}
          store={store}
          onAction={onAction}
          actionState={actionState}
        />
      ))}
    </div>
  );
}
