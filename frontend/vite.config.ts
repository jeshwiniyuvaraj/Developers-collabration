import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL("..", import.meta.url)), "");
  return {
    server: {
      host: "localhost",
      port: 5173,
      strictPort: true,
      headers: {
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
      },
      proxy: { "/api": `http://127.0.0.1:${env.PORT || 5000}` },
    },
  };
});
