import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { handleRenderReactComponent } from "../src/handler";
import { TEMPLATE_HTML, TEMPLATE_URI } from "../src/template";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

describe("render_react_component handler", () => {
  it("renders the CSV dashboard fixture under deny-by-default", () => {
    const result = handleRenderReactComponent({
      code: fixture("csv-dashboard.tsx"),
      title: "CSV Dashboard",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.ok).toBe(true);
    const html = result.structuredContent.html as string;
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("CSV Dashboard");
    // Deny-by-default CSP travels inside the artifact file.
    expect(html).toContain("Content-Security-Policy");
  });

  it("blocks the malicious fixture: undeclared fetch host", () => {
    const result = handleRenderReactComponent({
      code: fixture("malicious.tsx"),
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.ok).toBe(false);
    expect(result.structuredContent.error).toBe("capability-violation");
    expect(result.content[0].text).toContain("evil.example.com");
    // No HTML is produced for a blocked artifact.
    expect(result.structuredContent.html).toBeUndefined();
  });

  it("blocks undeclared library imports", () => {
    const result = handleRenderReactComponent({
      code: `import { format } from "date-fns";
export default function App() { return <div>{format(new Date(), "yyyy")}</div>; }`,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("date-fns");
  });

  it("allows declared library + network host", () => {
    const result = handleRenderReactComponent({
      code: `import React, { useEffect, useState } from "react";
import { format } from "date-fns";
export default function App() {
  const [label, setLabel] = useState(format(new Date(), "yyyy"));
  useEffect(() => {
    fetch("https://api.example.com/time").then(() => setLabel("loaded"));
  }, []);
  return <div>{label}</div>;
}`,
      capabilities: {
        libraries: ["date-fns"],
        network: ["api.example.com"],
      },
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.ok).toBe(true);
  });

  it("passes props through to the exported artifact", () => {
    const result = handleRenderReactComponent({
      code: `export default function App({ name }: { name: string }) {
  return <div>Hello {name}</div>;
}`,
      props: { name: "Vikrant" },
    });
    expect(result.structuredContent.ok).toBe(true);
    expect(result.structuredContent.html as string).toContain("Vikrant");
  });

  it("errors clearly when no code is given", () => {
    const result = handleRenderReactComponent({});
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toBe("missing-code");
  });

  it("reports compile errors instead of throwing", () => {
    const result = handleRenderReactComponent({
      code: "export default function App( { return <div>broken</div> }",
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.ok).toBe(false);
  });
});

describe("ui:// template", () => {
  it("is a predeclared shell with handshake + nested sandbox", () => {
    expect(TEMPLATE_URI).toBe("ui://react-exe/renderer.html");
    expect(TEMPLATE_HTML).toContain("ui/initialize");
    expect(TEMPLATE_HTML).toContain("ui/notifications/tool-result");
    expect(TEMPLATE_HTML).toContain('sandbox="allow-scripts"');
    expect(TEMPLATE_HTML).not.toContain("allow-same-origin");
  });
});
