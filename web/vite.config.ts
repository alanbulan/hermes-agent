import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

const NODE_MODULES = "/node_modules/";
const REACT_VENDOR_SEGMENTS = [
  `${NODE_MODULES}react/`,
  `${NODE_MODULES}react-dom/`,
  `${NODE_MODULES}scheduler/`,
];
const ROUTER_VENDOR_SEGMENTS = [
  `${NODE_MODULES}@remix-run/router/`,
  `${NODE_MODULES}react-router/`,
  `${NODE_MODULES}react-router-dom/`,
];

function includesAny(id: string, segments: string[]) {
  return segments.some((segment) => id.includes(segment));
}

function manualChunks(id: string) {
  if (!id.includes(NODE_MODULES)) {
    return undefined;
  }

  if (includesAny(id, REACT_VENDOR_SEGMENTS)) {
    return "react-vendor";
  }

  if (includesAny(id, ROUTER_VENDOR_SEGMENTS)) {
    return "router-vendor";
  }

  return undefined;
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: "../hermes_cli/web_dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks,
      },
    },
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:9119",
    },
  },
});
