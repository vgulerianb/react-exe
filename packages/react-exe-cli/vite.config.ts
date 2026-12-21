import { defineConfig } from "vite";
export default defineConfig({
  build: {
    ssr: "src/cli.ts",
    outDir: "dist",
    target: "node18",
    rollupOptions: {
      external: ["react", "react-dom", "react-dom/client", "react/jsx-runtime"],
      output: { entryFileNames: "cli.js", banner: "#!/usr/bin/env node" },
    },
  },
});
