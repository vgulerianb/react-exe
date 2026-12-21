# @slaps/react-exe-cli

Validate and export [react-exe](https://github.com/vgulerianb/react-exe) artifacts from the terminal / CI.

```bash
react-exe validate artifact.tsx            # capability manifest + library policy check
react-exe validate artifact.tsx --json     # machine-readable, for CI
react-exe export artifact.tsx -o out.html  # single-file CSP-locked HTML
react-exe doctor                           # node + config sanity check
```

Optional `react-exe.config.json` next to your artifact:

```json
{
  "capabilities": { "network": ["api.example.com"], "libraries": ["date-fns"] },
  "libraryPolicy": { "versions": { "date-fns": "3.6.0" }, "strict": true },
  "title": "My artifact"
}
```

Without a config, validation denies all network egress and undeclared
libraries. Exit codes: `0` ok, `1` validation/export failed, `2` usage/IO error —
so `react-exe validate` drops straight into a CI gate.

> Builds inside the react-exe repo until react-exe 1.3 is on npm
> (see `src/react-exe.ts`).
