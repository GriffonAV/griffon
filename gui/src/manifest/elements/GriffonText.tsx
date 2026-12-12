import { textAlignClass, textVariantClass, toneTextClass } from "@/manifest/elements/styles";
import type { TextElement } from "@/manifest/types";
import { resolveTemplate } from "@/lib/utils";

interface GriffonTextProps {
  element: TextElement;
  store?: Record<string, unknown>;
}


export default function GriffonText({
  element,
  store = {},
}: GriffonTextProps) {
  const content =
    typeof element.name === "string"
      ? resolveTemplate(element.name, { store })
      : element.name ?? "";

  return (
    <div>
      {content &&
        <div
          className={[
            textVariantClass(element.variant),
            toneTextClass(element.tone),
            textAlignClass(element.align),
          ].join(" ")}
        >
          {content}
        </div>
      }
    </div>
  );
}