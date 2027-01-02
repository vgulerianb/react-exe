import { describe, expect, it } from "vitest";
import vm from "node:vm";
import { exportToHtml } from "../src/utils/export-html";
import { CodeExecutorError } from "../src/types";

const counter = `
import { useState } from "react";
export default function Counter({ label }) {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{label}: {count}</button>;
}`;

describe("exportToHtml (CDN mode)", () => {
  it("produces a single CSP-locked HTML file with compiled modules", () => {
    const html = exportToHtml(counter, { title: "Counter", props: { label: "Hits" } });
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("<title>Counter</title>");
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("connect-src https://esm.sh");
    expect(html).toContain('type="importmap"');
    expect(html).toContain("https://esm.sh/react@18.3.1");
    // Compiled (JSX gone) and props embedded.
    expect(html).toContain("React.createElement");
    expect(html).toContain('"label":"Hits"');
    expect(html).not.toContain("<button onClick");
  });

  it("maps imported libraries to esm.sh in the import map", () => {
    const html = exportToHtml(
      `import { format } from "date-fns";
       export default function App() { return <div>{format(new Date(), "yyyy")}</div>; }`
    );
    expect(html).toContain('"date-fns":"https://esm.sh/date-fns?external=react,react-dom');
  });

  it("escapes title and script-breaking sequences in code", () => {
    const html = exportToHtml(
      `export default function App() { return <div>{"</script><script>alert(1)</script>"}</div>; }`,
      { title: "<b>x</b>" }
    );
    expect(html).toContain("<title>&lt;b&gt;x&lt;/b&gt;</title>");
    expect(html).not.toContain("</script><script>alert(1)");
  });

  it("blocks undeclared network egress by default", () => {
    expect(() =>
      exportToHtml(
        `export default function App() { fetch("https://api.example.com"); return null; }`
      )
    ).toThrowError(/capability manifest/);
  });

  it("allows declared network hosts and locks CSP to them", () => {
    const html = exportToHtml(
      `export default function App() { fetch("https://api.example.com"); return null; }`,
      { capabilities: { network: ["api.example.com"] } }
    );
    expect(html).toContain("https://api.example.com");
    expect(html).toContain("wss://api.example.com");
  });

  it("blocks undeclared libraries when a manifest is given", () => {
    try {
      exportToHtml(`import x from "axios"; export default () => null;`, {
        capabilities: { libraries: [] },
      });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CodeExecutorError);
      expect((error as CodeExecutorError).kind).toBe("security");
      expect((error as CodeExecutorError).bypassable).toBe(false);
    }
  });

  it("allowUndeclaredNetwork ships with an open connect-src", () => {
    const html = exportToHtml(
      `export default function App() { fetch("https://api.example.com"); return null; }`,
      { allowUndeclaredNetwork: true }
    );
    expect(html).toContain("https:");
  });

  it("throws a compile error for broken code", () => {
    try {
      exportToHtml(`export default function App( {`);
      expect.unreachable();
    } catch (error) {
      expect((error as CodeExecutorError).kind).toBe("compile");
    }
  });

  it("exports multi-file projects with css/json modules", () => {
    const html = exportToHtml([
      {
        name: "App.tsx",
        isEntry: true,
        content: `import data from "./data.json"; import "./styles.css";
                  export default function App() { return <div>{data.title}</div>; }`,
      },
      { name: "data.json", content: `{"title": "Hello"}` },
      { name: "styles.css", content: `body { color: red; }` },
    ]);
    expect(html).toContain("data.json");
    expect(html).toContain("styles.css");
    expect(html).toContain("color: red");
  });
});

describe("exportToHtml (offline mode)", () => {
  const runtimeScripts = ["window.React = {}; window.ReactDOM = {};"];

  it("inlines runtime scripts and emits no CDN references", () => {
    const html = exportToHtml(counter, { runtimeScripts });
    expect(html).toContain("window.React = {}");
    expect(html).not.toContain("esm.sh");
    expect(html).not.toContain("importmap");
    expect(html).toContain("connect-src 'none'");
  });

  it("throws when a library has no external global", () => {
    expect(() =>
      exportToHtml(`import { motion } from "framer-motion"; export default () => motion.div;`, {
        runtimeScripts,
      })
    ).toThrowError(/Offline export cannot resolve "framer-motion"/);
  });

  it("wires externalGlobals to window globals", () => {
    const html = exportToHtml(
      `import { motion } from "framer-motion"; export default () => motion.div;`,
      { runtimeScripts, externalGlobals: { "framer-motion": "Motion" } }
    );
    expect(html).toContain('"framer-motion":"Motion"');
    expect(html).not.toContain("esm.sh");
  });

  it("boot runtime actually renders the artifact (VM smoke test)", () => {
    const html = exportToHtml(counter, {
      props: { label: "Hits" },
      runtimeScripts: [
        `window.React = {
           Fragment: "Fragment",
           createElement: (type, props, ...children) => ({ type, props, children }),
           isValidElement: () => false,
           useState: (init) => [init, () => {}],
         };
         window.ReactDOM = {
           createRoot: () => ({ render: (el) => { window.__rendered = el; } }),
         };`,
      ],
    });
    const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g)).map(
      (match) => match[1]
    );
    const root: any = { appendChild: () => {} };
    const context: any = {
      console,
      document: {
        getElementById: () => root,
        createElement: () => ({ style: {} }),
        head: { appendChild: () => {} },
      },
    };
    context.window = context;
    vm.createContext(context);
    scripts.forEach((script) => vm.runInContext(script, context));
    expect(context.__rendered.props).toEqual({ label: "Hits" });
    const button = context.__rendered.type(context.__rendered.props);
    expect(button.type).toBe("button");
    expect(button.children.join("")).toContain("Hits");
  });

  it("escapes closing script tags inside runtime scripts", () => {
    const html = exportToHtml(counter, {
      runtimeScripts: [`var x = "</script>";`],
    });
    expect(html).toContain("<\\/script>");
  });
});
