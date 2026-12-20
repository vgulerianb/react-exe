import type { CodeFile } from "../types";
import {
  compileProject,
  deserializeProject,
  type CompiledProject,
  type SerializedProject,
} from "./compiler";

/**
 * Worker-based compilation.
 *
 * Sucrase is fast, but compiling a very large generated artifact (or
 * many files) on the main thread still janks the host UI. This module
 * runs the same compile in a Web Worker and falls back to the
 * main-thread compiler on *any* worker failure — unsupported
 * environment (SSR, tests), CSP blocking blob workers, CDN
 * unreachable, timeout, or a compile error (the fallback rethrows it
 * with the usual code frame). Callers never see a worker-specific
 * failure mode.
 *
 * The worker is a blob module that imports a pinned Sucrase build
 * from esm.sh (never latest). That keeps the published bundle a
 * single file with no separate worker asset for hosts to serve; the
 * trade-off is a network fetch on first worker use, which is why
 * `"auto"` mode only engages for large inputs.
 */

/** Pinned — never auto-resolve latest, same rule as libraryPolicy. */
export const WORKER_SUCRASE_URL = "https://esm.sh/sucrase@3.35.1";

/** `"auto"` engages the worker above this many bytes of source. */
export const WORKER_COMPILE_THRESHOLD_BYTES = 32 * 1024;

const WORKER_TIMEOUT_MS = 10_000;

export interface CompileRequest {
  id: number;
  files: CodeFile[];
}

export type CompileResponse =
  | { id: number; ok: true; project: SerializedProject }
  | { id: number; ok: false; error: string };

// Worker body, kept import-free so tests can execute it with a fake
// `transform`. It mirrors compiler.ts semantics: same transforms,
// classic JSX runtime, value-import detection, path normalization.
// If compiler.ts changes, change this too (tests pin the behaviour).
export const COMPILE_WORKER_BODY = `
var SCRIPT_EXTENSION = /\\.(tsx|ts|jsx|js|mjs|cjs)$/;
function normalizePath(path) {
  var segments = [];
  path.replace(SCRIPT_EXTENSION, "").split("/").forEach(function (segment) {
    if (segment === "" || segment === ".") return;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  });
  return segments.join("/");
}
function isRelative(specifier) {
  return specifier.indexOf("./") === 0 || specifier.indexOf("../") === 0 ||
    specifier.indexOf("/") === 0 || specifier === "." || specifier === "..";
}
var SOURCE_IMPORT = /\\b(?:import|export)\\s[^;'"\`]*?\\bfrom\\s*(['"])(.+?)\\1|\\bimport\\s*(['"])(.+?)\\3|\\bimport\\s*\\(\\s*(['"])(.+?)\\5\\s*\\)/g;
var OUTPUT_REQUIRE = /\\brequire\\(\\s*(['"])(.+?)\\1\\s*\\)/g;
function findImports(source, output) {
  var declared = {};
  var match;
  SOURCE_IMPORT.lastIndex = 0;
  while ((match = SOURCE_IMPORT.exec(source))) {
    declared[match[2] || match[4] || match[6]] = true;
  }
  var imports = [];
  OUTPUT_REQUIRE.lastIndex = 0;
  while ((match = OUTPUT_REQUIRE.exec(output))) {
    if (declared[match[2]] && imports.indexOf(match[2]) === -1) imports.push(match[2]);
  }
  return imports;
}
function compile(files) {
  if (!files.length) throw new Error("No code to execute");
  var modules = [];
  var bareImports = [];
  files.forEach(function (file) {
    var kind = /\\.css$/i.test(file.name) ? "css" : /\\.json$/i.test(file.name) ? "json" : "script";
    var code = file.content;
    if (kind === "script") {
      var transforms = /\\.(ts|mts|cts)$/.test(file.name)
        ? ["typescript", "imports"]
        : ["typescript", "jsx", "imports"];
      try {
        code = transform(file.content, {
          transforms: transforms,
          filePath: file.name,
          jsxRuntime: "classic",
          production: true,
          disableESTransforms: true,
        }).code;
      } catch (error) {
        throw new Error(file.name + ": " + String(error && error.message || error).replace(/^Error transforming [^:]+: /, ""));
      }
      findImports(file.content, code).forEach(function (specifier) {
        if (!isRelative(specifier) && bareImports.indexOf(specifier) === -1) {
          bareImports.push(specifier);
        }
      });
    } else if (kind === "json") {
      try { JSON.parse(file.content); }
      catch (error) { throw new Error(file.name + ": " + error.message); }
    }
    modules.push([normalizePath(file.name), { fileName: file.name, kind: kind, code: code }]);
  });
  var entryFile = files.filter(function (f) { return f.isEntry; })[0] || files[0];
  return { modules: modules, entry: normalizePath(entryFile.name), bareImports: bareImports };
}
addEventListener("message", function (event) {
  var id = event.data && event.data.id;
  try {
    postMessage({ id: id, ok: true, project: compile(event.data.files) });
  } catch (error) {
    postMessage({ id: id, ok: false, error: String(error && error.message || error) });
  }
});
`;

/** Full worker module source: pinned Sucrase import + body. */
export const createCompileWorkerSource = (
  sucraseUrl: string = WORKER_SUCRASE_URL
): string =>
  `import { transform } from ${JSON.stringify(sucraseUrl)};\n${COMPILE_WORKER_BODY}`;

export const shouldCompileInWorker = (
  mode: boolean | "auto" | undefined,
  files: CodeFile[],
  workerSupported: boolean
): boolean => {
  if (!workerSupported || mode === false) return false;
  if (mode === true) return true;
  const bytes = files.reduce((sum, file) => sum + file.content.length, 0);
  return bytes > WORKER_COMPILE_THRESHOLD_BYTES;
};

const workerSupported = (): boolean =>
  typeof Worker !== "undefined" &&
  typeof Blob !== "undefined" &&
  typeof URL !== "undefined" &&
  typeof URL.createObjectURL === "function";

interface PendingRequest {
  resolve: (project: CompiledProject) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let worker: Worker | null = null;
let workerBroken = false;
let nextId = 0;
const pending = new Map<number, PendingRequest>();

const failAllPending = (error: Error) => {
  pending.forEach(({ reject, timer }) => {
    clearTimeout(timer);
    reject(error);
  });
  pending.clear();
};

const getWorker = (): Worker => {
  if (worker) return worker;
  const url = URL.createObjectURL(
    new Blob([createCompileWorkerSource()], { type: "text/javascript" })
  );
  try {
    worker = new Worker(url, { type: "module" });
  } finally {
    URL.revokeObjectURL(url);
  }
  worker.addEventListener("message", (event: MessageEvent<CompileResponse>) => {
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    clearTimeout(entry.timer);
    if (event.data.ok) entry.resolve(deserializeProject(event.data.project));
    else entry.reject(new Error(event.data.error));
  });
  worker.addEventListener("error", () => {
    // CSP, CDN, or runtime failure: never try this worker again.
    workerBroken = true;
    worker?.terminate();
    worker = null;
    failAllPending(new Error("Compile worker failed"));
  });
  return worker;
};

const compileInWorker = (files: CodeFile[]): Promise<CompiledProject> =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("Compile worker timed out"));
    }, WORKER_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    try {
      getWorker().postMessage({ id, files } satisfies CompileRequest);
    } catch (error) {
      pending.delete(id);
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

/**
 * Compiles files, in a worker when `mode` says so and the environment
 * supports it, otherwise (and on any worker failure) on the main
 * thread. Compile errors always surface from the main-thread compiler
 * so messages keep their code frames.
 */
export const compileProjectAsync = async (
  files: CodeFile[],
  mode: boolean | "auto" | undefined = "auto"
): Promise<CompiledProject> => {
  if (!workerBroken && shouldCompileInWorker(mode, files, workerSupported())) {
    try {
      return await compileInWorker(files);
    } catch {
      // Fall through: main-thread compile either succeeds or throws
      // the real, framed compile error.
    }
  }
  return compileProject(files);
};
