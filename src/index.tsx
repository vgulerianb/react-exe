import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import ErrorBoundary from "./components/ErrorBoundary";
import { type CompiledProject, compileProject } from "./utils/compiler";
import {
  findMissingPackages,
  getEntryComponent,
  instantiateProject,
  type RuntimeInstance,
} from "./utils/runtime";
import {
  getSandboxImportMapScript,
  installHostModules,
  peekPackages,
  preconnectCDN,
  resolvePackages,
} from "./utils/cdn-resolver";
import {
  CodeExecutorError,
  type CodeExecutorErrorKind,
  type CodeExecutorProps,
  type CodeExecutorSize,
  type CodeFile,
} from "./types";
import {
  capabilityCspMetaTag,
  validateArtifact,
} from "./utils/capabilities";
import { checkLibraryPolicy } from "./utils/libraries";
import {
  compileProjectAsync,
  shouldCompileInWorker,
} from "./utils/compile-worker";
import {
  shouldTolerateStreamError,
  tolerateInstantiateError,
} from "./utils/streaming";
import {
  classifyInstantiateError,
  createDebouncer,
  createStableComponent,
  measureContentSize,
  shouldNotifyReady,
  sizeChanged,
  toExecutorError,
} from "./utils/contract";

export { exportToHtml, type ExportToHtmlOptions } from "./utils/export-html";
export { buildCapabilityCsp, validateArtifact } from "./utils/capabilities";
export { applyLibraryPin, checkLibraryPolicy } from "./utils/libraries";
export { compileProjectAsync } from "./utils/compile-worker";
export { reactExeVite, type ReactExeVitePlugin } from "./utils/vite-config";
export type {
  CapabilityManifest,
  LibraryPolicy,
  CodeExecutorConfig,
  CodeExecutorErrorKind,
  CodeExecutorProps,
  CodeExecutorSize,
  CodeFile,
  ValidationIssue,
  ValidationIssueKind,
  ValidationResult,
} from "./types";
export { CodeExecutorError };

// Heuristic speed bumps, not a security boundary.
const defaultSecurityPatterns = [
  /document\.cookie/i,
  /window\.document\.cookie/i,
  /\beval\s*\(/,
  /\bFunction\s*\(/,
  /document\.write/i,
  /document\.location/i,
];

const SANDBOX_ROOT_ID = "__react-exe-sandbox-root";
const TAILWIND_CDN = "https://cdn.tailwindcss.com";

const EMPTY_DEPENDENCIES: Record<string, any> = {};

type RunState =
  | { status: "loading"; fetchingPackages: boolean }
  | { status: "streaming" }
  | { status: "ready"; Component: React.ComponentType<any>; runId: number }
  | { status: "error"; error: CodeExecutorError };

type Compiled =
  | { project: CompiledProject }
  | { error: CodeExecutorError };

let runCounter = 0;

const toFiles = (code: string | CodeFile[]): CodeFile[] =>
  Array.isArray(code)
    ? code
    : [{ name: "index.tsx", content: code, isEntry: true }];

const sameFiles = (a: CodeFile[], b: CodeFile[]) =>
  a.length === b.length &&
  a.every(
    (file, index) =>
      file.name === b[index].name &&
      file.content === b[index].content &&
      file.isEntry === b[index].isEntry
  );

const sameDependencies = (a: Record<string, any>, b: Record<string, any>) => {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && a[key] === b[key])
  );
};

const samePatterns = (a: RegExp[], b: RegExp[]) =>
  a.length === b.length &&
  a.every((pattern, index) => String(pattern) === String(b[index]));

/** Keeps the previous value while `isEqual` says it is unchanged. */
function useStableValue<T>(value: T, isEqual: (a: T, b: T) => boolean): T {
  const ref = useRef(value);
  if (ref.current !== value && !isEqual(ref.current, value)) {
    ref.current = value;
  }
  return ref.current;
}

const findSecurityViolation = (files: CodeFile[], patterns: RegExp[]) => {
  for (const file of files) {
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      if (pattern.test(file.content)) {
        return `Forbidden code pattern detected in ${file.name}: ${pattern}`;
      }
    }
  }
  return null;
};

// Tailwind is injected after load (see `loadSandboxTailwind`) so it downloads
// in parallel with CDN packages instead of delaying the iframe's load event.
// The attribute still changes the srcdoc, so toggling Tailwind off reloads.
const buildSandboxSrcDoc = (
  enableTailwind: boolean,
  autoHeight: boolean,
  cspMetaTag = ""
) =>
  `<!DOCTYPE html><html${enableTailwind ? " data-tailwind" : ""}><head><meta charset="utf-8">` +
  cspMetaTag +
  getSandboxImportMapScript() +
  `<style>body{margin:0;background:transparent;font-family:system-ui;color:#0f172a;}` +
  // With autoHeight the root must shrink-wrap content, or measuring it would
  // just report the iframe's own height back.
  `#${SANDBOX_ROOT_ID}{min-height:${autoHeight ? "0" : "100vh"};}</style></head>` +
  `<body><div id="${SANDBOX_ROOT_ID}"></div></body></html>`;

const TAILWIND_TIMEOUT_MS = 5000;
const sandboxTailwind = new WeakMap<Document, { ready: Promise<void>; done: boolean }>();

/** Loads Tailwind into a sandbox document once; never rejects. */
const loadSandboxTailwind = (doc: Document) => {
  let entry = sandboxTailwind.get(doc);
  if (!entry) {
    const script = doc.createElement("script");
    script.src = TAILWIND_CDN;
    const ready = new Promise<void>((resolve) => {
      script.onload = () => resolve();
      // Render unstyled rather than not at all if the CDN is down or slow.
      script.onerror = () => {
        console.warn(`[react-exe] Failed to load ${TAILWIND_CDN}`);
        resolve();
      };
      setTimeout(resolve, TAILWIND_TIMEOUT_MS);
    });
    const created = { ready: ready.then(() => void (created.done = true)), done: false };
    entry = created;
    sandboxTailwind.set(doc, entry);
    doc.head.appendChild(script);
  }
  return entry;
};

const prepareSandboxWindow = (win: Window) => {
  installHostModules(win);
  (win as any).React = React;
  // Best effort: hide the host from casual `window.parent` access.
  for (const property of ["parent", "top", "frameElement"]) {
    try {
      Object.defineProperty(win, property, {
        value: property === "frameElement" ? null : win,
        configurable: false,
      });
    } catch {
      // Some browsers refuse to redefine WindowProxy properties.
    }
  }
};

const errorTextStyle: React.CSSProperties = {
  margin: "8px 0 0 0",
  fontSize: "14px",
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
  fontFamily: "inherit",
};

const bypassButtonStyle: React.CSSProperties = {
  marginTop: "12px",
  padding: "8px 16px",
  backgroundColor: "#dc2626",
  color: "#fff",
  border: "none",
  borderRadius: "4px",
  cursor: "pointer",
  fontSize: "14px",
};

const loadingStyle: React.CSSProperties = {
  padding: "16px",
  backgroundColor: "#f9fafb",
  border: "1px solid #e5e7eb",
  borderRadius: "4px",
  color: "#374151",
};

const loadingMessage = (
  <p style={{ margin: 0, fontSize: "14px" }}>Loading dependencies from CDN...</p>
);

export const CodeExecutor: React.FC<CodeExecutorProps> = ({
  code,
  config = {},
  props: componentProps,
  onReady: onReadyProp,
  onResize: onResizeProp,
}) => {
  const {
    containerClassName,
    containerStyle,
    errorClassName,
    errorStyle,
    onError,
    renderError,
    enableTailwind = false,
    autoResolvePackage = true,
    sandbox = true,
    debounceMs = 300,
    preserveState = false,
    streaming = false,
    renderPlaceholder,
    compileInWorker = "auto",
  } = config;
  const onReady = onReadyProp ?? config.onReady;
  const onResize = onResizeProp ?? config.onResize;
  const autoHeight = config.autoHeight ?? !!onResize;

  // Inline config objects are new on every render; only re-run on real changes.
  const files = useStableValue(useMemo(() => toFiles(code), [code]), sameFiles);
  const dependencies = useStableValue(
    config.dependencies ?? EMPTY_DEPENDENCIES,
    sameDependencies
  );
  const securityPatterns = useStableValue(
    config.securityPatterns ?? defaultSecurityPatterns,
    samePatterns
  );
  // Inline manifest objects are new each render; without stabilizing, the
  // CSP in the srcdoc would change identity and reload the iframe.
  const capabilities = useStableValue(
    config.capabilities,
    (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  );
  const libraryPolicy = useStableValue(
    config.libraryPolicy,
    (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  );

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  // Debounce code edits (issue #5): first render is immediate, later changes
  // wait for a pause in typing. Props updates are never debounced.
  const [debouncedFiles, setDebouncedFiles] = useState(files);
  const debouncerRef = useRef<ReturnType<typeof createDebouncer<CodeFile[]>> | null>(null);
  useEffect(() => {
    if (files === debouncedFiles) return;
    debouncerRef.current?.cancel();
    const debouncer = createDebouncer<CodeFile[]>(debounceMs, setDebouncedFiles);
    debouncerRef.current = debouncer;
    debouncer.schedule(files);
    return () => debouncer.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, debounceMs]);

  const [bypassedFiles, setBypassedFiles] = useState<CodeFile[] | null>(null);
  const [state, setState] = useState<RunState>({
    status: "loading",
    fetchingPackages: false,
  });

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const rootRef = useRef<{ root: Root; node: HTMLElement } | null>(null);
  // A new Document per iframe load (the WindowProxy object survives reloads).
  const [sandboxDocument, setSandboxDocument] = useState<Document | null>(null);

  const sandboxSrcDoc = useMemo(
    () =>
      buildSandboxSrcDoc(
        enableTailwind,
        autoHeight,
        capabilities
          ? capabilityCspMetaTag(capabilities, {
              allowLibraryCdn: autoResolvePackage,
              allowTailwind: enableTailwind,
              // The import map points react* at data: shim modules.
              allowDataScripts: true,
            })
          : ""
      ),
    [enableTailwind, autoHeight, capabilities, autoResolvePackage]
  );

  // Synchronous pre-flight: security patterns + capability manifest +
  // library policy. Host-declared policy is not viewer-bypassable.
  const preflightError = useMemo<CodeExecutorError | null>(() => {
    if (typeof document === "undefined") return null;
    const violation =
      bypassedFiles === debouncedFiles
        ? null
        : findSecurityViolation(debouncedFiles, securityPatterns);
    if (violation) return new CodeExecutorError("security", violation);
    if (capabilities) {
      const validation = validateArtifact(debouncedFiles, capabilities, {
        providedLibraries: Object.keys(dependencies),
        libraryPolicy,
      });
      if (!validation.ok) {
        return new CodeExecutorError(
          "security",
          "Capability manifest violation:\n" +
            validation.issues
              .filter((issue) => issue.severity === "error")
              .map((issue) => `- ${issue.message}`)
              .join("\n"),
          { bypassable: false }
        );
      }
    } else if (libraryPolicy) {
      const { imports } = validateArtifact(debouncedFiles, {});
      const issues = checkLibraryPolicy(imports, libraryPolicy, {
        providedLibraries: Object.keys(dependencies),
      });
      if (issues.length > 0) {
        return new CodeExecutorError(
          "security",
          "Library policy violation:\n" +
            issues.map((issue) => `- ${issue.message}`).join("\n"),
          { bypassable: false }
        );
      }
    }
    return null;
  }, [debouncedFiles, securityPatterns, bypassedFiles, capabilities, libraryPolicy, dependencies]);

  const useWorkerCompile = shouldCompileInWorker(
    compileInWorker,
    debouncedFiles,
    typeof Worker !== "undefined"
  );

  const syncCompiled = useMemo<Compiled | null>(() => {
    if (typeof document === "undefined" || preflightError || useWorkerCompile) {
      return null;
    }
    try {
      return { project: compileProject(debouncedFiles) };
    } catch (error) {
      return { error: toExecutorError(error, "compile") };
    }
  }, [debouncedFiles, preflightError, useWorkerCompile]);

  // Worker compile is async; the previous artifact stays up meanwhile.
  const [asyncCompiled, setAsyncCompiled] = useState<{
    files: CodeFile[];
    compiled: Compiled;
  } | null>(null);
  useEffect(() => {
    if (!useWorkerCompile || preflightError) return;
    let cancelled = false;
    compileProjectAsync(debouncedFiles, true).then(
      (project) => {
        if (!cancelled) {
          setAsyncCompiled({ files: debouncedFiles, compiled: { project } });
        }
      },
      (error) => {
        if (!cancelled) {
          setAsyncCompiled({
            files: debouncedFiles,
            compiled: { error: toExecutorError(error, "compile") },
          });
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [debouncedFiles, preflightError, useWorkerCompile]);

  const compiled: Compiled | null = preflightError
    ? { error: preflightError }
    : useWorkerCompile
      ? asyncCompiled?.files === debouncedFiles
        ? asyncCompiled.compiled
        : null
      : syncCompiled;

  const reportError = useCallback(
    (error: unknown, kind: CodeExecutorErrorKind = "runtime") => {
      const err = toExecutorError(error, kind);
      setState({ status: "error", error: err });
      onErrorRef.current?.(err);
    },
    []
  );

  // Streaming tolerance: keep the last good artifact (or a placeholder)
  // while partial code fails, and remember the suppressed error so it
  // surfaces when the host flips `streaming` off at end of stream.
  const lastGoodRef = useRef<Extract<RunState, { status: "ready" }> | null>(null);
  const suppressedErrorRef = useRef<CodeExecutorError | null>(null);
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;

  const showStreamingFallback = useCallback((error: CodeExecutorError) => {
    suppressedErrorRef.current = error;
    const lastGood = lastGoodRef.current;
    setState(lastGood ?? { status: "streaming" });
  }, []);

  useEffect(() => {
    if (state.status === "ready") {
      lastGoodRef.current = state;
      suppressedErrorRef.current = null;
    }
  }, [state]);

  useEffect(() => {
    if (!streaming && suppressedErrorRef.current) {
      const error = suppressedErrorRef.current;
      suppressedErrorRef.current = null;
      reportError(error, error.kind);
    }
  }, [streaming, reportError]);

  /** Instantiate-stage errors: tolerated mid-stream, except security. */
  const reportRunError = useCallback(
    (error: unknown, kind: CodeExecutorErrorKind = "runtime") => {
      const err = toExecutorError(error, kind);
      if (tolerateInstantiateError(streamingRef.current, err.kind)) {
        showStreamingFallback(err);
        return;
      }
      reportError(err, err.kind);
    },
    [reportError, showStreamingFallback]
  );

  const handleRenderError = useCallback(
    (error: Error) => reportError(error, "runtime"),
    [reportError]
  );

  useEffect(() => {
    if (compiled && "error" in compiled) {
      const { error } = compiled;
      if (shouldTolerateStreamError(streaming, error.kind)) {
        showStreamingFallback(error);
      } else {
        reportError(error, error.kind);
      }
    }
  }, [compiled, reportError, streaming, showStreamingFallback]);

  // Open CDN connections early, while the sandbox iframe is still loading.
  useEffect(() => {
    if (!compiled || "error" in compiled || !autoResolvePackage) return;
    if (findMissingPackages(compiled.project, dependencies).length > 0) {
      preconnectCDN({ sandbox });
    }
  }, [compiled, dependencies, autoResolvePackage, sandbox]);

  // Load missing packages (and sandbox Tailwind) → evaluate modules.
  useEffect(() => {
    if (!compiled || "error" in compiled) return;

    const targetWindow = sandbox ? sandboxDocument?.defaultView : window;
    if (!targetWindow) {
      setState({ status: "loading", fetchingPackages: false });
      return;
    }

    const { project } = compiled;
    const missing = findMissingPackages(project, dependencies);
    if (missing.length > 0 && !autoResolvePackage) {
      reportRunError(
        `Module not found: ${missing.join(", ")}. Provide ${
          missing.length > 1 ? "them" : "it"
        } in config.dependencies or enable autoResolvePackage.`,
        "import"
      );
      return;
    }

    let cancelled = false;
    let instance: RuntimeInstance | null = null;

    const run = (packages: Record<string, any>) => {
      if (cancelled) return;
      try {
        instance = instantiateProject(project, {
          React,
          dependencies,
          packages,
          realm: targetWindow,
        });
        const entryFileName =
          project.modules.get(project.entry)?.fileName ?? project.entry;
        const Component = getEntryComponent(instance.exports, entryFileName, React);
        setState({ status: "ready", Component, runId: ++runCounter });
      } catch (error) {
        reportRunError(classifyInstantiateError(error));
      }
    };

    const tailwind =
      sandbox && enableTailwind ? loadSandboxTailwind(targetWindow.document) : null;
    const cached = peekPackages(missing, targetWindow, libraryPolicy?.versions);

    if (cached && (!tailwind || tailwind.done)) {
      run(cached);
    } else {
      // Mid-stream, keep the last good artifact up while packages load.
      if (!(streamingRef.current && lastGoodRef.current)) {
        setState({ status: "loading", fetchingPackages: !cached });
      }
      Promise.all([
        cached ?? resolvePackages(missing, targetWindow, libraryPolicy?.versions),
        tailwind?.ready,
      ]).then(
        ([packages]) => run(packages),
        (error) => {
          if (!cancelled) reportRunError(error, "import");
        }
      );
    }

    return () => {
      cancelled = true;
      instance?.dispose();
    };
  }, [
    compiled,
    dependencies,
    sandbox,
    sandboxDocument,
    enableTailwind,
    autoResolvePackage,
    libraryPolicy,
    reportRunError,
  ]);

  const unmountSandboxRoot = useCallback(() => {
    const current = rootRef.current;
    rootRef.current = null;
    if (current) {
      // Deferred: unmounting a root while React is rendering is not allowed.
      setTimeout(() => {
        current.root.unmount();
        current.node.remove();
      });
    }
  }, []);

  const sandboxDocumentRef = useRef<Document | null>(null);

  const handleSandboxLoad = useCallback(() => {
    const doc = iframeRef.current?.contentDocument;
    // Skip the initial about:blank document and repeat signals for one load.
    if (!doc?.defaultView || !doc.getElementById(SANDBOX_ROOT_ID)) return;
    if (doc === sandboxDocumentRef.current) return;
    sandboxDocumentRef.current = doc;
    prepareSandboxWindow(doc.defaultView);
    unmountSandboxRoot();
    setSandboxDocument(doc);
  }, [unmountSandboxRoot]);

  // The iframe can finish loading before hydration attaches onLoad (SSR).
  useEffect(() => {
    if (sandbox && iframeRef.current?.contentDocument?.readyState === "complete") {
      handleSandboxLoad();
    }
  }, [sandbox, handleSandboxLoad]);

  // preserveState: render through a component type whose identity never
  // changes, so hook state survives code edits (see createStableComponent).
  const stableRef = useRef<ReturnType<typeof createStableComponent> | null>(null);
  if (!stableRef.current) stableRef.current = createStableComponent();
  const stable = stableRef.current;
  if (state.status === "ready") stable.setLatest(state.Component);

  const artifact =
    state.status === "ready" ? (
      <ErrorBoundary
        key={preserveState ? "preserve" : state.runId}
        resetKey={state.runId}
        onError={handleRenderError}
        fallback={null}
      >
        {preserveState ? (
          <stable.Component {...componentProps} />
        ) : (
          <state.Component {...componentProps} />
        )}
      </ErrorBoundary>
    ) : null;

  // onReady: once per successful run, after the artifact has rendered.
  const lastReadyRunIdRef = useRef(0);
  useEffect(() => {
    if (state.status !== "ready") return;
    if (!shouldNotifyReady(lastReadyRunIdRef.current, state.runId)) return;
    lastReadyRunIdRef.current = state.runId;
    onReadyRef.current?.();
  }, [state]);

  // Render into the sandbox with the host's React DOM.
  useEffect(() => {
    if (!sandbox) {
      unmountSandboxRoot();
      sandboxDocumentRef.current = null;
      setSandboxDocument(null);
      return;
    }
    const mountPoint = sandboxDocument?.getElementById(SANDBOX_ROOT_ID);
    if (!mountPoint) return;

    if (!rootRef.current) {
      // A fresh node per root keeps StrictMode remounts from sharing a container.
      const node = sandboxDocument!.createElement("div");
      mountPoint.appendChild(node);
      rootRef.current = { root: createRoot(node), node };
    }
    rootRef.current.root.render(artifact);
    // `artifact` is rebuilt every render; re-rendering the sandbox root with
    // it is how props updates reach the artifact without recompiling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sandbox, sandboxDocument, state, componentProps, preserveState, unmountSandboxRoot]);

  useEffect(() => unmountSandboxRoot, [unmountSandboxRoot]);

  // Tailwind for non-sandboxed rendering is loaded into the host document.
  useEffect(() => {
    if (!enableTailwind || sandbox) return;
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-react-exe-tailwind="true"]'
    );
    if (existing) {
      const tailwind = (window as any).tailwind;
      if (tailwind?.config) {
        // Nudge the Play CDN to rescan for new classes.
        setTimeout(() => {
          tailwind.config = { ...tailwind.config };
        }, 100);
      }
      return;
    }
    const script = document.createElement("script");
    script.src = TAILWIND_CDN;
    script.setAttribute("data-react-exe-tailwind", "true");
    document.head.appendChild(script);
  }, [enableTailwind, sandbox]);

  // Auto-height / onResize: observe the artifact's content and report its
  // size; with autoHeight the iframe/container follows the content height.
  const containerRef = useRef<HTMLDivElement>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const lastSizeRef = useRef<CodeExecutorSize | null>(null);
  const wantsResize = autoHeight || !!onResize;
  useEffect(() => {
    if (!wantsResize || typeof ResizeObserver === "undefined") return;
    const target = sandbox
      ? sandboxDocument?.getElementById(SANDBOX_ROOT_ID)
      : containerRef.current;
    if (!target) return;
    const measure = () => {
      const size = measureContentSize(target as HTMLElement);
      if (size.height === 0) return;
      if (!sizeChanged(lastSizeRef.current, size)) return;
      lastSizeRef.current = size;
      if (autoHeight) setContentHeight(size.height);
      onResizeRef.current?.(size);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(target as Element);
    measure();
    return () => observer.disconnect();
  }, [wantsResize, autoHeight, sandbox, sandboxDocument, state]);

  const handleBypassSecurity = useCallback(() => {
    setBypassedFiles(debouncedFiles);
  }, [debouncedFiles]);

  const errorDetails = state.status === "error" && (
    <>
      {renderError ? (
        renderError(state.error)
      ) : (
        <pre style={errorTextStyle}>{state.error.message}</pre>
      )}
      {state.error.kind === "security" && state.error.bypassable && (
        <button
          onClick={handleBypassSecurity}
          style={bypassButtonStyle}
          title="Warning: Proceeding may expose you to security risks"
        >
          Continue Anyway (Not Recommended)
        </button>
      )}
    </>
  );

  const isFetchingPackages = state.status === "loading" && state.fetchingPackages;

  const streamingPlaceholder = state.status === "streaming" && (
    <div className="code-viewer-streaming" style={loadingStyle}>
      {renderPlaceholder ? (
        renderPlaceholder()
      ) : (
        <p style={{ margin: 0, fontSize: "14px" }}>Generating…</p>
      )}
    </div>
  );

  if (sandbox) {
    return (
      <div
        ref={containerRef}
        className={["code-viewer", containerClassName].filter(Boolean).join(" ")}
        style={{
          position: "relative",
          width: "100%",
          height: autoHeight ? "auto" : "100%",
          minHeight: autoHeight ? undefined : 360,
          display: "flex",
          flexDirection: "column",
          ...containerStyle,
        }}
      >
        <iframe
          ref={iframeRef}
          title="React-EXE Sandbox"
          sandbox="allow-scripts allow-same-origin"
          srcDoc={sandboxSrcDoc}
          onLoad={handleSandboxLoad}
          style={{
            width: "100%",
            height: autoHeight ? (contentHeight ?? 360) : "100%",
            flex: autoHeight ? "none" : 1,
            display: "block",
            border: "none",
            backgroundColor: "transparent",
          }}
        />
        {isFetchingPackages && (
          <div
            className="code-viewer-loading"
            style={{ ...loadingStyle, position: "absolute", inset: 0 }}
          >
            {loadingMessage}
          </div>
        )}
        {state.status === "streaming" && (
          <div style={{ position: "absolute", inset: 0 }}>{streamingPlaceholder}</div>
        )}
        {state.status === "error" && (
          <div
            className={["code-viewer-error", errorClassName].filter(Boolean).join(" ")}
            style={{
              position: "absolute",
              inset: 0,
              overflow: "auto",
              backgroundColor: "rgba(254, 242, 242, 0.97)",
              border: "1px solid #fee2e2",
              borderRadius: "4px",
              color: "#dc2626",
              padding: "16px",
              ...errorStyle,
            }}
          >
            <p style={{ margin: 0, fontWeight: 600 }}>Error</p>
            {errorDetails}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={["code-viewer", containerClassName].filter(Boolean).join(" ")}
      style={containerStyle}
    >
      <span style={{ display: "none", position: "absolute" }}>
        Powered by{" "}
        <a href="https://www.npmjs.com/package/react-exe" target="_blank" rel="noreferrer">
          React-EXE
        </a>
      </span>
      {isFetchingPackages && (
        <div className="code-viewer-loading" style={loadingStyle}>
          {loadingMessage}
        </div>
      )}
      {streamingPlaceholder}
      {state.status === "error" && (
        <div
          className={["code-viewer-error", errorClassName].filter(Boolean).join(" ")}
          style={{
            padding: "16px",
            backgroundColor: "#fef2f2",
            border: "1px solid #fee2e2",
            borderRadius: "4px",
            color: "#dc2626",
            ...errorStyle,
          }}
        >
          <p style={{ margin: 0, fontWeight: 500 }}>Error:</p>
          {errorDetails}
        </div>
      )}
      {artifact}
    </div>
  );
};

export default React.memo(CodeExecutor);
