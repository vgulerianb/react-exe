import React from "react";
import {
  CodeExecutorError,
  type CodeExecutorErrorKind,
  type CodeExecutorSize,
} from "../types";

/** Wrap any thrown value in a structured error for the given stage. */
export const toExecutorError = (
  error: unknown,
  kind: CodeExecutorErrorKind
): CodeExecutorError => {
  if (error instanceof CodeExecutorError) return error;
  const message =
    error instanceof Error
      ? error.message
      : ((error as Error)?.message ?? String(error));
  return new CodeExecutorError(kind, message, { cause: error });
};

/**
 * Errors thrown while evaluating modules are usually a missing/unresolvable
 * import; anything else (top-level code throwing, no component export) is a
 * runtime error.
 */
export const classifyInstantiateError = (
  error: unknown
): CodeExecutorError => {
  const message = error instanceof Error ? error.message : String(error);
  const kind: CodeExecutorErrorKind = /module not found|cannot find module|failed to (fetch|load|resolve)/i.test(
    message
  )
    ? "import"
    : "runtime";
  return toExecutorError(error, kind);
};

/**
 * Debouncer for code edits. Fires once changes pause for `delayMs`, and at
 * the latest `maxWaitMs` after the oldest change still waiting — so code
 * that keeps changing (an LLM streaming it in) still re-renders regularly
 * instead of never. The first value is taken immediately by the caller;
 * `schedule` only delays subsequent changes.
 */
export interface Debouncer<T> {
  schedule: (value: T) => void;
  cancel: () => void;
  pending: () => boolean;
}

/** Default `maxWaitMs`, as a multiple of the debounce delay. */
export const DEBOUNCE_MAX_WAIT_FACTOR = 4;

export const createDebouncer = <T>(
  delayMs: number,
  onFire: (value: T) => void,
  maxWaitMs: number = delayMs * DEBOUNCE_MAX_WAIT_FACTOR
): Debouncer<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: T;
  let waitingSince: number | null = null;
  const fire = () => {
    timer = null;
    waitingSince = null;
    onFire(latest);
  };
  return {
    schedule(value: T) {
      latest = value;
      if (timer) clearTimeout(timer);
      if (delayMs <= 0) {
        timer = null;
        waitingSince = null;
        onFire(value);
        return;
      }
      const now = Date.now();
      if (waitingSince === null) waitingSince = now;
      const untilMaxWait = waitingSince + maxWaitMs - now;
      timer = setTimeout(fire, Math.max(0, Math.min(delayMs, untilMaxWait)));
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      waitingSince = null;
    },
    pending: () => timer !== null,
  };
};

const isClassComponent = (component: unknown): boolean =>
  typeof component === "function" &&
  !!(component as any).prototype?.isReactComponent;

/**
 * A component type that never changes identity, rendering whichever artifact
 * component was set most recently. For plain function components the latest
 * function is called directly, so its hooks register on this stable fiber
 * and `useState` survives a code edit. That is only sound while the edit
 * leaves the hook calls alone: the caller remounts this component when
 * `hookSignature` changes. Class/memo/element exports render normally and
 * remount on edit.
 */
export interface StableComponent {
  Component: React.ComponentType<Record<string, unknown>>;
  setLatest: (component: React.ComponentType<any> | null) => void;
}

export const createStableComponent = (): StableComponent => {
  let latest: React.ComponentType<any> | null = null;
  const Component: React.ComponentType<Record<string, unknown>> = (props) => {
    if (!latest) return null;
    if (typeof latest === "function" && !isClassComponent(latest)) {
      return (latest as (p: Record<string, unknown>) => React.ReactNode)(
        props
      ) as React.ReactElement;
    }
    return React.createElement(latest, props);
  };
  Component.displayName = "ReactExeArtifact";
  return {
    Component,
    setLatest(component) {
      latest = component;
    },
  };
};

// A hook call: `useState(`, `React.useMemo<T>(`, `useStore(`, ...
const HOOK_CALL = /\b(use[A-Z]\w*)\s*(?:<[^(\n]*>)?\s*\(/g;

// Hooks whose arguments are an initial value; editing it should reset state.
const STATE_HOOKS = new Set(["useState", "useReducer", "useRef"]);

/** Source text of a call's arguments, given the index just past its `(`. */
const callArguments = (source: string, start: number): string => {
  let depth = 1;
  let quote = "";
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
    } else if (char === "(") {
      depth++;
    } else if (char === ")" && --depth === 0) {
      return source.slice(start, i);
    }
  }
  return source.slice(start);
};

/**
 * Fingerprint of the hook calls in an artifact, in source order across all
 * script files: each call's name and what it is assigned to, plus the
 * initial value of state hooks. Hook state is stored by call position, so
 * state from the previous code can only be replayed into new code whose
 * hook calls are the same; otherwise React throws ("Rendered more hooks
 * than during the previous render") or hands a value to the wrong hook.
 * It is the rule React Fast Refresh applies, read off the source text
 * instead of an AST: edits to JSX, handlers and effect bodies keep state;
 * adding, removing, reordering or re-initialising a hook resets it.
 */
export const hookSignature = (
  files: ReadonlyArray<{ name: string; content: string }>
): string =>
  files
    .filter((file) => !/\.(css|json)$/i.test(file.name))
    .map(({ name, content }) => {
      const calls = [name];
      for (const match of content.matchAll(HOOK_CALL)) {
        const at = match.index ?? 0;
        // From the start of the statement: `const [n, setN] = React.`
        const from =
          Math.max(
            content.lastIndexOf(";", at - 1),
            content.lastIndexOf("{", at - 1),
            content.lastIndexOf("}", at - 1),
            content.lastIndexOf("\n", at - 1)
          ) + 1;
        const args = STATE_HOOKS.has(match[1])
          ? callArguments(content, at + match[0].length)
          : "";
        calls.push(
          `${content.slice(from, at)}${match[1]}(${args})`
            .replace(/\s+/g, " ")
            .trim()
        );
      }
      return calls.join("\n");
    })
    .join("\n\n");

/** True when `runId` is a fresh successful run that `onReady` hasn't seen. */
export const shouldNotifyReady = (
  lastNotifiedRunId: number,
  runId: number
): boolean => runId > 0 && runId !== lastNotifiedRunId;

interface Measurable {
  scrollWidth?: number;
  scrollHeight?: number;
  offsetWidth?: number;
  offsetHeight?: number;
  getBoundingClientRect?: () => { width: number; height: number };
}

/** Content size of an element, preferring scroll size over layout size. */
export const measureContentSize = (
  element: Measurable | null | undefined
): CodeExecutorSize => {
  if (!element) return { width: 0, height: 0 };
  const rect = element.getBoundingClientRect?.();
  return {
    width: Math.ceil(
      Math.max(element.scrollWidth ?? 0, element.offsetWidth ?? 0, rect?.width ?? 0)
    ),
    height: Math.ceil(
      Math.max(
        element.scrollHeight ?? 0,
        element.offsetHeight ?? 0,
        rect?.height ?? 0
      )
    ),
  };
};

/** Avoid resize loops: only report when the size actually moved. */
export const sizeChanged = (
  previous: CodeExecutorSize | null,
  next: CodeExecutorSize
): boolean =>
  !previous ||
  Math.abs(previous.width - next.width) > 1 ||
  Math.abs(previous.height - next.height) > 1;

/** Height of the sandbox frame before its content has been measured. */
export const DEFAULT_FRAME_HEIGHT = 360;

/**
 * Height an auto-sized frame should have.
 *
 * `measured` is the content's height in the frame as it is now; `intrinsic`
 * is its height with the frame collapsed to nothing, when every viewport
 * unit is worth 0.
 *
 * Content with a height of its own measures the same both ways, and the
 * frame takes that height. Content sized by the viewport (`100vh`,
 * `min-h-screen` below a header, `h-[60vh]`) changes whenever the frame
 * does, so a frame that follows `measured` never settles: it grows or
 * shrinks on every resize. Such content gets what it needs without the
 * viewport, and never less than the default frame height. Neither answer
 * depends on the frame's current height, so the frame settles at once.
 */
export const resolveAutoHeight = (
  measured: number,
  intrinsic: number,
  floor: number = DEFAULT_FRAME_HEIGHT
): number =>
  Math.abs(measured - intrinsic) <= 1 ? measured : Math.max(intrinsic, floor);
