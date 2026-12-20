import type {
  CapabilityManifest,
  CodeFile,
  LibraryPolicy,
  ValidationIssue,
  ValidationResult,
} from "../types";
import { checkLibraryPolicy } from "./libraries";

/**
 * Capability manifest validation + deny-by-default egress CSP.
 *
 * The validator is a pre-flight static scan: it flags literal imports and
 * network calls that the manifest does not declare. It is not a proof —
 * computed URLs (`fetch(base + path)`) can only be warned about — so the
 * CSP built by `buildCapabilityCsp` is the enforcement layer in the
 * sandbox iframe and in exported HTML. The two are designed to be used
 * together: validator for a clear error message, CSP for the boundary.
 */

const ALWAYS_ALLOWED_LIBRARIES = new Set([
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
]);

const isRelativeSpecifier = (specifier: string) =>
  specifier.startsWith("./") ||
  specifier.startsWith("../") ||
  specifier.startsWith("/") ||
  specifier === "." ||
  specifier === "..";

/** `date-fns@3/format` → `date-fns`; `@scope/pkg@1/x` → `@scope/pkg`. */
export const packageRoot = (specifier: string): string => {
  const parts = specifier.split("/");
  const rootParts = specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1);
  const last = rootParts[rootParts.length - 1];
  const at = last.lastIndexOf("@");
  if (at > 0) rootParts[rootParts.length - 1] = last.slice(0, at);
  return rootParts.join("/");
};

const libraryDeclared = (specifier: string, declared: string[]): boolean =>
  declared.some((entry) => {
    if (entry.endsWith("/*")) return specifier.startsWith(entry.slice(0, -1));
    return (
      specifier === entry ||
      specifier.startsWith(`${entry}/`) ||
      packageRoot(specifier) === packageRoot(entry)
    );
  });

/** Normalizes a manifest network entry to a bare host (`*.` kept). */
export const normalizeNetworkHost = (entry: string): string => {
  const trimmed = entry.trim().toLowerCase();
  if (trimmed === "self" || trimmed === "'self'") return "self";
  try {
    return new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`).host;
  } catch {
    return trimmed.replace(/\/.*$/, "");
  }
};

const hostDeclared = (host: string, declared: string[]): boolean =>
  declared.some((entry) => {
    const normalized = normalizeNetworkHost(entry);
    if (normalized === host) return true;
    if (normalized.startsWith("*.")) {
      const suffix = normalized.slice(1); // ".example.com"
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    return false;
  });

const STATIC_IMPORT =
  /\b(?:import|export)\s[^;'"`]*?\bfrom\s*(['"])(.+?)\1|\bimport\s*(['"])(.+?)\3/g;
const DYNAMIC_IMPORT_LITERAL = /\bimport\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g;
const DYNAMIC_IMPORT_EXPR = /\bimport\s*\(\s*(?![\s'"`])/g;
// fetch / EventSource / WebSocket / sendBeacon with a literal URL, and
// XMLHttpRequest .open(method, url).
const NETWORK_LITERAL =
  /\b(?:fetch|EventSource|WebSocket)\s*\(\s*(['"`])([^'"`]+)\1|\bnavigator\s*\.\s*sendBeacon\s*\(\s*(['"`])([^'"`]+)\3|\.\s*open\s*\(\s*(['"`])[^'"`]*\5\s*,\s*(['"`])([^'"`]+)\6/g;
const NETWORK_EXPR =
  /\b(?:fetch|EventSource|WebSocket)\s*\(\s*(?![\s'"`])|\bnavigator\s*\.\s*sendBeacon\s*\(\s*(?![\s'"`])/g;
const URL_LITERAL = /\b(?:https?|wss?):\/\/([A-Za-z0-9.-]+(?::\d+)?)/g;

const isUrlSpecifier = (specifier: string) =>
  /^(?:https?|wss?):\/\//i.test(specifier) || specifier.startsWith("//");

const hostOfUrl = (url: string): string | null => {
  try {
    return new URL(url.startsWith("//") ? `https:${url}` : url).host.toLowerCase();
  } catch {
    return null;
  }
};

export interface ValidateOptions {
  /**
   * Specifiers the host provides via `config.dependencies`; these count
   * as declared libraries (the host handing over a module is a
   * declaration). Keys ending in `/*` match sub-paths.
   */
  providedLibraries?: string[];
  /**
   * Library pinning/allowlist policy, checked against the same imports.
   * `allowlist` here intersects with `manifest.libraries` (both must
   * allow a package); `strict` blocks unpinned CDN libraries.
   */
  libraryPolicy?: LibraryPolicy;
}

/**
 * Pre-flight check of artifact code against a capability manifest.
 * Pure and synchronous; safe to run on a server before rendering.
 */
export const validateArtifact = (
  code: string | CodeFile[],
  manifest: CapabilityManifest,
  options: ValidateOptions = {}
): ValidationResult => {
  const files: CodeFile[] = Array.isArray(code)
    ? code
    : [{ name: "index.tsx", content: code, isEntry: true }];
  const declaredLibraries = [
    ...(manifest.libraries ?? []),
    ...(options.providedLibraries ?? []),
  ];
  const declaredNetwork = manifest.network ?? [];

  const issues: ValidationIssue[] = [];
  const imports = new Set<string>();
  const networkHosts = new Set<string>();

  const checkLibrary = (specifier: string, file: string) => {
    if (isRelativeSpecifier(specifier)) return;
    if (isUrlSpecifier(specifier)) {
      checkNetworkUrl(specifier, file, `import "${specifier}"`);
      return;
    }
    if (ALWAYS_ALLOWED_LIBRARIES.has(specifier)) return;
    imports.add(specifier);
    if (!libraryDeclared(specifier, declaredLibraries)) {
      issues.push({
        kind: "undeclared-library",
        severity: "error",
        file,
        target: specifier,
        message:
          `${file}: import "${specifier}" is not declared in ` +
          `capabilities.libraries.`,
      });
    }
  };

  const checkNetworkUrl = (url: string, file: string, what: string) => {
    if (/^(?:data|blob):/i.test(url)) return;
    const host = hostOfUrl(url);
    if (!host && url.includes("${")) {
      // Template literal with a computed host: cannot check statically.
      issues.push({
        kind: "dynamic-network",
        severity: "warning",
        file,
        target: url,
        message:
          `${file}: ${what} uses a computed URL ("${url}") that cannot ` +
          `be checked statically; the CSP is the boundary.`,
      });
      return;
    }
    if (!host) {
      // Relative URL: same-origin egress, needs an explicit "self".
      if (!declaredNetwork.some((e) => normalizeNetworkHost(e) === "self")) {
        issues.push({
          kind: "undeclared-network",
          severity: "error",
          file,
          target: url,
          message:
            `${file}: ${what} uses relative URL "${url}" but "self" is ` +
            `not declared in capabilities.network.`,
        });
      }
      return;
    }
    networkHosts.add(host);
    if (!hostDeclared(host, declaredNetwork)) {
      issues.push({
        kind: "undeclared-network",
        severity: "error",
        file,
        target: host,
        message:
          `${file}: ${what} reaches host "${host}" which is not ` +
          `declared in capabilities.network.`,
      });
    }
  };

  for (const file of files) {
    if (/\.(css|json)$/i.test(file.name)) continue;
    const source = file.content;

    for (const match of source.matchAll(STATIC_IMPORT)) {
      checkLibrary(match[2] ?? match[4], file.name);
    }
    for (const match of source.matchAll(DYNAMIC_IMPORT_LITERAL)) {
      checkLibrary(match[2], file.name);
    }
    for (const match of source.matchAll(NETWORK_LITERAL)) {
      checkNetworkUrl(match[2] ?? match[4] ?? match[7], file.name, "network call");
    }
    // Any other literal URL (img src, <a href>, CSS url in JS strings...)
    // is egress the CSP would block; flag it here for a clear message.
    for (const match of source.matchAll(URL_LITERAL)) {
      const host = match[1].toLowerCase();
      if (networkHosts.has(host)) continue;
      // Library CDNs reached via import are checked as libraries above.
      networkHosts.add(host);
      if (!hostDeclared(host, declaredNetwork)) {
        issues.push({
          kind: "undeclared-network",
          severity: "error",
          file: file.name,
          target: host,
          message:
            `${file.name}: URL host "${host}" is not declared in ` +
            `capabilities.network.`,
        });
      }
    }
    if (DYNAMIC_IMPORT_EXPR.test(source)) {
      issues.push({
        kind: "dynamic-import",
        severity: "warning",
        file: file.name,
        message:
          `${file.name}: dynamic import() with a computed specifier ` +
          `cannot be checked statically; the CSP is the boundary.`,
      });
    }
    DYNAMIC_IMPORT_EXPR.lastIndex = 0;
    if (NETWORK_EXPR.test(source)) {
      issues.push({
        kind: "dynamic-network",
        severity: "warning",
        file: file.name,
        message:
          `${file.name}: network call with a computed URL cannot be ` +
          `checked statically; the CSP is the boundary.`,
      });
    }
    NETWORK_EXPR.lastIndex = 0;
  }

  issues.push(
    ...checkLibraryPolicy(Array.from(imports), options.libraryPolicy, {
      providedLibraries: options.providedLibraries,
    })
  );

  return {
    ok: !issues.some((issue) => issue.severity === "error"),
    issues,
    imports: Array.from(imports).sort(),
    networkHosts: Array.from(networkHosts).sort(),
  };
};

export interface CspOptions {
  /** Allow the esm.sh/jsDelivr CDNs for declared libraries. */
  allowLibraryCdn?: boolean;
  /** Allow cdn.tailwindcss.com (host enabled Tailwind explicitly). */
  allowTailwind?: boolean;
  /**
   * Allow `data:` module scripts. Needed in the sandbox iframe, whose
   * import map points react* at data: shim modules. Default: false.
   */
  allowDataScripts?: boolean;
  /** Allow any https/wss egress (explicit opt-out of deny-by-default). */
  allowAnyNetwork?: boolean;
}

const CDN_SCRIPT_SOURCES = ["https://esm.sh", "https://cdn.jsdelivr.net"];
const TAILWIND_SOURCE = "https://cdn.tailwindcss.com";

/**
 * Deny-by-default CSP for a manifest: nothing loads or connects except
 * inline code/styles (the artifact itself), declared network hosts, and
 * the CDNs the host explicitly enabled. Used as a `<meta>` CSP in the
 * sandbox srcdoc and in exported HTML.
 */
export const buildCapabilityCsp = (
  manifest: CapabilityManifest,
  options: CspOptions = {}
): string => {
  const hosts = (manifest.network ?? []).map(normalizeNetworkHost);
  const connect = new Set<string>();
  const media = new Set<string>(["data:", "blob:"]);
  for (const host of hosts) {
    if (host === "self") {
      connect.add("'self'");
      media.add("'self'");
    } else {
      connect.add(`https://${host}`);
      connect.add(`wss://${host}`);
      media.add(`https://${host}`);
    }
  }
  if (options.allowLibraryCdn) {
    CDN_SCRIPT_SOURCES.forEach((src) => connect.add(src));
  }
  if (options.allowTailwind) connect.add(TAILWIND_SOURCE);
  if (options.allowAnyNetwork) {
    connect.add("https:");
    connect.add("wss:");
    media.add("https:");
  }

  const script = new Set<string>(["'unsafe-inline'"]);
  if (options.allowDataScripts) script.add("data:");
  if (options.allowLibraryCdn) CDN_SCRIPT_SOURCES.forEach((src) => script.add(src));
  if (options.allowTailwind) script.add(TAILWIND_SOURCE);

  const style = new Set<string>(["'unsafe-inline'"]);
  if (options.allowLibraryCdn) CDN_SCRIPT_SOURCES.forEach((src) => style.add(src));
  if (options.allowTailwind) style.add(TAILWIND_SOURCE);

  const directives: Array<[string, string[]]> = [
    ["default-src", ["'none'"]],
    ["script-src", Array.from(script)],
    ["style-src", Array.from(style)],
    ["connect-src", connect.size ? Array.from(connect) : ["'none'"]],
    ["img-src", Array.from(media)],
    ["font-src", Array.from(media)],
    ["media-src", Array.from(media)],
    ["worker-src", ["blob:"]],
    ["frame-src", ["'none'"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'none'"]],
    ["form-action", connect.size ? Array.from(connect) : ["'none'"]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(" ")}`).join("; ");
};

/** `<meta http-equiv="Content-Security-Policy">` tag for a manifest. */
export const capabilityCspMetaTag = (
  manifest: CapabilityManifest,
  options: CspOptions = {}
): string =>
  `<meta http-equiv="Content-Security-Policy" content="${buildCapabilityCsp(
    manifest,
    options
  ).replace(/"/g, "&quot;")}">`;
