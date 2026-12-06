import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { callPluginByUuid, type Plugin } from "@/bindings/PluginContext";
import { attachIframe, defineHandler } from "../../../shared/iframe_sdk/gui";

type FrameState = { src: string } | { error: string };

/**
 * Check that a daemon method receives a plain object or no payload.
 *
 * @param value - Structured-cloned iframe payload.
 *
 * @returns Whether the payload can be forwarded.
 */
function isPluginPayload(value: unknown): value is Record<string, unknown> | undefined {
  return value === undefined || (
    typeof value === "object" && value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Open a native desktop picker for the requested target kind.
 *
 * @param kind - Whether to select files or folders.
 *
 * @returns Selected local paths, or an empty array after cancellation.
 */
const pickPaths = defineHandler(
  (value): value is "files" | "folders" => value === "files" || value === "folders",
  async (kind) => (await open({ multiple: true, directory: kind === "folders" })) ?? [],
);

/**
 * Resolve the installed frontend and attach its manifest-approved handlers.
 *
 * @param props - Plugin, route visibility, and optional manifest fallback.
 *
 * @returns The iframe, loading state, or fallback.
 */
export default function CustomPluginPage({ plugin, active, fallback }: { plugin: Plugin; active: boolean; fallback?: ReactNode }) {
  const [frame, setFrame] = useState<FrameState>();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const { file_name: name, uuid, display_name: title } = plugin;
  const methods = (plugin.manifest?.plugin.custom_ui_methods ?? [])
    .filter((method) => /^[\w.-]+$/.test(method))
    .join(",");
  const resolved = frame !== undefined && "src" in frame;

  useEffect(() => {
    if (!active || resolved) return;
    let subscribed = true;
    void invoke<string>("get_plugin_custom_ui", { name }).then(
      (src) => { if (subscribed) setFrame({ src }); },
      (error: unknown) => { if (subscribed) setFrame({ error: String(error) }); },
    );
    return () => { subscribed = false; };
  }, [active, name, resolved]);

  // Attach before the embedded app can connect and close the port on unmount.
  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    const handlers = Object.fromEntries((methods ? methods.split(",") : [])
      .map((method) => [
        method,
        // The reserved picker method stays in the GUI. Other methods target this plugin's UUID.
        method === "griffon.pickPaths" ? pickPaths : defineHandler(isPluginPayload, (params) => {
          const args = params === undefined ? [] : [JSON.stringify(params)];
          return callPluginByUuid(uuid, method, args);
        }),
      ]));
    const bridge = attachIframe(iframe, handlers);
    return () => bridge.close();
  }, [frame, methods, uuid]);

  if (frame && "error" in frame && fallback) {
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="mx-4 mt-2 text-sm text-muted-foreground" role="status">
          {frame.error} Showing the manifest interface.
        </p>
        {fallback}
      </div>
    );
  }

  if (!frame || "error" in frame) {
    return (
      <div className="m-2 flex-1 p-4" role={frame ? "alert" : "status"}>
        {frame ? frame.error : "Loading extension interface…"}
      </div>
    );
  }

  return (
    <iframe
      key={methods}
      ref={iframeRef}
      src={frame.src}
      title={title}
      className="m-2 min-w-0 flex-1 rounded-md border-0"
    />
  );
}
