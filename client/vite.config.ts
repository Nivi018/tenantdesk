import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const { API_PORT = "3107", BETTER_AUTH_URL = "http://127.0.0.1:5187" } = loadEnv(mode, root, ["API_", "BETTER_AUTH_URL"]);
  return {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    server: {
      host: "127.0.0.1",
      port: Number(new URL(BETTER_AUTH_URL).port || 5187),
      strictPort: true,
      proxy: { "/api": `http://127.0.0.1:${API_PORT}` },
    },
  };
});
