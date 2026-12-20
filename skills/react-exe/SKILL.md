---
name: react-exe
description: Render AI-generated React components safely in a host app with react-exe, the tiny zero-dependency runtime. Use when building artifacts, live previews, generated dashboards/charts/mini-tools, or embedding model-written React/JSX in a product.
---

# react-exe

Execute and render generated React code inside your app — multi-file, external
dependencies resolved from CDN, Tailwind supported, single React instance.

## Install

```bash
npm install react-exe
```

## Quickstart

```tsx
import { CodeExecutor } from "react-exe";

<CodeExecutor code={generatedCode} config={{ enableTailwind: true }} />
```

## When to use
- Model-generated UI that declarative catalogs can't express (charts, simulations, mini-tools).
- Live code playgrounds / artifact panels in chat products.
- Previewing user- or agent-written components without building a sandbox.

## Guardrails
- Generated code is untrusted: react-exe renders in an isolated iframe, but
  treat it as a rendering boundary, not a full security boundary for hostile code.
- Pin library versions for production; don't auto-resolve latest.
- Validate generated code before rendering when the host has stricter policy.

## Links
- Repo: https://github.com/vgulerianb/react-exe
- Site: https://slaps.dev
