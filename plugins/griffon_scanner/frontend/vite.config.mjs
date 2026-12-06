import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";

export default {
    base: "./",
    plugins: [react()],
    server: {
        fs: {
            allow: [
                fileURLToPath(new URL(".", import.meta.url)),
                fileURLToPath(new URL("../../../shared/iframe_sdk", import.meta.url)),
            ],
        },
    },
};
