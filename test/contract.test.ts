import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeExecutorError } from "../src/types";
import {
  classifyInstantiateError,
  createDebouncer,
  createStableComponent,
  measureContentSize,
  shouldNotifyReady,
  sizeChanged,
  toExecutorError,
} from "../src/utils/contract";
import { compileProject } from "../src/utils/compiler";
import { getEntryComponent, instantiateProject } from "../src/utils/runtime";

afterEach(() => vi.useRealTimers());

describe("structured errors", () => {
  it("wraps errors with a typed kind and stays an Error", () => {
    const err = toExecutorError(new Error("boom"), "compile");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(CodeExecutorError);
    expect(err.kind).toBe("compile");
    expect(err.message).toBe("boom");
  });

  it("passes structured errors through unchanged", () => {
    const err = new CodeExecutorError("security", "nope");
    expect(toExecutorError(err, "runtime")).toBe(err);
    expect(err.kind).toBe("security");
  });

  it("classifies missing modules as import, other throws as runtime", () => {
    expect(
      classifyInstantiateError(new Error('Module not found: "x"')).kind
    ).toBe("import");
    expect(classifyInstantiateError(new Error("kaboom at top level")).kind).toBe(
      "runtime"
    );
  });
});

describe("props forwarding", () => {
  it("renders the artifact component with host props", () => {
    const project = compileProject([
      {
        name: "App.tsx",
        content: `export default function App({ title, count }: any) {
          return <p>{title}:{count}</p>;
        }`,
      },
    ]);
    const { exports } = instantiateProject(project, {
      React,
      dependencies: {},
      packages: {},
    });
    const Component = getEntryComponent(exports, "App.tsx", React);
    const html = renderToStaticMarkup(
      React.createElement(Component, { title: "sales", count: 3 })
    );
    expect(html).toBe("<p>sales:3</p>");
  });
});

describe("onReady", () => {
  it("fires once per run, not on re-renders of the same run", () => {
    expect(shouldNotifyReady(0, 1)).toBe(true);
    expect(shouldNotifyReady(1, 1)).toBe(false);
    expect(shouldNotifyReady(1, 2)).toBe(true);
    expect(shouldNotifyReady(0, 0)).toBe(false);
  });
});

describe("debounce", () => {
  it("only fires the latest value after the delay", () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const debouncer = createDebouncer<string>(300, (v) => seen.push(v));
    debouncer.schedule("a");
    vi.advanceTimersByTime(100);
    debouncer.schedule("ab");
    vi.advanceTimersByTime(299);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["ab"]);
    expect(debouncer.pending()).toBe(false);
  });

  it("fires immediately when delay is 0 and cancel drops pending work", () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    createDebouncer<string>(0, (v) => seen.push(v)).schedule("now");
    expect(seen).toEqual(["now"]);
    const debouncer = createDebouncer<string>(300, (v) => seen.push(v));
    debouncer.schedule("later");
    debouncer.cancel();
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual(["now"]);
  });
});

describe("preserveState stable component", () => {
  it("keeps one component identity while swapping the artifact and props", () => {
    const stable = createStableComponent();
    const identity = stable.Component;
    stable.setLatest(({ label }: any) => React.createElement("p", null, label));
    expect(
      renderToStaticMarkup(
        React.createElement(stable.Component, { label: "v1" })
      )
    ).toBe("<p>v1</p>");
    // Simulated code edit: new function, same stable identity, new props.
    stable.setLatest(({ label }: any) =>
      React.createElement("b", null, label)
    );
    expect(stable.Component).toBe(identity);
    expect(
      renderToStaticMarkup(
        React.createElement(stable.Component, { label: "v2" })
      )
    ).toBe("<b>v2</b>");
  });

  it("renders class components through the stable wrapper", () => {
    const stable = createStableComponent();
    class App extends React.Component<{ n: number }> {
      render() {
        return React.createElement("i", null, this.props.n);
      }
    }
    stable.setLatest(App);
    expect(
      renderToStaticMarkup(React.createElement(stable.Component, { n: 7 }))
    ).toBe("<i>7</i>");
  });
});

describe("auto-height / onResize measurement", () => {
  it("prefers scroll size and rounds up", () => {
    expect(
      measureContentSize({
        scrollWidth: 320.2,
        scrollHeight: 480.6,
        offsetWidth: 300,
        offsetHeight: 100,
      })
    ).toEqual({ width: 321, height: 481 });
    expect(measureContentSize(null)).toEqual({ width: 0, height: 0 });
  });

  it("only reports real size changes (no resize loops)", () => {
    expect(sizeChanged(null, { width: 100, height: 100 })).toBe(true);
    expect(
      sizeChanged({ width: 100, height: 100 }, { width: 101, height: 100 })
    ).toBe(false);
    expect(
      sizeChanged({ width: 100, height: 100 }, { width: 100, height: 140 })
    ).toBe(true);
  });
});
