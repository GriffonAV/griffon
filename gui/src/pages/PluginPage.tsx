import { useEffect, useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { usePlugins } from "@/bindings/PluginContext";
import GriffonSectionRenderer from "@/manifest/renderer/GriffonSectionRenderer";
import type { GriffonSection } from "@/manifest/types";
import { useGriffonStore } from "@/manifest/engine/useGriffonStore";
import { PageLayout } from "@/components/layout/PageLayout";
import { Button } from "@/components/ui/button";
import ManifestIssues from "@/manifest/renderer/ManifestIssues";
import { prepareManifest } from "@/manifest/engine/griffonManifestV2";
import { GriffonRuntimeContext } from "@/manifest/renderer/griffonRuntime";

export default function PluginPage() {
  const { name } = useParams();
  const { plugins, currentPlugin, loadPlugin, pluginListStatus, pluginLoad, refreshPlugins } = usePlugins();
  const requestedPlugin = plugins.find((plugin) => plugin.file_name === name);
  const activePlugin = currentPlugin && currentPlugin === requestedPlugin ? currentPlugin : null;
  const routeLoad = pluginLoad && pluginLoad.name === name && pluginLoad.uuid === requestedPlugin?.uuid
    ? pluginLoad
    : null;
  const rawManifest = activePlugin?.manifest ?? null;
  const prepared = useMemo(
    () => (rawManifest ? prepareManifest(rawManifest) : null),
    [rawManifest]
  );
  const expandedManifest = prepared?.manifest ?? null;
  const manifestIssues = prepared?.issues ?? [];
  const { store, handleAction, setBoundValue } = useGriffonStore(expandedManifest);
  const runtime = { store, onAction: handleAction, setBoundValue };

  useEffect(() => {
    if (
      name &&
      requestedPlugin?.status === "healthy" &&
      !rawManifest &&
      routeLoad?.status !== "loading" &&
      routeLoad?.status !== "error"
    ) {
      void loadPlugin(name);
    }
  }, [name, requestedPlugin?.status, rawManifest, routeLoad?.status, loadPlugin]);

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

  const listUnavailable = !requestedPlugin && pluginListStatus === "error";
  const notFound = !requestedPlugin && pluginListStatus === "ready";
  const loadError = routeLoad?.status === "error" ? routeLoad.message : null;

  if (notFound || listUnavailable || loadError) {
    return (
      <PageLayout title={requestedPlugin?.display_name ?? "Extension"}>
        <div className="m-5 rounded-md border border-border bg-muted/30 p-6">
          <div role="alert">
            <h2 className="text-lg font-semibold">
              {notFound ? "Extension not found" : "Could not load extension"}
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {notFound
                ? `No installed extension matches “${name}”.`
                : loadError ?? "Could not read the list of installed extensions."}
            </p>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {!notFound && (
              <Button onClick={() => {
                if (listUnavailable) void refreshPlugins();
                else if (name) void loadPlugin(name);
              }}>
                Retry
              </Button>
            )}
            <Button asChild variant="outline">
              <Link to="/">Back to overview</Link>
            </Button>
          </div>
        </div>
      </PageLayout>
    );
  }

  if (!activePlugin?.manifest) {
    return <div>Loading extension...</div>;
  }

  const manifest = expandedManifest;

  return (
    <GriffonRuntimeContext.Provider value={runtime}>
    <PageLayout mode="tabs" title={activePlugin.display_name} navigation tabs={manifest?.plugin.tabs}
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
