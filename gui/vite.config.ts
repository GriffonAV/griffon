import path from "path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";
import { pluginCustomUi } from "./plugin-custom-ui";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), pluginCustomUi(path.resolve(__dirname, "../.config/griffon"))],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    // Permit the frontend to import the shared iframe SDK source during development.
    fs: {
      allow: [searchForWorkspaceRoot(__dirname), path.resolve(__dirname, "../shared/iframe_sdk")],
    },
  },
});
