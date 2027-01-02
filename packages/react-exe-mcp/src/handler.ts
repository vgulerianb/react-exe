import {
  exportToHtml,
  validateArtifact,
  type CapabilityManifest,
  type CodeFile,
  type ValidationIssue,
} from "./react-exe.js";

export interface RenderReactComponentInput {
  /** Single-file artifact source. Mutually exclusive with `files`. */
  code?: string;
  /** Multi-file artifact project. */
  files?: CodeFile[];
  /** JSON-serializable props passed to the artifact component. */
  props?: Record<string, unknown>;
  /** Document title shown by the host. */
  title?: string;
  /**
   * Capability manifest. Deny-by-default: omitted means no network hosts
   * and no libraries beyond react/react-dom. Anything the code uses must
   * be declared here or the render is blocked before it runs.
   */
  capabilities?: CapabilityManifest;
  /** Load Tailwind Play CDN inside the artifact (needs network). */
  enableTailwind?: boolean;
}

export interface RenderResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}

const issueLine = (issue: ValidationIssue) =>
  `- [${issue.severity}] ${issue.message}`;

/**
 * Tool handler for `render_react_component`.
 *
 * Pre-flight: validateArtifact against the capability manifest
 * (deny-by-default). Undeclared fetch/imports are blocked here, before
 * any HTML exists — the host CSP and the exported file's CSP are the
 * second and third layers.
 *
 * On success the artifact is compiled server-side via exportToHtml and
 * the single-file HTML travels in structuredContent; the predeclared
 * ui:// template renders it in a nested sandboxed iframe. Hosts without
 * MCP Apps support still get a meaningful text result.
 */
export const handleRenderReactComponent = (
  input: RenderReactComponentInput
): RenderResult => {
  const code = input.files ?? input.code;
  if (!code || (Array.isArray(code) && code.length === 0)) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: "render_react_component requires `code` (single file) or `files` (multi-file project).",
        },
      ],
      structuredContent: { ok: false, error: "missing-code" },
    };
  }

  const capabilities: CapabilityManifest = {
    network: input.capabilities?.network ?? [],
    libraries: input.capabilities?.libraries ?? [],
  };

  const validation = validateArtifact(code, capabilities);
  const errors = validation.issues.filter((i) => i.severity === "error");
  const warnings = validation.issues.filter((i) => i.severity === "warning");

  if (errors.length > 0) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: [
            "Blocked by capability manifest pre-flight. The artifact was not rendered.",
            ...errors.map(issueLine),
            "Declare what it needs in `capabilities` (network hosts / libraries) or remove the undeclared usage.",
          ].join("\n"),
        },
      ],
      structuredContent: {
        ok: false,
        error: "capability-violation",
        issues: validation.issues,
      },
    };
  }

  let html: string;
  try {
    html = exportToHtml(code, {
      title: input.title ?? "React component",
      props: input.props,
      capabilities,
      enableTailwind: input.enableTailwind,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      isError: true,
      content: [
        { type: "text", text: `Artifact failed to compile/export: ${message}` },
      ],
      structuredContent: { ok: false, error: "compile", message },
    };
  }

  return {
    content: [
      {
        type: "text",
        text: [
          `Rendered "${input.title ?? "React component"}" (${html.length} bytes, capability-checked).`,
          ...(warnings.length
            ? ["Warnings:", ...warnings.map(issueLine)]
            : []),
        ].join("\n"),
      },
    ],
    structuredContent: {
      ok: true,
      title: input.title ?? "React component",
      html,
      warnings,
      capabilities,
    },
  };
};
