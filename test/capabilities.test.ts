import { describe, expect, it } from "vitest";
import {
  buildCapabilityCsp,
  normalizeNetworkHost,
  packageRoot,
  validateArtifact,
} from "../src/utils/capabilities";

describe("validateArtifact", () => {
  it("passes declared libraries and network hosts", () => {
    const result = validateArtifact(
      `import { format } from "date-fns";
       export default function App() {
         fetch("https://api.example.com/data");
         return null;
       }`,
      { libraries: ["date-fns"], network: ["api.example.com"] }
    );
    expect(result.ok).toBe(true);
    expect(result.imports).toEqual(["date-fns"]);
    expect(result.networkHosts).toEqual(["api.example.com"]);
  });

  it("flags undeclared imports, including sub-paths and version pins", () => {
    const result = validateArtifact(
      `import x from "lodash-es"; import { format } from "date-fns@3";`,
      { libraries: ["date-fns"] }
    );
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.target)).toEqual(["lodash-es"]);
  });

  it("allows sub-paths of declared packages and wildcard declarations", () => {
    const result = validateArtifact(
      `import a from "@radix-ui/react-dialog";
       import b from "date-fns/format";`,
      { libraries: ["@radix-ui/*", "date-fns"] }
    );
    expect(result.ok).toBe(true);
  });

  it("always allows react and relative imports", () => {
    const result = validateArtifact(
      `import React from "react"; import Button from "./Button";`,
      {}
    );
    expect(result.ok).toBe(true);
    expect(result.imports).toEqual([]);
  });

  it("counts host-provided dependencies as declared", () => {
    const result = validateArtifact(`import { motion } from "framer-motion";`, {}, {
      providedLibraries: ["framer-motion"],
    });
    expect(result.ok).toBe(true);
  });

  it("flags undeclared fetch, WebSocket, XHR and literal URLs", () => {
    const result = validateArtifact(
      `fetch("https://evil.example.net/x");
       new WebSocket("wss://socket.example.net");
       const xhr = new XMLHttpRequest(); xhr.open("GET", "https://xhr.example.net");
       const img = "https://images.example.net/cat.png";`,
      { network: [] }
    );
    expect(result.ok).toBe(false);
    expect(result.networkHosts).toEqual([
      "evil.example.net",
      "images.example.net",
      "socket.example.net",
      "xhr.example.net",
    ]);
  });

  it("supports wildcard hosts and self for relative URLs", () => {
    const ok = validateArtifact(
      `fetch("https://api.example.com/x"); fetch("/local");`,
      { network: ["*.example.com", "self"] }
    );
    expect(ok.ok).toBe(true);

    const bare = validateArtifact(`fetch("https://example.com/x");`, {
      network: ["*.example.com"],
    });
    expect(bare.ok).toBe(false);

    const relative = validateArtifact(`fetch("/local");`, { network: [] });
    expect(relative.ok).toBe(false);
  });

  it("warns (not errors) on computed URLs and dynamic imports", () => {
    const result = validateArtifact(
      `fetch(url); const m = await import(name);`,
      {}
    );
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => i.kind).sort()).toEqual([
      "dynamic-import",
      "dynamic-network",
    ]);
    expect(result.issues.every((i) => i.severity === "warning")).toBe(true);
  });

  it("checks dynamic import literals as libraries", () => {
    const result = validateArtifact(`await import("date-fns");`, {});
    expect(result.ok).toBe(false);
    expect(result.issues[0].kind).toBe("undeclared-library");
  });

  it("validates multi-file projects and skips css/json", () => {
    const result = validateArtifact(
      [
        { name: "App.tsx", content: `import x from "./util";`, isEntry: true },
        { name: "util.ts", content: `import y from "axios";` },
        { name: "styles.css", content: `@import "https://fonts.example.net/x.css";` },
      ],
      {}
    );
    expect(result.ok).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].file).toBe("util.ts");
  });
});

describe("buildCapabilityCsp", () => {
  it("denies everything by default", () => {
    const csp = buildCapabilityCsp({});
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  it("allows only declared hosts for connect/img/font", () => {
    const csp = buildCapabilityCsp({ network: ["api.example.com", "*.cdn.example.com", "self"] });
    expect(csp).toContain("https://api.example.com");
    expect(csp).toContain("wss://api.example.com");
    expect(csp).toContain("https://*.cdn.example.com");
    expect(csp).toContain("'self'");
    expect(csp).not.toContain("https:;");
  });

  it("adds CDNs only when the host enabled them", () => {
    expect(buildCapabilityCsp({})).not.toContain("esm.sh");
    const csp = buildCapabilityCsp(
      {},
      { allowLibraryCdn: true, allowTailwind: true, allowDataScripts: true }
    );
    expect(csp).toContain("script-src 'unsafe-inline' data: https://esm.sh");
    expect(csp).toContain("https://cdn.tailwindcss.com");
  });
});

describe("helpers", () => {
  it("packageRoot strips version pins and sub-paths", () => {
    expect(packageRoot("date-fns@3/format")).toBe("date-fns");
    expect(packageRoot("@scope/pkg@1.2.3/sub")).toBe("@scope/pkg");
    expect(packageRoot("react")).toBe("react");
  });

  it("normalizeNetworkHost accepts origins, hosts and self", () => {
    expect(normalizeNetworkHost("https://API.Example.com:8443/x")).toBe(
      "api.example.com:8443"
    );
    expect(normalizeNetworkHost("*.example.com")).toBe("*.example.com");
    expect(normalizeNetworkHost("self")).toBe("self");
  });
});
