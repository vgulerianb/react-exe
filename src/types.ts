import type React from "react";

export interface CodeFile {
  name: string;
  content: string;
  isEntry?: boolean;
}

/** Which stage of the host-artifact contract produced an error. */
export type CodeExecutorErrorKind =
  | "compile"
  | "runtime"
  | "import"
  | "security";

/**
 * Structured error reported through `onError` / `renderError`.
 * It is a regular `Error` (so existing `onError: (e: Error) => void`
 * handlers keep working) with a typed `kind`.
 */
export class CodeExecutorError extends Error {
  readonly kind: CodeExecutorErrorKind;
  /**
   * Whether the user may bypass this error with "Continue Anyway".
   * Security-pattern matches are bypassable; capability-manifest
   * violations are not (the host declared the policy). Default: true.
   */
  readonly bypassable: boolean;

  constructor(
    kind: CodeExecutorErrorKind,
    message: string,
    options?: { cause?: unknown; bypassable?: boolean }
  ) {
    super(message);
    this.name = "CodeExecutorError";
    this.kind = kind;
    this.bypassable = options?.bypassable ?? true;
    if (options && "cause" in options) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

/**
 * What an artifact is allowed to reach. Declaring a manifest turns on
 * deny-by-default: the validator pre-flight flags undeclared imports and
 * network calls, and the sandbox iframe / exported HTML get a CSP that
 * only allows the declared hosts. Without a manifest, behaviour is
 * unchanged from earlier versions (no validation, no CSP).
 */
export interface CapabilityManifest {
  /**
   * Hosts the artifact may talk to, e.g. `"api.example.com"`,
   * `"https://api.example.com"`, `"*.example.com"`, or `"self"` for
   * relative/same-origin requests. Empty/absent = no network.
   */
  network?: string[];
  /**
   * Import specifiers the artifact may use, e.g. `"date-fns"`,
   * `"@radix-ui/*"`. Sub-paths of a declared package are allowed, and a
   * version pin in the import (`date-fns@3`) still matches `date-fns`.
   * `react` / `react-dom` are always allowed. Empty/absent = no libraries.
   */
  libraries?: string[];
}

export type ValidationIssueKind =
  | "undeclared-network"
  | "undeclared-library"
  | "dynamic-network"
  | "dynamic-import";

export interface ValidationIssue {
  kind: ValidationIssueKind;
  /** `error` fails validation; `warning` is reported but does not. */
  severity: "error" | "warning";
  message: string;
  /** File the issue was found in, when known. */
  file?: string;
  /** Import specifier or URL/host involved, when known. */
  target?: string;
}

export interface ValidationResult {
  /** True when there are no error-severity issues. */
  ok: boolean;
  issues: ValidationIssue[];
  /** Bare import specifiers found in the code (excluding react*). */
  imports: string[];
  /** Network hosts found in literal URLs. */
  networkHosts: string[];
}

export interface CodeExecutorSize {
  width: number;
  height: number;
}

export interface CodeExecutorConfig {
  /**
   * Modules available to the executed code, keyed by import specifier.
   * Keys ending in `/*` match any sub-path, e.g. `"@/components/ui/*"`.
   */
  dependencies?: Record<string, any>;
  containerClassName?: string;
  containerStyle?: React.CSSProperties;
  errorClassName?: string;
  errorStyle?: React.CSSProperties;
  securityPatterns?: RegExp[];
  /** Called with a structured error (`error.kind` says which stage failed). */
  onError?: (error: CodeExecutorError) => void;
  /**
   * Error slot: render your own error UI instead of the default panel.
   * Receives the structured error. For `kind: "security"` the
   * "Continue Anyway" bypass button is still shown below your UI.
   */
  renderError?: (error: CodeExecutorError) => React.ReactNode;
  /**
   * Fired once per successful run, after the artifact is in the DOM. Not
   * fired for a run that throws while rendering or in a mount effect; that
   * run reports through `onError` instead.
   */
  onReady?: () => void;
  /**
   * Fired when the artifact's content size changes. Implies `autoHeight`
   * unless `autoHeight: false` is set explicitly (then it only reports).
   */
  onResize?: (size: CodeExecutorSize) => void;
  /**
   * Size the container/iframe to the artifact's content height instead of
   * filling the parent. Default: true when `onResize` is provided.
   *
   * Content sized by the viewport (`100vh`, `min-h-screen`, `h-[60vh]`) has
   * no height of its own inside a frame that follows it. The frame gets
   * what the content needs with the viewport left out, and never less than
   * the default 360px, so it always settles.
   */
  autoHeight?: boolean;
  /**
   * Delay before re-running after `code` changes, in ms. The first render
   * is immediate. Default: 300. Set to 0 to re-run on every change.
   *
   * Code that keeps changing without a pause (an LLM streaming it in) still
   * re-runs at least every 4 x `debounceMs`.
   */
  debounceMs?: number;
  /**
   * Keep the artifact's component state (e.g. a counter) across code edits.
   * State is kept while an edit leaves the hook calls alone (JSX, handlers,
   * effect bodies). An edit that adds, removes, reorders or re-initialises
   * a hook remounts with fresh state, as React Fast Refresh does, and so
   * does an edit whose code fails on the state it inherited. Applies to
   * function components; class/memo/element exports remount as usual.
   * Default: false.
   */
  preserveState?: boolean;
  enableTailwind?: boolean;
  /** Load imports that are not in `dependencies` from esm.sh. Default: true. */
  autoResolvePackage?: boolean;
  /** Render inside an iframe with its own document. Default: true. */
  sandbox?: boolean;
  /**
   * Capability manifest: declare the network hosts and libraries the
   * artifact may use. When set, undeclared imports/network calls are
   * blocked pre-flight (kind `"security"`, not bypassable) and the
   * sandbox iframe gets a deny-by-default egress CSP. When absent,
   * behaviour is unchanged. Note the CSP half only applies in sandbox
   * mode and in `exportToHtml`; with `sandbox: false` only the
   * validator runs, since a CSP cannot be scoped to part of a page.
   */
  capabilities?: CapabilityManifest;
  /**
   * The code is still streaming in (e.g. from an LLM). Compile/import
   * errors from partial code keep the last successfully rendered
   * artifact on screen (or `renderPlaceholder` if none yet) instead of
   * showing an error. Set it back to false when the stream ends so a
   * genuinely broken final artifact surfaces its error: `onError` then
   * fires once, and only if the final code is what failed (errors from
   * earlier partial code are dropped). Security and render-time errors
   * are never suppressed. Default: false.
   */
  streaming?: boolean;
  /**
   * Shown while `streaming` and no artifact has rendered successfully
   * yet. Defaults to a small "Generating…" placeholder.
   */
  renderPlaceholder?: () => React.ReactNode;
}

export interface CodeExecutorProps {
  code: string | CodeFile[];
  config?: CodeExecutorConfig;
  /**
   * Props forwarded to the rendered component, e.g.
   * `<CodeExecutor code={code} props={{ data }} />` renders `App({ data })`.
   * Updates re-render the artifact with the new props without recompiling.
   */
  props?: Record<string, unknown>;
  /** Same as `config.onReady`; the top-level prop wins if both are set. */
  onReady?: () => void;
  /** Same as `config.onResize`; the top-level prop wins if both are set. */
  onResize?: (size: CodeExecutorSize) => void;
}
