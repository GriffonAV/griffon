import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { GriffonActionHandler, GriffonStore, TabsElement } from "@/components/types";
import type { ActionState } from "@/lib/griffonStore";
import GriffonElementRenderer from "@/renderer/GriffonElementRenderer";

type Props = {
  element: TabsElement;
  store?: GriffonStore;
  onAction?: GriffonActionHandler;
  actionState?: ActionState;
};

export default function GriffonTabs({ element, store, onAction, actionState }: Props) {
  const defaultTab = element.tabs?.[0]?.value;

  return (
    <div id={element.id} className="flex flex-col gap-4">
      <Tabs
        value={element.bind ? element.value : undefined}
        defaultValue={element.bind ? undefined : (element.value ?? defaultTab)}
        onValueChange={(value) => {
          if (element.action && onAction) {
            void onAction(element.action, {
              ...element,
              value,
            });
          }
        }}
      >
        <TabsList className="w-full flex flex-wrap">
          {element.tabs?.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value} disabled={element.disabled}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>

        {element.tabs?.map((tab) => (
          <TabsContent key={tab.value} value={tab.value} className="space-y-4">
            {tab.children?.map((child, index) => (
              <GriffonElementRenderer
                key={child.id ?? `${tab.value}-${index}`}
                element={child}
                store={store}
                onAction={onAction}
                actionState={actionState}
              />
            ))}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
