/**
 * Bridge to react-exe's validator + HTML export.
 *
 * TODO(publish): import from "react-exe" once v1.3 (capability manifest +
 * exportToHtml) is released to npm, and add `react-exe: ^1.3.0` to
 * dependencies. Until then this package only builds inside the react-exe
 * repo, stacked on the unreleased v1.3 branch (Vite bundles the relative
 * imports into dist/index.js).
 */
export { validateArtifact } from "../../../src/utils/capabilities";
export { exportToHtml } from "../../../src/utils/export-html";
export type {
  CapabilityManifest,
  CodeFile,
  ValidationIssue,
} from "../../../src/types";
