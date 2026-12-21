/**
 * Bridge to react-exe's validator + HTML export.
 * TODO(publish): import from "react-exe" once v1.3 is on npm and add
 * `react-exe: ^1.3.0` to dependencies. Until then this package only
 * builds inside the react-exe repo (Vite bundles relative imports).
 */
export { validateArtifact } from "../../../src/utils/capabilities";
export { exportToHtml } from "../../../src/utils/export-html";
export type {
  CapabilityManifest,
  LibraryPolicy,
  ValidationResult,
} from "../../../src/types";
