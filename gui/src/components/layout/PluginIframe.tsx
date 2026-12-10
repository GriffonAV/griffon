import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { error } from "@tauri-apps/plugin-log";
import type { Plugin } from "@/bindings/PluginContext";

interface PluginIframeProps {
  plugin: Pick<Plugin, "file_name" | "display_name">;
}

export default function PluginIframe({ plugin }: PluginIframeProps) {
  const [url, setUrl] = useState("");
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let disposed = false;
    const preview = invoke<string>("open_plugin_ui", { name: plugin.file_name });

    void preview
      .then((id) => {
        if (!disposed) setUrl(`${convertFileSrc(id, "pluginui")}/index.html`);
      })
      .catch((cause) => {
        if (!disposed) setLoadError(String(cause));
      });

    return () => {
      disposed = true;
      void preview.then(
        (id) =>
          invoke("close_plugin_ui", { id }).catch((cause) => {
            void error(`Could not close the plugin UI: ${cause}`);
          }),
        () => undefined
      );
    };
  }, [plugin.file_name]);

  if (loadError) {
    return (
      <p className="p-6" role="alert">
        {loadError}
      </p>
    );
  }

  if (!url) {
    return (
      <p className="p-6" role="status">
        Loading extension interface…
      </p>
    );
  }

  return (
    <iframe
      className="min-w-0 flex-1 border-0 bg-white"
      title={plugin.display_name}
      sandbox="allow-scripts"
      src={url}
    />
  );
}
