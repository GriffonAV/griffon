import { useEffect } from "react";
import { useParams } from "react-router-dom";
import { usePlugins, type PluginManifest } from "@/bindings/PluginContext";
import GriffonSectionRenderer from "@/renderer/GriffonSectionRenderer";
import type { GriffonSection } from "@/components/types";
import { useGriffonStore } from "@/hooks/useGriffonStore";
import { PageLayout } from "@/components/layout/PageLayout";

/**
 * Load the plugin named by the route and choose its frontend.
 *
 * @returns The manifest renderer or a loading state. CustomPluginHost owns the iframe.
 */
export default function PluginPage() {
  const { name } = useParams();
  const { currentPlugin, loadPlugin, isPluginLoading } = usePlugins();

  useEffect(() => {
    if (name) {
      loadPlugin(name);
    }
  }, [name, loadPlugin]);
  if (isPluginLoading || currentPlugin?.file_name !== name || !currentPlugin?.manifest) {
    return <div>Loading extension...</div>;
  }

  const manifest = currentPlugin.manifest;
  if (manifest.plugin.custom_ui) {
    return currentPlugin.status === "disabled" ? <div>Extension is disabled.</div> : null;
  }

  return <ManifestPluginPage key={currentPlugin.uuid} title={currentPlugin.display_name} manifest={manifest} />;
}

/**
 * Render manifest sections with the plugin store and action handlers.
 *
 * @param props - Plugin title and manifest.
 *
 * @returns The manifest-driven tab layout.
 */
export function ManifestPluginPage({ title, manifest }: { title: string; manifest: PluginManifest }) {
  const { store, handleAction } = useGriffonStore(manifest);

  return (
    <PageLayout mode="tabs" title={title} navigation tabs={manifest.plugin.tabs}
    >

      {manifest.plugin.tabs.map((tab) => {
        const tabSections =
          manifest.ui?.sections?.filter(
            (section) => section.tab === tab
          ) ?? [];

        return (
          <div className="flex flex-col h-full w-full gap-4" key={tab}>
            {tabSections.map((section, index) => (
              <div key={section.id} className="mx-5">
                <GriffonSectionRenderer
                  section={section as GriffonSection}
                  store={store}
                  onAction={handleAction}
                />
                {index < tabSections.length - 1 && (
                  <hr className="my-4 border-border" />
                )}
              </div>
            ))}
          </div>
        );
      })}
    </PageLayout>
  );
}
