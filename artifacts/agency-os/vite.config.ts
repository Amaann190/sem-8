import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

const port = Number(process.env.PORT ?? 5173);
const basePath = process.env.BASE_PATH ?? "/";

export default defineConfig({
  base: basePath,
  plugins: [
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
    dedupe: ["react", "react-dom"],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
    // ExcelJS (about 0.9 MB) is the one big chunk left; it is imported dynamically and loads only on export.
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        // Big vendor groups get their own long-cached chunks. Each is only requested by the pages that import it
        // (charts, rich-text editor and drag-and-drop never load on the sign-in screen).
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          const m = id.match(/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/);
          const pkg = m?.[1] ?? "";
          if (/^(react|react-dom|scheduler|wouter|regexparam|mitt|clsx|tailwind-merge|class-variance-authority|sonner|lucide-react)$/.test(pkg)) return "vendor-react";
          if (pkg === "@tanstack/react-query" || pkg === "@tanstack/query-core") return "vendor-query";
          if (/^(recharts|recharts-scale|victory-vendor|react-smooth|d3-.*|internmap|decimal\.js-light|fast-equals)$/.test(pkg)) return "vendor-charts";
          if (/^(@tiptap\/.*|prosemirror-.*|linkifyjs|orderedmap|rope-sequence|w3c-keyname|crelt|markdown-it|entities|mdurl|uc\.micro|linkify-it|punycode\.js)$/.test(pkg)) return "vendor-editor";
          if (/^@dnd-kit\/.*$/.test(pkg)) return "vendor-dnd";
          if (pkg === "date-fns") return "vendor-date";
          if (/^(@base-ui\/.*|@floating-ui\/.*|tabbable)$/.test(pkg)) return "vendor-ui";
          return undefined;
        },
      },
    },
  },
  server: {
    port,
    strictPort: true,
    host: "0.0.0.0",
    allowedHosts: true,
    fs: {
      strict: true,
    },
    proxy: {
      "/api": {
        target: process.env.API_SERVER_URL || "http://localhost:8080",
        changeOrigin: true,
      },
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
