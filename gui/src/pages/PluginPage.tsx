import { useEffect, useMemo, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { usePlugins } from "@/bindings/PluginContext";
import GriffonSectionRenderer from "@/manifest/renderer/GriffonSectionRenderer";
import type { GriffonSection } from "@/manifest/types";
import { useGriffonStore } from "@/manifest/engine/useGriffonStore";
import { PageLayout } from "@/components/layout/PageLayout";
import { Button } from "@/components/ui/button";
import ManifestIssues from "@/manifest/renderer/ManifestIssues";
import { expandCallShorthands, validateManifest } from "@/manifest/engine/griffonManifest";
import { GriffonRuntimeContext } from "@/manifest/renderer/griffonRuntime";

export default function PluginPage() {
  const { name } = useParams();
  const { plugins, currentPlugin, loadPlugin, isPluginLoading } = usePlugins();
  const rawManifest = currentPlugin?.manifest ?? null;
  const expandedManifest = useMemo(
    () => (rawManifest ? expandCallShorthands(rawManifest) : null),
    [rawManifest]
  );
  const manifestIssues = useMemo(
    () => (rawManifest ? validateManifest(rawManifest) : []),
    [rawManifest]
  );
  const { store, handleAction, setBoundValue } = useGriffonStore(expandedManifest);
  const runtime = { store, onAction: handleAction, setBoundValue };
  const requestedPlugin = plugins.find((plugin) => plugin.file_name === name);
  const lastLoadAttempt = useRef<string | null>(null);

  useEffect(() => {
    const loadAttempt = `${name}:${requestedPlugin?.status}`;

    if (
      name &&
      requestedPlugin?.status === "healthy" &&
      !isPluginLoading &&
      currentPlugin?.file_name !== name &&
      lastLoadAttempt.current !== loadAttempt
    ) {
      lastLoadAttempt.current = loadAttempt;
      loadPlugin(name);
    }
  }, [name, requestedPlugin?.status, currentPlugin?.file_name, isPluginLoading, loadPlugin]);


  if (requestedPlugin && requestedPlugin.status !== "healthy") {
    return (
      <PageLayout title={requestedPlugin.display_name}>
        <div className="m-5 rounded-md border border-border bg-muted/30 p-6">
          <h2 className="text-lg font-semibold">Extension unavailable</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Enable this extension before opening or using it.
          </p>
          <Button asChild className="mt-4">
            <Link to="/settings">Open extension settings</Link>
          </Button>
        </div>
      </PageLayout>
    );
  }

  if (isPluginLoading || !currentPlugin || currentPlugin.file_name !== name) {
    return <div>Loading extension...</div>;
  }

  const manifest = expandedManifest;

  return (
    <GriffonRuntimeContext.Provider value={runtime}>
    <PageLayout mode="tabs" title={currentPlugin.display_name} navigation tabs={manifest?.plugin.tabs}
    >

      {manifest?.plugin?.tabs?.map((tab) => {
        const tabSections =
          manifest.ui?.sections?.filter(
            (section) => section.tab === tab
          ) ?? [];

        return (
          <div className="flex flex-col h-full w-full gap-4" key={tab}>
            {manifestIssues.length > 0 && (
              <div className="mx-5">
                <ManifestIssues issues={manifestIssues} />
              </div>
            )}
            {tabSections.map((section, index) => (
              <div key={section.id} className="@3xl/page:mx-5">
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
    </GriffonRuntimeContext.Provider>
  );
}
