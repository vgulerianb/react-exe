import type { LibraryPolicy, ValidationIssue } from "../types";

/**
 * Library pinning + allowlist for CDN-resolved packages.
 *
 * Without a policy, `import { format } from "date-fns"` loads whatever
 * esm.sh currently serves as latest — convenient in a playground,
 * unacceptable in production: the same artifact can change behaviour
 * (or break) overnight with no code change on either side.
 *
 * A `LibraryPolicy` gives the host three controls:
 * - `versions`: pin a package root to a host-chosen version. The pin
 *   wins over any version written in the artifact's import, and applies
 *   to sub-path imports (`date-fns/format` → `date-fns@3.6.0/format`).
 * - `allowlist`: only these packages may load from the CDN at all.
 * - `strict`: block any CDN library that has neither a host pin nor an
 *   explicit version in the import — never auto-resolve latest.
 */

export interface ParsedSpecifier {
  /** Package root, e.g. `date-fns` or `@radix-ui/react-dialog`. */
  root: string;
  /** Version written in the specifier (`date-fns@3/format` → `3`). */
  version?: string;
  /** Sub-path after the root, without leading slash ("" if none). */
  subpath: string;
}

export const parseSpecifier = (specifier: string): ParsedSpecifier => {
  const parts = specifier.split("/");
  const rootCount = specifier.startsWith("@") ? 2 : 1;
  const rootParts = parts.slice(0, rootCount);
  const last = rootParts[rootParts.length - 1] ?? "";
  const at = last.lastIndexOf("@");
  let version: string | undefined;
  if (at > 0) {
    version = last.slice(at + 1) || undefined;
    rootParts[rootParts.length - 1] = last.slice(0, at);
  }
  return {
    root: rootParts.join("/"),
    version,
    subpath: parts.slice(rootCount).join("/"),
  };
};

const EXEMPT_ROOTS = new Set(["react", "react-dom"]);

/** react/react-dom come from the host; pinning policy never applies. */
export const isExemptLibrary = (specifier: string): boolean =>
  EXEMPT_ROOTS.has(parseSpecifier(specifier).root);

/**
 * Applies the host pin for a specifier's package root, if any.
 * `applyLibraryPin("date-fns/format", { "date-fns": "3.6.0" })`
 * → `"date-fns@3.6.0/format"`. Unpinned specifiers pass through.
 */
export const applyLibraryPin = (
  specifier: string,
  versions?: Record<string, string>
): string => {
  if (!versions || isExemptLibrary(specifier)) return specifier;
  const { root, subpath } = parseSpecifier(specifier);
  const pin = versions[root];
  if (!pin) return specifier;
  return `${root}@${pin}${subpath ? `/${subpath}` : ""}`;
};

/** True when the specifier carries a version or the host pinned it. */
export const isPinnedSpecifier = (
  specifier: string,
  versions?: Record<string, string>
): boolean => {
  if (isExemptLibrary(specifier)) return true;
  const { root, version } = parseSpecifier(specifier);
  return !!version || !!versions?.[root];
};

const allowlistMatches = (specifier: string, allowlist: string[]): boolean =>
  allowlist.some((entry) => {
    if (entry.endsWith("/*")) return specifier.startsWith(entry.slice(0, -1));
    return (
      specifier === entry ||
      specifier.startsWith(`${entry}/`) ||
      parseSpecifier(specifier).root === parseSpecifier(entry).root
    );
  });

export interface LibraryPolicyOptions {
  /**
   * Specifiers the host provides via `config.dependencies`; exempt
   * from pinning/allowlist (the host controls the module directly).
   * Keys ending in `/*` match sub-paths.
   */
  providedLibraries?: string[];
  file?: string;
}

/**
 * Checks bare import specifiers against a library policy. Returns
 * error-severity issues for allowlist/strict violations; empty when
 * the policy is absent or satisfied.
 */
export const checkLibraryPolicy = (
  specifiers: string[],
  policy: LibraryPolicy | undefined,
  options: LibraryPolicyOptions = {}
): ValidationIssue[] => {
  if (!policy || (!policy.allowlist && !policy.strict)) return [];
  const provided = options.providedLibraries ?? [];
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();

  for (const specifier of specifiers) {
    if (seen.has(specifier) || isExemptLibrary(specifier)) continue;
    seen.add(specifier);
    if (allowlistMatches(specifier, provided)) continue;

    if (policy.allowlist && !allowlistMatches(specifier, policy.allowlist)) {
      issues.push({
        kind: "undeclared-library",
        severity: "error",
        file: options.file,
        target: specifier,
        message:
          `import "${specifier}" is not in libraryPolicy.allowlist ` +
          `(${policy.allowlist.join(", ") || "empty"}).`,
      });
      continue;
    }
    if (policy.strict && !isPinnedSpecifier(specifier, policy.versions)) {
      const { root } = parseSpecifier(specifier);
      issues.push({
        kind: "unpinned-library",
        severity: "error",
        file: options.file,
        target: specifier,
        message:
          `import "${specifier}" has no pinned version and ` +
          `libraryPolicy.strict forbids auto-resolving latest. ` +
          `Pin it via libraryPolicy.versions["${root}"] or write an ` +
          `explicit version in the import.`,
      });
    }
  }
  return issues;
};
