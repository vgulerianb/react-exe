# Changelog

## 1.3.0 (Unreleased) — "Export + Validator"

### Added

- CLI (`@slaps/react-exe-cli`, `packages/react-exe-cli`): `react-exe validate` (capability manifest + library policy, `--json`, CI exit codes), `react-exe export -o out.html`, `react-exe doctor`; optional `react-exe.config.json`.
- Integrations: `reactExeVite()` Vite plugin helper (process.env/global shims for CJS-era deps; react-exe itself needs no config since 1.0.18) plus Vite/Next.js/MDX examples under `examples/`.

- `exportToHtml(code, options)`: static single-file HTML export. The artifact is compiled at export time and embedded with a tiny module runtime under a deny-by-default CSP. Default mode loads React/libraries from esm.sh; pass `runtimeScripts` (+ `externalGlobals`) for a fully offline file. Export throws if the code reaches an undeclared network host.
- Capability manifest (`config.capabilities: { network, libraries }`): deny-by-default egress. Undeclared imports/network calls are blocked pre-flight (`kind: "security"`, not bypassable via "Continue Anyway"), and the sandbox iframe gets a CSP allowing only declared hosts. No manifest = previous behaviour unchanged. Also exported standalone: `validateArtifact()` and `buildCapabilityCsp()`.
- `config.streaming`: while code streams in, compile/import errors from partial code keep the last good artifact on screen (or `config.renderPlaceholder`); flipping `streaming` off surfaces a genuinely broken final artifact. Security and render-time errors are never suppressed.
- `CodeExecutorError.bypassable` flag distinguishing viewer-bypassable security-pattern matches from host-declared policy violations.
- Library pinning/allowlist (`config.libraryPolicy: { versions, allowlist, strict }`): pin CDN packages to host-chosen versions (pins win over artifact-written versions, apply to sub-paths), restrict which packages may load from the CDN, and with `strict: true` block unpinned libraries instead of auto-resolving latest. Works in `exportToHtml` and via `checkLibraryPolicy()` / `validateArtifact(..., { libraryPolicy })`. New validation issue kind: `unpinned-library`.
- Worker-based compile (`config.compileInWorker`, default `"auto"`): large artifacts compile in a Web Worker (pinned Sucrase from esm.sh) instead of blocking the host UI, with automatic main-thread fallback on any worker failure. Also exported as `compileProjectAsync()`.
- Release provenance: `publishConfig.provenance`, a staged GitHub release workflow draft (`.github/workflows/release.yml`, needs manual commit — see RELEASING.md), and a single-bump release process (1.1.0 → 1.3.0 for the whole stack).

## 1.2.0 (Unreleased) — "Contract"

### Added

- Host props forwarding: `<CodeExecutor props={{ data }} />` renders the artifact with those props; updates re-render without recompiling.
- `onReady` callback (top-level prop or `config.onReady`), fired once per successful run after mount.
- Auto-height + `onResize`: content size is measured and reported; the iframe/container follows content height (implied by `onResize`, or set `config.autoHeight`).
- Structured errors: `onError` now receives a `CodeExecutorError` with `kind: "compile" | "runtime" | "import" | "security"` (still an `Error`), plus a `config.renderError` error slot for custom error UI.
- `config.debounceMs` (default 300): code edits re-run after a pause in typing; first render stays immediate. Set `0` for the old behaviour.
- `config.preserveState`: function-component state survives code edits when hook order is stable; class/memo/element exports remount.

## 1.1.0

### Fixed

- CDN auto-resolve no longer hangs on "Loading dependencies from CDN..." in sandbox mode.
- React-based packages from the CDN (lucide-react, framer-motion, Radix, ...) now load and share your app's React instance, so hooks and context work.
- Multi-line imports, `import * as X from "pkg"` and default imports of CDN packages.
- `export default class ...`, `export default memo(...)` and anonymous default exports.
- Wildcard dependencies such as `"@/components/ui/*"` work again.
- Runtime errors inside the sandbox are shown instead of a blank preview.
- Toggling `enableTailwind` or `sandbox` no longer leaves a stale preview.
- The default security patterns no longer flag every `function()` expression.
- Previews no longer stay empty when the sandbox iframe loads before hydration (SSR).

### Changed

- Bundle size: 2.9 MB → 226 KB (644 KB → 54 KB gzipped). Babel was replaced by Sucrase, and compiles are about 15× faster.
- No bundler configuration is needed; remove `define: { "process.env": {} }` from your Vite config.
- React 19 is supported.
- In the sandbox, Tailwind loads in parallel with CDN packages, and CDN connections are opened early.
- `onError` is also called for compile, security-pattern and CDN errors.
- A failed CDN load shows an error instead of rendering with undefined imports.
- A default import of a namespace dependency now returns its `default` export when it has one (the whole namespace otherwise, as before).
- `clsx` and `tailwind-merge` are no longer dependencies.

### Added

- CSS and JSON files in multi-file projects, CSS imports from packages, `@/` and `~/` aliases, folder `index` files, re-exports and circular imports.
- Version-pinned imports, e.g. `import { format } from "date-fns@3"`.
- Error messages include the file name and a code frame.
- A dev playground (`npm run dev`) and unit tests (`npm test`).
