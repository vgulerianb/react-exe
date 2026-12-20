# Releasing react-exe

One version bump per release. The current stack (hygiene #7, contract
#8, export/validator #9, MCP renderer #10, trust-and-perf) ships as a
single release: **1.1.0 → 1.3.0** (1.2.0 is never published; its
CHANGELOG section folds into 1.3.0). Everything is backward
compatible, so this is a minor bump, not 2.0.

## One-time setup (Vikrant)

1. **Add the workflow files yourself.** `.github/workflows/ci.yml`
   (drafted with PR #7) and `.github/workflows/release.yml` (drafted
   with the trust-and-perf branch) cannot be pushed by the Muse
   GitHub App — it lacks the `workflows` permission. Commit them
   directly, or grant the permission and re-push.
2. **Create the `npm-publish` GitHub Environment** (Settings →
   Environments) with yourself as required reviewer. This stages
   every publish behind a manual approval after tests pass.
3. **Configure npm Trusted Publishing** (npmjs.com → react-exe →
   Settings → Trusted Publisher: GitHub Actions, this repo,
   `release.yml`). Then delete the `NPM_TOKEN` secret and the
   `NODE_AUTH_TOKEN` env from the workflow. Until then, create a
   granular npm automation token and store it as the `NPM_TOKEN`
   repo secret.

## Release steps

1. Merge the PR stack into `main` in order (#7 → #8 → #9 → #10 →
   trust-and-perf). Resolve the `package.json`/`Readme.md` overlaps
   between #7 (homepage/badges) and later branches while merging.
2. On `main`, make the single bump:
   - `package.json` version `1.1.0` → `1.3.0` (also
     `packages/react-exe-mcp/package.json` if publishing it; it
     depends on react-exe ^1.3.0 — see its `src/react-exe.ts` TODO).
   - `CHANGELOG.md`: merge the "1.3.0 (Unreleased)" and
     "1.2.0 (Unreleased)" sections into one `## 1.3.0` section with
     today's date.
3. Verify locally: `npm ci --ignore-scripts && npm run typecheck &&
   npm test && npm run build`.
4. Commit (`feat: release 1.3.0`), tag, push:
   ```bash
   git tag v1.3.0
   git push origin main v1.3.0
   ```
5. The Release workflow runs tests/build, waits for your approval in
   the `npm-publish` environment, then publishes with provenance:
   `npm publish --provenance --access public`
   (`publishConfig.provenance` in package.json also defaults this on
   for manual publishes from CI.)
6. Verify on npmjs.com that 1.3.0 shows the provenance attestation
   ("Built and signed on GitHub Actions"), then create the GitHub
   Release from the tag with the CHANGELOG section as notes.

## Manual fallback (no workflow)

Provenance attestations can only be generated from a supported CI
environment — a laptop publish cannot produce them. If you must
publish manually, `npm publish --access public` works but ships
without provenance; prefer fixing the workflow instead.
