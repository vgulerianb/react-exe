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
 * Trailing-edge debouncer for code edits. The first value is taken
 * immediately by the caller; `schedule` only delays subsequent changes.
 */
export interface Debouncer<T> {
  schedule: (value: T) => void;
  cancel: () => void;
  pending: () => boolean;
}

export const createDebouncer = <T>(
  delayMs: number,
  onFire: (value: T) => void
): Debouncer<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: T;
  return {
    schedule(value: T) {
      latest = value;
      if (timer) clearTimeout(timer);
      if (delayMs <= 0) {
        timer = null;
        onFire(value);
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        onFire(latest);
      }, delayMs);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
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
 * and `useState` survives a code edit (as long as hook order is stable).
 * Class/memo/element exports render normally and remount on edit.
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
