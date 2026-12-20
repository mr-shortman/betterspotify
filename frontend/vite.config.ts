import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The PWA plugin (vite-plugin-pwa) is added by the PWA task.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Dev: Vite on :5173 proxies the API to the backend on :8000, so cookies stay same-origin.
    proxy: { "/api": { target: "http://localhost:8000", changeOrigin: false } },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
