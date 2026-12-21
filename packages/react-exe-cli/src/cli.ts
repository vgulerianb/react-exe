import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { validateArtifact, exportToHtml } from "./react-exe";
import type { CapabilityManifest, LibraryPolicy } from "./react-exe";

export interface CliConfig {
  capabilities?: CapabilityManifest;
  libraryPolicy?: LibraryPolicy;
  title?: string;
  enableTailwind?: boolean;
}

export interface CliIo {
  readFile: (path: string) => string;
  writeFile: (path: string, content: string) => void;
  exists: (path: string) => boolean;
  log: (msg: string) => void;
  error: (msg: string) => void;
  nodeVersion: string;
  cwd: string;
}

const defaultIo = (): CliIo => ({
  readFile: (p) => readFileSync(p, "utf8"),
  writeFile: (p, c) => writeFileSync(p, c),
  exists: (p) => existsSync(p),
  log: (m) => console.log(m),
  error: (m) => console.error(m),
  nodeVersion: process.version,
  cwd: process.cwd(),
});

const USAGE = `react-exe — validate and export AI-generated React artifacts

Usage:
  react-exe validate <file> [--config react-exe.config.json] [--json]
  react-exe export <file> -o <out.html> [--config react-exe.config.json] [--title T] [--tailwind]
  react-exe doctor [--config react-exe.config.json]

Config (JSON, all optional):
  { "capabilities": { "network": ["api.example.com"], "libraries": ["date-fns"] },
    "libraryPolicy": { "versions": { "date-fns": "3.6.0" }, "strict": true },
    "title": "My artifact", "enableTailwind": false }

Exit codes: 0 ok · 1 validation/export failed · 2 usage or IO error`;

const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const loadConfig = (io: CliIo, args: string[]): CliConfig => {
  const explicit = flag(args, "--config");
  const path = explicit ?? resolve(io.cwd, "react-exe.config.json");
  if (!io.exists(path)) {
    if (explicit) throw new Error(`config not found: ${explicit}`);
    return {};
  }
  return JSON.parse(io.readFile(path)) as CliConfig;
};

/** Returns process exit code. Pure-ish: all IO injected for tests. */
export const runCli = (argv: string[], io: CliIo = defaultIo()): number => {
  const [cmd, ...args] = argv;
  try {
    if (!cmd || cmd === "--help" || cmd === "-h") {
      io.log(USAGE);
      return cmd ? 0 : 2;
    }
    if (cmd === "doctor") {
      const major = Number(io.nodeVersion.replace(/^v/, "").split(".")[0]);
      io.log(`node ${io.nodeVersion} ${major >= 18 ? "ok" : "TOO OLD (need >=18)"}`);
      const cfgPath = flag(args, "--config") ?? resolve(io.cwd, "react-exe.config.json");
      if (io.exists(cfgPath)) {
        const cfg = loadConfig(io, args);
        io.log(`config ${basename(cfgPath)} ok`);
        io.log(`capabilities.network: ${(cfg.capabilities?.network ?? []).join(", ") || "(none — deny all)"}`);
        io.log(`capabilities.libraries: ${(cfg.capabilities?.libraries ?? []).join(", ") || "(none)"}`);
        io.log(`libraryPolicy.strict: ${cfg.libraryPolicy?.strict ? "true" : "false"}`);
      } else {
        io.log("config react-exe.config.json not found (optional; defaults deny network)");
      }
      return major >= 18 ? 0 : 1;
    }
    const file = args.find((a) => !a.startsWith("-"));
    if (cmd !== "validate" && cmd !== "export") {
      io.error(`unknown command: ${cmd}\n\n${USAGE}`);
      return 2;
    }
    if (!file) {
      io.error(`${cmd}: missing <file>\n\n${USAGE}`);
      return 2;
    }
    if (!io.exists(file)) {
      io.error(`${cmd}: file not found: ${file}`);
      return 2;
    }
    const code = io.readFile(file);
    const cfg = loadConfig(io, args);
    if (cmd === "validate") {
      const result = validateArtifact(code, cfg.capabilities ?? {}, {
        libraryPolicy: cfg.libraryPolicy,
      });
      if (args.includes("--json")) {
        io.log(JSON.stringify(result, null, 2));
      } else {
        for (const issue of result.issues) {
          io.log(`${issue.severity === "error" ? "✗" : "⚠"} [${issue.kind}] ${issue.message}`);
        }
        io.log(
          result.ok
            ? `✓ ${basename(file)} valid (imports: ${result.imports.join(", ") || "none"}; hosts: ${result.networkHosts.join(", ") || "none"})`
            : `✗ ${basename(file)} failed validation`
        );
      }
      return result.ok ? 0 : 1;
    }
    // export
    const out = flag(args, "-o") ?? flag(args, "--output");
    if (!out) {
      io.error("export: missing -o <out.html>");
      return 2;
    }
    const html = exportToHtml(code, {
      title: flag(args, "--title") ?? cfg.title,
      capabilities: cfg.capabilities,
      libraryPolicy: cfg.libraryPolicy,
      enableTailwind: args.includes("--tailwind") || cfg.enableTailwind,
    });
    io.writeFile(out, html);
    io.log(`✓ wrote ${out} (${html.length} bytes)`);
    return 0;
  } catch (err) {
    io.error(`react-exe: ${err instanceof Error ? err.message : String(err)}`);
    return cmd === "export" || cmd === "validate" ? 1 : 2;
  }
};

if (process.argv[1] && /cli(\.js)?$/.test(process.argv[1])) {
  process.exit(runCli(process.argv.slice(2)));
}
