// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeExecutor } from "../src/index";
import type { CodeExecutorConfig, CodeExecutorError } from "../src/types";

// The component rendered for real (inline, not in the sandbox iframe), to
// cover what the pure helpers in contract.test.ts cannot: when callbacks fire
// relative to the DOM, and what survives a code edit.

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ready: string[];
let errors: CodeExecutorError[];
const quiet = (event: Event) => event.preventDefault();

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  ready = [];
  errors = [];
  // React logs every error an error boundary catches, and jsdom prints the
  // ones React re-dispatches for dev tools; both are expected here.
  vi.spyOn(console, "error").mockImplementation(() => {});
  window.addEventListener("error", quiet);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener("error", quiet);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Text the artifact has rendered, without the hidden "Powered by" badge. */
const artifactText = () => {
  const viewer = host.querySelector(".code-viewer")?.cloneNode(true) as
    | HTMLElement
    | undefined;
  viewer?.querySelector('a[href*="react-exe"]')?.parentElement?.remove();
  return viewer?.textContent ?? "";
};

const render = (
  code: string,
  config: CodeExecutorConfig = {},
  props?: Record<string, unknown>
) =>
  act(async () => {
    root.render(
      React.createElement(CodeExecutor, {
        code,
        props,
        // What the artifact looks like at the moment the host is told.
        onReady: () => ready.push(artifactText()),
        config: {
          sandbox: false,
          debounceMs: 0,
          onError: (error) => errors.push(error),
          ...config,
        },
      })
    );
  });

const click = () =>
  act(async () => {
    host.querySelector("button")!.click();
  });

const counter = (label: string, extraHooks = "") => `
  export default function App() {
    const [n, setN] = React.useState(0);
    ${extraHooks}
    return <button onClick={() => setN(n + 1)}>${label} n={n}</button>;
  }`;

describe("onReady", () => {
  it("fires once the artifact is in the DOM", async () => {
    await render(`export default function App() { return <p>mounted</p>; }`);
    expect(ready).toEqual(["mounted"]);
    expect(errors).toEqual([]);
  });

  it("does not fire for an artifact that throws while rendering", async () => {
    await render(
      `export default function App() { throw new Error("boom in render"); }`
    );
    expect(ready).toEqual([]);
    expect(errors.map((e) => [e.kind, e.message])).toEqual([
      ["runtime", "boom in render"],
    ]);
  });

  it("does not fire for an artifact that throws in its mount effect", async () => {
    await render(`export default function App() {
      React.useEffect(() => { throw new Error("boom in effect"); }, []);
      return <p>mounted, then threw</p>;
    }`);
    expect(ready).toEqual([]);
    expect(errors.map((e) => e.message)).toEqual(["boom in effect"]);
  });

  it("fires once per run: not for props updates, again for new code", async () => {
    const code = `export default function App({ label }) { return <p>{label}</p>; }`;
    await render(code, {}, { label: "one" });
    await render(code, {}, { label: "two" });
    expect(ready).toEqual(["one"]);
    expect(artifactText()).toBe("two");
    await render(
      `export default function App({ label }) { return <b>{label}!</b>; }`,
      {},
      { label: "two" }
    );
    expect(ready).toEqual(["one", "two!"]);
  });
});

describe("preserveState", () => {
  const preserve = { preserveState: true };

  it("keeps state across an edit that leaves the hooks alone", async () => {
    await render(counter("v1"), preserve);
    await click();
    await click();
    expect(artifactText()).toBe("v1 n=2");
    await render(counter("v2"), preserve);
    expect(artifactText()).toBe("v2 n=2");
    expect(errors).toEqual([]);
  });

  it("remounts with fresh state when an edit adds a hook", async () => {
    await render(counter("v1"), preserve);
    await click();
    expect(artifactText()).toBe("v1 n=1");
    await render(
      counter("v2", "const [m, setM] = React.useState(7);"),
      preserve
    );
    // Was: "Rendered more hooks than during the previous render."
    expect(errors).toEqual([]);
    expect(artifactText()).toBe("v2 n=0");
    expect(ready).toHaveLength(2);
  });

  it("remounts when an edit removes a hook", async () => {
    await render(
      counter("v1", "const [m, setM] = React.useState(7);"),
      preserve
    );
    await click();
    await render(counter("v2"), preserve);
    expect(errors).toEqual([]);
    expect(artifactText()).toBe("v2 n=0");
  });

  it("remounts instead of failing when the kept state does not fit the new code", async () => {
    const holder = (body: string) => `
      export default function App() {
        const [value, setValue] = React.useState(null);
        return <button onClick={() => setValue(5)}>${body}</button>;
      }`;
    await render(holder("{`a ${String(value)}`}"), preserve);
    await click();
    expect(artifactText()).toBe("a 5");
    // Same hooks, but the new code expects an object where a number is kept.
    await render(
      holder("{value === null ? 'b empty' : `b ${value.items.length}`}"),
      preserve
    );
    expect(errors).toEqual([]);
    expect(artifactText()).toBe("b empty");
    expect(ready).toHaveLength(2);
  });

  it("still reports an edit that is broken on its own, once", async () => {
    await render(counter("ok"), preserve);
    await render(
      `export default function App() {
        const [n, setN] = React.useState(0);
        throw new Error("always broken");
      }`,
      preserve
    );
    expect(errors.map((e) => e.message)).toEqual(["always broken"]);
    expect(ready).toHaveLength(1);
    // ...and recovers on the next good edit.
    await render(counter("fixed"), preserve);
    expect(artifactText()).toBe("fixed n=0");
    expect(ready).toHaveLength(2);
  });
});

describe("debounceMs", () => {
  const page = (n: number) =>
    `export default function App() { return <p>edit ${n}</p>; }`;

  it("keeps rendering code that never stops changing", async () => {
    vi.useFakeTimers();
    const config = { debounceMs: 300 };
    await render(page(0), config);
    expect(ready).toEqual(["edit 0"]);

    // 3 s of edits 50 ms apart: there is never a 300 ms pause.
    for (let n = 1; n <= 60; n++) {
      await render(page(n), config);
      await act(async () => {
        vi.advanceTimersByTime(50);
      });
    }
    // Was: nothing at all until the stream ended.
    expect(ready.length).toBeGreaterThanOrEqual(3);
    expect(ready.length).toBeLessThanOrEqual(4);

    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(artifactText()).toBe("edit 60");
    expect(ready[ready.length - 1]).toBe("edit 60");
  });

  it("still waits for a pause in ordinary typing", async () => {
    vi.useFakeTimers();
    const config = { debounceMs: 300 };
    await render(page(0), config);
    await render(page(1), config);
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    await render(page(2), config);
    await act(async () => {
      vi.advanceTimersByTime(299);
    });
    expect(artifactText()).toBe("edit 0");
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(artifactText()).toBe("edit 2");
    expect(ready).toEqual(["edit 0", "edit 2"]);
  });
});

describe("streaming: errors at the end of a stream", () => {
  const good = `export default function App() { return <p>one</p>; }`;
  // The same code cut off mid-tag, as it looks while still streaming in.
  const partial = `export default function App() { return <p>one</p`;
  const advance = (ms: number) =>
    act(async () => {
      vi.advanceTimersByTime(ms);
    });

  it("reports an error held back mid-stream once when the stream ends", async () => {
    await render(good, { streaming: true });
    await render(partial, { streaming: true });
    expect(errors).toEqual([]);
    expect(artifactText()).toBe("one");
    await render(partial, { streaming: false });
    // Was reported twice.
    expect(errors.map((e) => e.kind)).toEqual(["compile"]);
  });

  it("reports a held-back error from running the code once, too", async () => {
    const throwsOnLoad = `throw new Error("top level");
      export default function App() { return <p>never</p>; }`;
    await render(good, { streaming: true });
    await render(throwsOnLoad, { streaming: true });
    expect(errors).toEqual([]);
    await render(throwsOnLoad, { streaming: false });
    expect(errors.map((e) => e.message)).toEqual(["top level"]);
  });

  it("reports nothing when the finished code arrives as the stream ends", async () => {
    await render(partial, { streaming: true });
    expect(ready).toEqual([]);
    await render(good, { streaming: false });
    // Was: the cut-off code's error, though the finished code is fine.
    expect(errors).toEqual([]);
    expect(artifactText()).toBe("one");
    expect(ready).toEqual(["one"]);
  });

  it("waits for the finished code to leave the debouncer before judging it", async () => {
    vi.useFakeTimers();
    const config = { debounceMs: 300 };
    await render(good, { ...config, streaming: true });
    await render(partial, { ...config, streaming: true });
    await advance(300);
    expect(errors).toEqual([]);
    // Stream over; the last chunk is still waiting out the debounce.
    await render(`export default function App() { return <p>one two</p>; }`, {
      ...config,
      streaming: false,
    });
    expect(errors).toEqual([]);
    await advance(300);
    expect(errors).toEqual([]);
    expect(artifactText()).toBe("one two");
  });

  it("reports the finished code's own error, not the cut-off code's", async () => {
    await render(good, { streaming: true });
    await render(partial, { streaming: true });
    await render(
      `export default function App() {
        return <p>one</p>;
      } }`,
      { streaming: false }
    );
    expect(errors).toHaveLength(1);
    // The stray brace on line 3, not the unfinished tag on line 1.
    expect(errors[0].message).toMatch(/\(3:\d+\)/);
  });

  it("still shows the last good artifact again when a stream starts after an error", async () => {
    await render(good);
    await render(partial);
    expect(errors).toHaveLength(1);
    expect(host.querySelector(".code-viewer-error")).not.toBeNull();
    await render(partial, { streaming: true });
    expect(host.querySelector(".code-viewer-error")).toBeNull();
    expect(artifactText()).toBe("one");
    expect(errors).toHaveLength(1);
  });
});
