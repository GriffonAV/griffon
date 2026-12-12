import GriffonElementRenderer from "@/manifest/renderer/GriffonElementRenderer";
import type { GriffonElement } from "@/manifest/types";

interface GriffonSectionRendererProps {
  section: {
    id: string;
    title?: string;
    contents: GriffonElement[];
  };
  store?: Record<string, unknown>;
  onAction?: (action: string, event?: unknown) => unknown;
}

export default function GriffonSectionRenderer({
  section,
  store = {},
  onAction,
}: GriffonSectionRendererProps) {
  // console.log("Rendering GriffonSectionRenderer for section:", section.id);
  // console.log("Section contents:", section.contents);
  const heading =
    section.title ?? section.id.charAt(0).toUpperCase() + section.id.slice(1).replace(/_/g, " ");

  return (
    <div className="flex flex-col gap-4">
      {heading && (
        <div className="flex flex-row items-center py-2">
          <span className="font-bold text-2xl">{heading}</span>
        </div>
      )}
      {section.contents?.map((element) => (
        <GriffonElementRenderer
          key={element.id}
          element={element}
          store={store}
          onAction={onAction}
        />
      ))}
    </div>
  );
}