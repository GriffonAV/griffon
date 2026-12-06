import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { Plugin } from "vite";

const PREFIX = "/_griffon/plugin-ui/";
const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

/**
 * Resolve a development asset within the canonical plugin build directory.
 *
 * @param pluginDirectory - Directory containing local plugin builds.
 *
 * @param urlPath - Relative request path including the plugin stem.
 *
 * @returns Canonical file path when the asset is inside the build.
 */
async function findAsset(pluginDirectory: string, urlPath: string) {
  const [stem, ...parts] = decodeURIComponent(urlPath).split("/");
  if (!/^libgriffon_[a-zA-Z0-9_-]+$/.test(stem) || !parts.length ||
    parts.some((part) => !part || part.startsWith(".") || part.includes("\\"))) {
    return;
  }

  const root = path.join(await realpath(pluginDirectory), `${stem}_custom_ui`);
  if (await realpath(root) !== root) return;

  const asset = await realpath(path.join(root, ...parts));
  if (asset.startsWith(root + path.sep) && (await stat(asset)).isFile()) {
    return asset;
  }
}

/**
 * Install the Vite middleware for same-origin plugin assets.
 *
 * @param pluginDirectory - Directory containing staged plugin builds.
 *
 * @returns A Vite plugin.
 */
export function pluginCustomUi(pluginDirectory: string): Plugin {
  return {
    name: "griffon-plugin-custom-ui",
    /**
     * Register the plugin asset middleware before the SPA fallback.
     *
     * @param server - Vite development server.
     */
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const urlPath = request.url?.split("?")[0];
        if (!urlPath?.startsWith(PREFIX)) {
          next();
          return;
        }

        response.setHeader("Cache-Control", "no-store");
        response.setHeader("X-Content-Type-Options", "nosniff");
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.statusCode = 405;
          response.end("Method not allowed");
          return;
        }

        void (async () => {
          try {
            const asset = await findAsset(pluginDirectory, urlPath.slice(PREFIX.length));
            if (asset) {
              const content = request.method === "HEAD" ? undefined : await readFile(asset);
              response.setHeader("Content-Type", contentTypes[path.extname(asset)] ?? "application/octet-stream");
              response.end(content);
              return;
            }
          } catch {
            // Missing or malformed asset paths use the same response.
          }
          response.statusCode = 404;
          response.end("Custom UI asset not found");
        })();
      });
    },
  };
}
