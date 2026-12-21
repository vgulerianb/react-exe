/**
 * Vite integration helper.
 *
 * react-exe itself needs no bundler config since 1.0.18 (the old
 * `define: { "process.env": {} }` workaround for issue #1,
 * "process is not defined", is obsolete — no `process` reference
 * remains in the shipped bundle). This helper exists for the two
 * cases that still bite in Vite apps:
 *
 * 1. Artifact/host dependencies that reference `process.env` or
 *    `global` at module scope (common in CJS-era packages pulled in
 *    via `config.dependencies`). Vite does not define either.
 * 2. Pre-bundling: excluding react-exe from optimizeDeps avoids a
 *    stale pre-bundle when upgrading across the 1.2/1.3 API additions.
 *
 * Usage:
 *   import { reactExeVite } from "react-exe";
 *   export default defineConfig({ plugins: [react(), reactExeVite()] });
 */
export interface ReactExeVitePlugin {
  name: "react-exe";
  config: () => {
    define: Record<string, string>;
    optimizeDeps: { exclude: string[] };
  };
}

export const reactExeVite = (): ReactExeVitePlugin => ({
  name: "react-exe",
  config: () => ({
    define: {
      "process.env": "{}",
      global: "globalThis",
    },
    optimizeDeps: { exclude: ["react-exe"] },
  }),
});
