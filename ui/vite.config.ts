import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// For `npm run dev`: start the control plane with SHELLFIEND_DEV_ORIGIN=http://localhost:5173 and open
// http://localhost:5173/#token=<session token>. The API checks Host, so the proxy presents the control plane's own.
const controlPlane = `127.0.0.1:${process.env.SHELLFIEND_PORT || 8666}`;

export default defineConfig({
  plugins: [react()],
  // Two pages: the cockpit, and the page in a frame that shows what an associative memory store holds.
  // noVNC (the live view of an application) needs a browser that can wait at the top of a module.
  build: { target: "es2022", outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 1200, rollupOptions: { input: { main: "index.html", memory_visualizer: "memory-visualizer.html" } } },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: `http://${controlPlane}`, ws: true, changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (request) => request.setHeader("origin", "http://localhost:5173"));
          proxy.on("proxyReqWs", (request) => request.setHeader("origin", "http://localhost:5173"));
        },
      },
    },
  },
});
