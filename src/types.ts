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

  constructor(
    kind: CodeExecutorErrorKind,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message);
    this.name = "CodeExecutorError";
    this.kind = kind;
    if (options && "cause" in options) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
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
