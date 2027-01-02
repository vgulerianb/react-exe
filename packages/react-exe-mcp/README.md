# @slaps/react-exe-mcp

MCP App renderer for AI-generated React components. A model calls
`render_react_component` with TSX source; the server capability-checks it
**before** anything runs, compiles it with [react-exe](../../Readme.md),
and the host renders it as an interactive MCP App (SEP-1865) in a
sandboxed iframe.

> Status: local/stacked on react-exe v1.3 (unreleased). Not yet on npm —
> run it from this repo until react-exe 1.3 ships.

## How it works

1. **Predeclared template** — `ui://react-exe/renderer.html`
   (`text/html;profile=mcp-app`) is a fixed shell hosts can review at
   connection time. The tool links to it via `_meta.ui.resourceUri`.
2. **Capability pre-flight** — `validateArtifact` checks the code against
   a deny-by-default manifest. Undeclared `fetch`/XHR/WebSocket hosts or
   library imports are blocked with a clear error; no HTML is produced.
3. **Server-side compile** — `exportToHtml` produces a single-file
   artifact carrying its own deny-by-default CSP.
4. **Nested sandbox** — the template renders the artifact in an iframe
   with `sandbox="allow-scripts"` only (no same-origin). Host CSP
   (`_meta.ui.csp`) allows only `esm.sh` for the React/library runtime.

Hosts without MCP Apps support still get a meaningful text result.

## Tool: `render_react_component`

| Input | Type | Notes |
|---|---|---|
| `code` | string | Single-file TSX/JSX, default-exports a component |
| `files` | `{name, content, isEntry?}[]` | Multi-file alternative to `code` |
| `props` | object | JSON-serializable props |
| `title` | string | Shown by the host |
| `capabilities.network` | string[] | Hosts it may talk to, e.g. `["api.example.com", "*.example.com", "self"]` |
| `capabilities.libraries` | string[] | Imports it may use, e.g. `["date-fns", "@radix-ui/*"]` (react always allowed) |
| `enableTailwind` | boolean | Load Tailwind Play CDN in the artifact |

Omitted capabilities = no network, no libraries. Declare exactly what
the component needs.

## Run it

```bash
cd packages/react-exe-mcp
npm install
npm run build
node dist/index.js   # stdio MCP server
```

### Claude Code

```bash
claude mcp add react-exe -- node /absolute/path/to/react-exe/packages/react-exe-mcp/dist/index.js
```

Then ask: *"Use render_react_component to show a dashboard from this CSV…"*
(see `fixtures/csv-dashboard.tsx`).

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "react-exe": {
      "command": "node",
      "args": ["/absolute/path/to/react-exe/packages/react-exe-mcp/dist/index.js"]
    }
  }
}
```

### VS Code (GitHub Copilot)

Add to `.vscode/mcp.json`:

```json
{
  "servers": {
    "react-exe": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/react-exe/packages/react-exe-mcp/dist/index.js"]
    }
  }
}
```

## Fixtures

- `fixtures/csv-dashboard.tsx` — CSV → sortable table + bar chart.
  Passes deny-by-default (no network, no extra libraries).
- `fixtures/malicious.tsx` — exfiltrates to an undeclared host.
  Blocked by pre-flight; covered by tests.

## Develop

```bash
npm test          # handler + template tests (vitest)
npm run typecheck
npm run build     # vite SSR bundle -> dist/index.js
```

## Limits (honest)

- Artifact runtime loads React/libraries from `esm.sh` on first render
  (host CSP declares only that origin). Declared `capabilities.network`
  hosts are enforced in the artifact CSP, but the predeclared template's
  host CSP does not yet add them — network-using artifacts may be blocked
  by the host layer until per-render CSP is wired.
- Validator is a static scan: computed URLs warn, CSP is the boundary.
- Template handshake is hand-rolled JSON-RPC (`ui/initialize` +
  tool-result), not the ext-apps client `App` class, to keep the
  predeclared shell dependency-free and auditable.
- Not publishable until react-exe v1.3 is on npm (see `src/react-exe.ts`).
