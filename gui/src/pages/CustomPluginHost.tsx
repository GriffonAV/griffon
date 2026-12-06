import { useLayoutEffect, useMemo, useState } from "react";
import { useMatch } from "react-router-dom";
import { usePlugins, type Plugin } from "@/bindings/PluginContext";
import CustomPluginPage from "./CustomPluginPage";
import { ManifestPluginPage } from "./PluginPage";

/** Match an installed plugin to its iframe across route changes. */
function frameKey(plugin: Plugin) {
  return `${plugin.file_name}:${plugin.uuid}`;
}

/** Keep visited custom interfaces mounted and show the one selected by the route. */
export default function CustomPluginHost() {
  const name: string | undefined = useMatch("/plugin/:name")?.params.name;
  const { currentPlugin, isPluginLoading, plugins } = usePlugins();
  const [visited, setVisited] = useState<string[]>([]);
  
  const available = useMemo(() => new Map(plugins
    .filter((plugin) => plugin.manifest?.plugin.custom_ui && plugin.status !== "disabled")
    .map((plugin) => [frameKey(plugin), plugin])), [plugins]);
  
  const activeKey: string | undefined =
    !isPluginLoading
    && currentPlugin?.file_name === name
    && currentPlugin?.manifest?.plugin.custom_ui
    ? frameKey(currentPlugin) : undefined;

  useLayoutEffect(() => {
    setVisited((previous) => {
      const next = previous.filter((key) => available.has(key));
      if (activeKey && available.has(activeKey) && !next.includes(activeKey)) {
        next.push(activeKey);
      }
      return next.length === previous.length && next.every((key, index) => key === previous[index])
        ? previous
        : next;
    });
  }, [activeKey, available]);

  // Keep the first-visit DOM order so changes to the plugin list never move an iframe.
  return visited.map((key) => {
    const plugin = available.get(key);
    const manifest = plugin?.manifest;
    const active = key === activeKey;
    if (!plugin || !manifest) return null;

    return (
      <div key={key} className={active ? "flex min-w-0 flex-1" : "hidden"}>
        <CustomPluginPage
          plugin={plugin}
          active={active}
          fallback={active && manifest.ui?.sections.length
            ? <ManifestPluginPage title={plugin.display_name} manifest={manifest} />
            : undefined}
        />
      </div>
    );
  });
}
