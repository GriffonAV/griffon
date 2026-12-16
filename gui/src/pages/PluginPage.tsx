import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { usePlugins } from "@/bindings/PluginContext";
import GriffonSectionRenderer from "@/renderer/GriffonSectionRenderer";
import type { GriffonSection } from "@/components/types";
import { useGriffonStore } from "@/hooks/useGriffonStore";
import { usePluginLifecycle } from "@/hooks/usePluginLifecycle";
import type { LifecycleState } from "@/lib/pluginLifecycle";
import type { ActionState } from "@/lib/griffonStore";
import { PageLayout } from "@/components/layout/PageLayout";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

type LifecycleNoticeProps = {
  state: LifecycleState;
  actionState: ActionState;
  onRetry: () => void;
};

function LifecycleNotice({ state, actionState, onRetry }: LifecycleNoticeProps) {
  const isLoading = state.phase === "idle" || state.phase === "mounting";
  const isStale = state.phase === "stale";
  const error = actionState.error ?? state.error;

  if (!isLoading && !isStale && !error) return null;

  const lastUpdated = state.lastSuccessAt
    ? new Date(state.lastSuccessAt).toLocaleTimeString()
    : null;
  const title = isLoading
    ? "Loading extension state"
    : isStale
      ? "Extension data may be stale"
      : "Extension operation failed";
  const description = isLoading
    ? "Griffon is reading the current state from the extension."
    : (error?.message ?? "The latest extension refresh did not complete.");

  return (
    <Alert
      variant={!isStale && error ? "destructive" : "default"}
      className={isStale ? "border-amber-500/40 bg-amber-500/10" : undefined}
    >
      {isLoading ? <Loader2 className="animate-spin" /> : <AlertCircle />}
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{description}</p>
        {lastUpdated && !isLoading ? <p>Last successful update: {lastUpdated}</p> : null}
        {!isLoading ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={actionState.isBusy}
            onClick={onRetry}
          >
            <RefreshCw />
            Retry now
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

export default function PluginPage() {
  const { name } = useParams();
  const { plugins, currentPlugin, loadPlugin, isPluginLoading } = usePlugins();
  const requestedPlugin = plugins.find((plugin) => plugin.file_name === name);
  const activeManifest =
    requestedPlugin?.status === "healthy" &&
    currentPlugin !== null &&
    currentPlugin.file_name === name
      ? currentPlugin.manifest
      : null;
  const { store, handleAction, actionState, clearActionError } = useGriffonStore(activeManifest);
  const {
    state: lifecycleState,
    refresh,
    runPageAction,
  } = usePluginLifecycle(activeManifest?.lifecycle, handleAction);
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

  if (isPluginLoading || !currentPlugin || currentPlugin.file_name !== name || !activeManifest) {
    return <div>Loading extension...</div>;
  }

  const manifest = activeManifest;
  const retryLifecycle = () => {
    clearActionError();
    void refresh();
  };

  return (
    <PageLayout
      mode="tabs"
      title={currentPlugin.display_name}
      navigation
      tabs={manifest.plugin.tabs}
    >
      {manifest.plugin.tabs.map((tab) => {
        const tabSections = manifest.ui?.sections?.filter((section) => section.tab === tab) ?? [];

        return (
          <div className="flex h-full w-full flex-col gap-4" key={tab}>
            {manifest.lifecycle ? (
              <div className="mx-5">
                <LifecycleNotice
                  state={lifecycleState}
                  actionState={actionState}
                  onRetry={retryLifecycle}
                />
              </div>
            ) : null}

            {tabSections.map((section, index) => (
              <div key={section.id} className="mx-5">
                <GriffonSectionRenderer
                  section={section as GriffonSection}
                  store={store}
                  onAction={runPageAction}
                  actionState={actionState}
                />
                {index < tabSections.length - 1 && <hr className="my-4 border-border" />}
              </div>
            ))}
          </div>
        );
      })}
    </PageLayout>
  );
}
