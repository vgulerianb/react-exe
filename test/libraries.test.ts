import { describe, expect, it } from "vitest";
import { transform } from "sucrase";
import {
  applyLibraryPin,
  checkLibraryPolicy,
  isPinnedSpecifier,
  parseSpecifier,
} from "../src/utils/libraries";
import { validateArtifact } from "../src/utils/capabilities";
import { exportToHtml } from "../src/utils/export-html";
import {
  COMPILE_WORKER_BODY,
  WORKER_SUCRASE_URL,
  compileProjectAsync,
  createCompileWorkerSource,
  shouldCompileInWorker,
} from "../src/utils/compile-worker";
import {
  compileProject,
  deserializeProject,
  serializeProject,
} from "../src/utils/compiler";

describe("parseSpecifier / applyLibraryPin", () => {
  it("parses root, version and subpath", () => {
    expect(parseSpecifier("date-fns")).toEqual({
      root: "date-fns",
      version: undefined,
      subpath: "",
    });
    expect(parseSpecifier("date-fns@3.6.0/format")).toEqual({
      root: "date-fns",
      version: "3.6.0",
      subpath: "format",
    });
    expect(parseSpecifier("@radix-ui/react-dialog@1.1.2")).toEqual({
      root: "@radix-ui/react-dialog",
      version: "1.1.2",
      subpath: "",
    });
  });

  it("host pin wins and applies to sub-paths", () => {
    const versions = { "date-fns": "3.6.0" };
    expect(applyLibraryPin("date-fns", versions)).toBe("date-fns@3.6.0");
    expect(applyLibraryPin("date-fns/format", versions)).toBe(
      "date-fns@3.6.0/format"
    );
    // Artifact wrote its own version: host pin still wins.
    expect(applyLibraryPin("date-fns@2/format", versions)).toBe(
      "date-fns@3.6.0/format"
    );
    expect(applyLibraryPin("recharts", versions)).toBe("recharts");
    expect(applyLibraryPin("react", { react: "17.0.0" })).toBe("react");
  });

  it("isPinnedSpecifier covers pins, inline versions, react", () => {
    expect(isPinnedSpecifier("date-fns", { "date-fns": "3.6.0" })).toBe(true);
    expect(isPinnedSpecifier("date-fns@3")).toBe(true);
    expect(isPinnedSpecifier("date-fns")).toBe(false);
    expect(isPinnedSpecifier("react")).toBe(true);
  });
});

describe("checkLibraryPolicy", () => {
  it("no policy = no issues (backward compatible)", () => {
    expect(checkLibraryPolicy(["anything"], undefined)).toEqual([]);
    expect(checkLibraryPolicy(["anything"], {})).toEqual([]);
    expect(
      checkLibraryPolicy(["anything"], { versions: { other: "1.0.0" } })
    ).toEqual([]);
  });

  it("allowlist blocks unlisted packages, allows sub-paths/wildcards", () => {
    const policy = { allowlist: ["date-fns", "@radix-ui/*"] };
    expect(checkLibraryPolicy(["date-fns/format"], policy)).toEqual([]);
    expect(checkLibraryPolicy(["@radix-ui/react-dialog"], policy)).toEqual([]);
    const issues = checkLibraryPolicy(["lodash"], policy);
    expect(issues).toHaveLength(1);
    expect(issues[0].kind).toBe("undeclared-library");
  });

  it("strict blocks unpinned, allows pinned/inline/provided/react", () => {
    const policy = { strict: true, versions: { "date-fns": "3.6.0" } };
    expect(checkLibraryPolicy(["date-fns"], policy)).toEqual([]);
    expect(checkLibraryPolicy(["recharts@2.15.0"], policy)).toEqual([]);
    expect(checkLibraryPolicy(["react"], policy)).toEqual([]);
    expect(
      checkLibraryPolicy(["my-lib"], policy, {
        providedLibraries: ["my-lib"],
      })
    ).toEqual([]);
    const issues = checkLibraryPolicy(["lodash"], policy);
    expect(issues[0].kind).toBe("unpinned-library");
    expect(issues[0].message).toContain('libraryPolicy.versions["lodash"]');
  });

  it("integrates with validateArtifact (intersection with manifest)", () => {
    const code = `import { format } from "date-fns";
      export default () => null;`;
    const ok = validateArtifact(
      code,
      { libraries: ["date-fns"] },
      { libraryPolicy: { strict: true, versions: { "date-fns": "3.6.0" } } }
    );
    expect(ok.ok).toBe(true);
    const blocked = validateArtifact(
      code,
      { libraries: ["date-fns"] },
      { libraryPolicy: { strict: true } }
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.issues[0].kind).toBe("unpinned-library");
  });

  it("export pins import map URLs and strict blocks unpinned export", () => {
    const code = `import { format } from "date-fns";
      export default () => format(new Date(), "yyyy");`;
    const html = exportToHtml(code, {
      libraryPolicy: { versions: { "date-fns": "3.6.0" } },
    });
    expect(html).toContain("https://esm.sh/date-fns@3.6.0?");
    expect(() =>
      exportToHtml(code, { libraryPolicy: { strict: true } })
    ).toThrow(/unpinned|no pinned version/);
  });
});

describe("worker compile", () => {
  it("shouldCompileInWorker: auto threshold, flags, support", () => {
    const small = [{ name: "index.tsx", content: "export default () => null;" }];
    const large = [
      { name: "index.tsx", content: "x".repeat(40 * 1024) },
    ];
    expect(shouldCompileInWorker("auto", small, true)).toBe(false);
    expect(shouldCompileInWorker("auto", large, true)).toBe(true);
    expect(shouldCompileInWorker(true, small, true)).toBe(true);
    expect(shouldCompileInWorker(false, large, true)).toBe(false);
    expect(shouldCompileInWorker(true, large, false)).toBe(false);
    expect(shouldCompileInWorker(undefined, large, true)).toBe(true);
  });

  it("worker source imports pinned sucrase, never latest", () => {
    const source = createCompileWorkerSource();
    expect(WORKER_SUCRASE_URL).toMatch(/sucrase@\d+\.\d+\.\d+$/);
    expect(source).toContain(WORKER_SUCRASE_URL);
    expect(source).not.toContain("sucrase@latest");
  });

  it("worker body compiles identically to main-thread compiler", () => {
    const files = [
      {
        name: "index.tsx",
        isEntry: true,
        content: `import { format } from "date-fns";
          import { helper } from "./util";
          export default () => <div>{helper(format)}</div>;`,
      },
      { name: "util.ts", content: `export const helper = (f: any) => "x";` },
    ];
    let response: any;
    let handler: any;
    const run = new Function(
      "transform",
      "postMessage",
      "addEventListener",
      COMPILE_WORKER_BODY
    );
    run(
      transform,
      (message: any) => (response = message),
      (_type: string, fn: any) => (handler = fn)
    );
    handler({ data: { id: 7, files } });
    expect(response.id).toBe(7);
    expect(response.ok).toBe(true);
    const fromWorker = deserializeProject(response.project);
    const fromMain = compileProject(files);
    expect(fromWorker.entry).toBe(fromMain.entry);
    expect(Array.from(fromWorker.bareImports)).toEqual(
      Array.from(fromMain.bareImports)
    );
    expect(fromWorker.modules.get("index")?.code).toBe(
      fromMain.modules.get("index")?.code
    );
  });

  it("worker body reports compile errors", () => {
    let response: any;
    let handler: any;
    new Function(
      "transform",
      "postMessage",
      "addEventListener",
      COMPILE_WORKER_BODY
    )(
      transform,
      (message: any) => (response = message),
      (_type: string, fn: any) => (handler = fn)
    );
    handler({
      data: { id: 1, files: [{ name: "index.tsx", content: "export default (" }] },
    });
    expect(response.ok).toBe(false);
    expect(response.error).toContain("index.tsx");
  });

  it("serialize/deserialize round-trips", () => {
    const project = compileProject([
      { name: "index.tsx", content: "export default () => null;" },
    ]);
    const restored = deserializeProject(serializeProject(project));
    expect(restored.entry).toBe(project.entry);
    expect(restored.modules.get("index")?.code).toBe(
      project.modules.get("index")?.code
    );
  });

  it("compileProjectAsync falls back without Worker support", async () => {
    // Test env has no Worker: must compile on main thread, and compile
    // errors must surface with their code frame.
    const project = await compileProjectAsync(
      [{ name: "index.tsx", content: "export default () => null;" }],
      true
    );
    expect(project.entry).toBe("index");
    await expect(
      compileProjectAsync(
        [{ name: "index.tsx", content: "export default (" }],
        true
      )
    ).rejects.toThrow(/index\.tsx/);
  });
});
