import type { CodeExecutorErrorKind } from "../types";

/**
 * Streaming tolerance: while code is still arriving (e.g. token by token
 * from an LLM), partial code routinely fails to compile or references
 * imports that have not streamed in yet. Those errors are expected
 * mid-stream, so the host keeps the last good artifact (or a placeholder)
 * instead of flashing an error panel.
 *
 * Deliberately NOT tolerated:
 * - `security`: a capability/security violation must surface immediately,
 *   even mid-stream.
 * - render-time `runtime` errors from a mounted component: keeping that
 *   component mounted would just throw again.
 * Instantiate-time runtime errors (top-level code in partial modules)
 * are tolerated via `tolerateInstantiateError`.
 */
export const shouldTolerateStreamError = (
  streaming: boolean,
  kind: CodeExecutorErrorKind
): boolean => streaming && (kind === "compile" || kind === "import");

export const tolerateInstantiateError = (
  streaming: boolean,
  kind: CodeExecutorErrorKind
): boolean => streaming && kind !== "security";

export type StreamingDisplay = "last-good" | "placeholder" | "error";

/** What to show when a run fails while streaming. */
export const streamingDisplay = (
  streaming: boolean,
  kind: CodeExecutorErrorKind,
  hasLastGood: boolean
): StreamingDisplay => {
  if (!shouldTolerateStreamError(streaming, kind)) return "error";
  return hasLastGood ? "last-good" : "placeholder";
};
