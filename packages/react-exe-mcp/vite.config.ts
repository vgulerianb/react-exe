import { defineConfig } from "vite";

export default defineConfig({
  build: {
    ssr: "src/index.ts",
    outDir: "dist",
    target: "node20",
    rollupOptions: {
      external: [
        "@modelcontextprotocol/ext-apps/server",
        "@modelcontextprotocol/server",
        "@modelcontextprotocol/server/stdio",
        "zod",
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
      ],
      output: { entryFileNames: "index.js" },
    },
  },
});
