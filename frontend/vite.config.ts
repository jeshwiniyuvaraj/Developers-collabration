import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ command, mode }) => {
  // The root .env also configures Express. Read it only for the development proxy,
  // so NODE_ENV=development cannot change the production frontend build.
  const apiPort =
    command === "serve"
      ? loadEnv(mode, fileURLToPath(new URL("..", import.meta.url)), "PORT")
          .PORT
      : undefined;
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
      proxy: {
        "/api": `http://127.0.0.1:${apiPort || 5000}`,
        "/socket.io": {
          target: `http://127.0.0.1:${apiPort || 5000}`,
          ws: true,
        },
      },
    },
  };
});
