import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { reactExeVite } from "react-exe";

// react-exe needs no config by itself (the pre-1.0.18
// `define: { "process.env": {} }` workaround for "process is not
// defined" is obsolete). reactExeVite() adds process.env/global
// shims for CJS-era deps you pass via config.dependencies, and
// excludes react-exe from optimizeDeps pre-bundling.
export default defineConfig({
  plugins: [react(), reactExeVite()],
});
