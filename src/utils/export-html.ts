import { compileProject } from "./compiler";
import { findMissingPackages } from "./runtime";
import { capabilityCspMetaTag, validateArtifact } from "./capabilities";
import {
  CodeExecutorError,
  type CapabilityManifest,
  type CodeFile,
  type LibraryPolicy,
} from "../types";
import { applyLibraryPin } from "./libraries";

/**
 * Static single-file HTML export.
 *
 * The artifact is compiled at export time (Sucrase, same as the live
 * runtime) and embedded as CommonJS modules plus a tiny module runtime,
 * so the exported file needs no compiler and no build step to open.
 *
 * Two runtime modes:
 * - Default (CDN): React, ReactDOM and any imported libraries load from
 *   esm.sh via an import map. Single file, but needs network on first open.
 * - Offline: pass `runtimeScripts` (e.g. the React + ReactDOM UMD builds
 *   as strings) and, for any imported library, `externalGlobals` mapping
 *   the specifier to a global those scripts provide. The result makes
 *   zero network requests except hosts declared in `capabilities.network`.
 *
 * Egress is deny-by-default in both modes: the file carries a CSP that
 * only allows declared network hosts (plus esm.sh in CDN mode, and the
 * Tailwind CDN if enabled). If the code reaches an undeclared host,
 * export throws instead of silently shipping a broken/blocked file —
 * declare it in `capabilities.network` or pass `allowUndeclaredNetwork`.
 */
export interface ExportToHtmlOptions {
  /** Document title. Default: "React-EXE artifact". */
  title?: string;
  /** Props for the artifact component. Must be JSON-serializable. */
  props?: Record<string, unknown>;
  /**
   * Capability manifest. Libraries/network the artifact uses must be
   * declared here. Without it, imported libraries are allowed (via CDN)
   * but network egress is still denied by default.
   */
  capabilities?: CapabilityManifest;
  /**
   * Pin/allowlist CDN library versions in the exported import map.
   * `strict: true` blocks export when a library has no pinned version
   * instead of shipping an auto-resolve-latest URL.
   */
  libraryPolicy?: LibraryPolicy;
  /** Load Tailwind Play CDN in the exported file (needs network). */
  enableTailwind?: boolean;
  /**
   * Inline classic scripts providing `window.React` / `window.ReactDOM`
   * globals (UMD builds). Providing these switches to offline mode:
   * no CDN import map is emitted.
   */
  runtimeScripts?: string[];
  /**
   * Offline mode: map an import specifier to the global name a runtime
   * script provides, e.g. `{ "framer-motion": "Motion" }`.
   */
  externalGlobals?: Record<string, string>;
  /** Ship anyway when code reaches undeclared hosts (CSP allows https/wss). */
  allowUndeclaredNetwork?: boolean;
  /** `<html lang>`. Default: "en". */
  lang?: string;
}

const REACT_CDN = "https://esm.sh/react@18.3.1";
const REACT_DOM_CDN = "https://esm.sh/react-dom@18.3.1";

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** JSON safe to inline in a <script> tag. */
const inlineJson = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");

// Mini module runtime embedded in the exported file. Mirrors the live
// runtime's semantics (local files, CSS/JSON modules, entry selection)
// without depending on it. Written without template literals so it can
// be embedded verbatim.
const BOOT_RUNTIME = `
function __normalizePath(path) {
  var segments = [];
  path.replace(/\\.(tsx|ts|jsx|js|mjs|cjs)$/, "").split("/").forEach(function (segment) {
    if (segment === "" || segment === ".") return;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  });
  return segments.join("/");
}
function __isRelative(specifier) {
  return specifier.indexOf("./") === 0 || specifier.indexOf("../") === 0 ||
    specifier.indexOf("/") === 0 || specifier === "." || specifier === "..";
}
function __boot(project, React, createRoot, externals, props) {
  var cache = {};
  function findLocal(specifier, importer) {
    var base, candidates;
    if (__isRelative(specifier)) {
      var dir = specifier.indexOf("/") === 0 ? "" : importer.split("/").slice(0, -1).join("/");
      base = __normalizePath(dir + "/" + specifier);
      candidates = [base, base + "/index"];
    } else {
      base = __normalizePath(specifier.replace(/^[@~]\\//, ""));
      candidates = [base, base + "/index", "src/" + base, "src/" + base + "/index"];
    }
    for (var i = 0; i < candidates.length; i++) {
      if (project.modules[candidates[i]]) return candidates[i];
    }
    return null;
  }
  function requireFrom(importer) {
    return function (specifier) {
      if (specifier === "react") return React;
      if (externals[specifier]) return externals[specifier];
      var local = findLocal(specifier, importer);
      if (local) return load(local);
      throw new Error('Module not found: "' + specifier + '" (imported from ' + importer + ")");
    };
  }
  function load(key) {
    if (cache[key]) return cache[key].exports;
    var compiled = project.modules[key];
    if (!compiled) throw new Error('Module not found: "' + key + '"');
    var module = { exports: {} };
    cache[key] = module;
    if (compiled.kind === "json") {
      module.exports = JSON.parse(compiled.code);
    } else if (compiled.kind === "css") {
      var style = document.createElement("style");
      style.textContent = compiled.code;
      document.head.appendChild(style);
    } else {
      var factory = new Function("module", "exports", "require", "React", compiled.code);
      factory(module, module.exports, requireFrom(key), React);
    }
    return module.exports;
  }
  var exports = load(project.entry);
  var candidate = exports && (exports.default !== undefined ? exports.default : exports.App);
  var Component = null;
  if (candidate !== undefined && candidate !== null) {
    Component = React.isValidElement(candidate)
      ? function () { return candidate; }
      : candidate;
  } else if (typeof exports === "function") {
    Component = exports;
  } else if (exports) {
    var named = Object.keys(exports).filter(function (key) {
      return /^[A-Z]/.test(key) && typeof exports[key] === "function";
    });
    if (named.length === 1) Component = exports[named[0]];
  }
  if (!Component) throw new Error("Artifact must default-export a React component.");
  createRoot(document.getElementById("root")).render(React.createElement(Component, props));
}
function __showError(error) {
  var pre = document.createElement("pre");
  pre.style.cssText = "padding:16px;color:#dc2626;white-space:pre-wrap;font-family:system-ui";
  pre.textContent = "Error: " + (error && error.message ? error.message : String(error));
  document.getElementById("root").appendChild(pre);
}
`;

export const exportToHtml = (
  code: string | CodeFile[],
  options: ExportToHtmlOptions = {}
): string => {
  const files: CodeFile[] = Array.isArray(code)
    ? code
    : [{ name: "index.tsx", content: code, isEntry: true }];
  const offline = !!options.runtimeScripts?.length;
  const externalGlobals = options.externalGlobals ?? {};

  let project;
  try {
    project = compileProject(files);
  } catch (error) {
    throw new CodeExecutorError(
      "compile",
      error instanceof Error ? error.message : String(error),
      { cause: error }
    );
  }

  const provided: Record<string, unknown> = {};
  Object.keys(externalGlobals).forEach((key) => (provided[key] = true));
  const missing = findMissingPackages(project, provided);

  if (offline && missing.length > 0) {
    throw new CodeExecutorError(
      "import",
      `Offline export cannot resolve ${missing
        .map((specifier) => `"${specifier}"`)
        .join(", ")}. Provide them via externalGlobals + runtimeScripts, ` +
        `or export without runtimeScripts to load them from the CDN.`,
      { bypassable: false }
    );
  }

  // Deny-by-default egress: validate against the declared manifest, or
  // (no manifest) allow the imported libraries but no network.
  // No manifest: allow whatever libraries the source imports (the
  // validator sees unused imports the compiler drops, so collect from
  // it rather than from the compiled project), but no network.
  const manifest: CapabilityManifest = options.capabilities ?? {
    libraries: validateArtifact(files, {}).imports,
    network: [],
  };
  const validation = validateArtifact(files, manifest, {
    providedLibraries: Object.keys(externalGlobals),
    libraryPolicy: options.libraryPolicy,
  });
  const blocking = validation.issues.filter(
    (issue) =>
      issue.severity === "error" &&
      !(options.allowUndeclaredNetwork && issue.kind === "undeclared-network")
  );
  if (blocking.length > 0) {
    throw new CodeExecutorError(
      "security",
      `Export blocked by capability manifest:\n` +
        blocking.map((issue) => `- ${issue.message}`).join("\n"),
      { bypassable: false }
    );
  }

  let propsJson = "{}";
  if (options.props) {
    try {
      propsJson = inlineJson(options.props);
    } catch {
      throw new CodeExecutorError(
        "runtime",
        "exportToHtml props must be JSON-serializable.",
        { bypassable: false }
      );
    }
  }

  const modules: Record<string, { fileName: string; kind: string; code: string }> = {};
  project.modules.forEach((mod, key) => {
    modules[key] = { fileName: mod.fileName, kind: mod.kind, code: mod.code };
  });
  const projectJson = inlineJson({ entry: project.entry, modules });

  const csp = capabilityCspMetaTag(manifest, {
    allowLibraryCdn: !offline,
    allowTailwind: !!options.enableTailwind,
    allowAnyNetwork: !!options.allowUndeclaredNetwork,
  });

  const title = escapeHtml(options.title ?? "React-EXE artifact");
  const tailwindTag = options.enableTailwind
    ? `<script src="https://cdn.tailwindcss.com"></script>`
    : "";

  let boot: string;
  if (offline) {
    const runtimeTags = options
      .runtimeScripts!.map(
        (script) => `<script>${script.replace(/<\/script/gi, "<\\/script")}</script>`
      )
      .join("\n");
    const globalsJson = inlineJson(externalGlobals);
    boot =
      `${runtimeTags}\n<script>\n${BOOT_RUNTIME}\n` +
      `try {\n` +
      `  var __externals = {};\n` +
      `  var __globals = ${globalsJson};\n` +
      `  Object.keys(__globals).forEach(function (specifier) {\n` +
      `    __externals[specifier] = window[__globals[specifier]];\n` +
      `  });\n` +
      `  __externals["react-dom"] = window.ReactDOM;\n` +
      `  __externals["react-dom/client"] = window.ReactDOM;\n` +
      `  __externals["react/jsx-runtime"] = { Fragment: window.React.Fragment, jsx: function (type, props, key) { var p = {}; Object.keys(props || {}).forEach(function (k) { p[k] = props[k]; }); if (key !== undefined) p.key = key; return window.React.createElement(type, p); } };\n` +
      `  __externals["react/jsx-runtime"].jsxs = __externals["react/jsx-runtime"].jsx;\n` +
      `  __boot(${projectJson}, window.React, window.ReactDOM.createRoot, __externals, ${propsJson});\n` +
      `} catch (error) { __showError(error); }\n</script>`;
  } else {
    const imports: Record<string, string> = {
      react: REACT_CDN,
      "react-dom": REACT_DOM_CDN,
      "react-dom/client": `${REACT_DOM_CDN}/client`,
      "react/jsx-runtime": `${REACT_CDN}/jsx-runtime`,
    };
    missing.forEach((specifier) => {
      const resolved = applyLibraryPin(
        specifier,
        options.libraryPolicy?.versions
      );
      imports[specifier] =
        `https://esm.sh/${resolved}?external=react,react-dom&target=es2022`;
    });
    const importMap = inlineJson({ imports });
    const missingJson = inlineJson(missing);
    boot =
      `<script type="importmap">${importMap}</script>\n` +
      `<script type="module">\n${BOOT_RUNTIME}\n` +
      `try {\n` +
      `  const React = (await import("react")).default;\n` +
      `  const { createRoot } = await import("react-dom/client");\n` +
      `  const externals = { "react-dom": await import("react-dom"), "react-dom/client": { createRoot }, "react/jsx-runtime": await import("react/jsx-runtime") };\n` +
      `  for (const specifier of ${missingJson}) {\n` +
      `    externals[specifier] = await import(specifier);\n` +
      `  }\n` +
      `  __boot(${projectJson}, React, createRoot, externals, ${propsJson});\n` +
      `} catch (error) { __showError(error); }\n</script>`;
  }

  return (
    `<!DOCTYPE html>\n<html lang="${escapeHtml(options.lang ?? "en")}">\n<head>\n` +
    `<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `${csp}\n<title>${title}</title>\n` +
    `<style>body{margin:0;font-family:system-ui;color:#0f172a}</style>\n` +
    `${tailwindTag}\n</head>\n<body>\n<div id="root"></div>\n${boot}\n</body>\n</html>\n`
  );
};
