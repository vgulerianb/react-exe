import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeExecutorError } from "../src/types";
import {
  classifyInstantiateError,
  createDebouncer,
  createStableComponent,
  hookSignature,
  measureContentSize,
  resolveAutoHeight,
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

describe("debounce max wait", () => {
  it("fires during a stream of changes that never pauses", () => {
    vi.useFakeTimers();
    const seen: number[] = [];
    const debouncer = createDebouncer<number>(300, (v) => seen.push(v));
    // 10 s of changes 50 ms apart: there is never a 300 ms pause.
    for (let i = 1; i <= 200; i++) {
      debouncer.schedule(i);
      vi.advanceTimersByTime(50);
    }
    // Was 0. Now one per max wait (4 x 300 ms = 1.2 s), latest value each time.
    expect(seen).toEqual([24, 48, 72, 96, 120, 144, 168, 192]);
    vi.advanceTimersByTime(300);
    expect(seen[seen.length - 1]).toBe(200);
    expect(debouncer.pending()).toBe(false);
  });

  it("measures the max wait from the first change still waiting", () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const debouncer = createDebouncer<string>(300, (v) => seen.push(v), 500);
    debouncer.schedule("a");
    vi.advanceTimersByTime(250);
    debouncer.schedule("b");
    vi.advanceTimersByTime(249);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1); // 500 ms after "a", though only 250 after "b"
    expect(seen).toEqual(["b"]);
    // The next burst gets a full wait of its own.
    debouncer.schedule("c");
    vi.advanceTimersByTime(299);
    expect(seen).toEqual(["b"]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["b", "c"]);
  });

  it("starts the max wait over after cancel", () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const debouncer = createDebouncer<string>(300, (v) => seen.push(v), 500);
    debouncer.schedule("a");
    vi.advanceTimersByTime(200);
    debouncer.schedule("a2");
    vi.advanceTimersByTime(200);
    debouncer.cancel(); // 400 ms into a 500 ms max wait
    debouncer.schedule("b");
    vi.advanceTimersByTime(299);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["b"]);
  });
});

describe("preserveState hook signature", () => {
  const file = (content: string, name = "App.tsx") => ({ name, content });
  const app = (hooks: string, body = "<p>{n}</p>") =>
    file(`import { useState, useEffect } from "react";
export default function App() {
  ${hooks}
  return ${body};
}`);
  const same = (a: string, b: string) =>
    expect(hookSignature([file(a)])).toBe(hookSignature([file(b)]));
  const differs = (a: string, b: string) =>
    expect(hookSignature([file(a)])).not.toBe(hookSignature([file(b)]));

  it("ignores edits that leave the hook calls alone", () => {
    const hooks = `const [n, setN] = useState(0);
  useEffect(() => { document.title = "a"; }, [n]);`;
    const base = hookSignature([app(hooks)]);
    // JSX, handlers, effect bodies, whitespace
    expect(hookSignature([app(hooks, "<b onClick={() => setN(n + 1)}>{n}!</b>")])).toBe(base);
    expect(
      hookSignature([
        app(`const [n, setN] = useState(0);
  useEffect(() => { document.title = "b"; console.log(n); }, [n]);`),
      ])
    ).toBe(base);
    expect(
      hookSignature([
        app(`const  [n, setN]  =  useState( 0 );
  useEffect(() => { document.title = "a"; }, [n]);`.replace("( 0 )", "(0)")),
      ])
    ).toBe(base);
  });

  it("changes when a hook is added, removed, reordered or renamed", () => {
    const one = "const [n, setN] = useState(0);";
    const two = `${one}\n  const [m, setM] = useState(7);`;
    differs(one, two);
    differs(two, one);
    differs(
      `const [a, setA] = useState(0);\n  const ref = useRef(null);`,
      `const ref = useRef(null);\n  const [a, setA] = useState(0);`
    );
    differs(one, "const [count, setCount] = useState(0);");
    differs("const v = useMemo(() => 1, []);", "const v = useCallback(() => 1, []);");
  });

  it("changes when a state hook's initial value is edited, however it is written", () => {
    differs("const [n, setN] = useState(0);", "const [n, setN] = useState(10);");
    differs(
      `const [s, setS] = React.useState<string[]>(() => items.filter((i) => i.includes(")")));`,
      `const [s, setS] = React.useState<string[]>(() => items.filter((i) => i.includes("(")));`
    );
    same(
      "const [n, setN] = useState<number>(0);",
      "const [n, setN] = useState<number>(0); // the count"
    );
  });

  it("sees hooks in every script file and custom hooks, but not styles or data", () => {
    const hook = file("export const useCounter = () => useState(0);", "useCounter.ts");
    const base = hookSignature([app("const [n] = useCounter();"), hook]);
    expect(
      hookSignature([
        app("const [n] = useCounter();"),
        file("export const useCounter = () => useState(1);", "useCounter.ts"),
      ])
    ).not.toBe(base);
    expect(
      hookSignature([
        app("const [n] = useCounter();"),
        hook,
        file(".a { color: red }", "styles.css"),
        file('{ "useState(": 1 }', "data.json"),
      ])
    ).toBe(hookSignature([app("const [n] = useCounter();"), hook, file("", "styles.css"), file("{}", "data.json")]));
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

describe("auto-height with viewport-relative content", () => {
  // Drives resolveAutoHeight the way the component does: `content(frame)` is
  // what the artifact measures inside a frame of that height.
  const settle = (content: (frame: number) => number, frame = 360) => {
    const heights = [frame];
    for (let step = 0; step < 20; step++) {
      const next = resolveAutoHeight(content(frame), content(0));
      if (Math.abs(next - frame) <= 1) return heights;
      heights.push((frame = next));
    }
    throw new Error(`never settled: ${heights.join(", ")}`);
  };

  it("shrink-wraps content that has a height of its own", () => {
    expect(settle(() => 240)).toEqual([360, 240]);
    expect(settle(() => 2000)).toEqual([360, 2000]);
    expect(settle(() => 360)).toEqual([360]);
    expect(settle(() => 60, 240)).toEqual([240, 60]);
  });

  it("does not grow forever for 100vh content under a fixed header", () => {
    // header 40px + main min-height 100vh: always 40px taller than the frame.
    // Was 360, 400, 440, 480, ... without end.
    expect(settle((frame) => 40 + Math.max(frame, 18))).toEqual([360]);
  });

  it("does not collapse content sized as a fraction of the viewport", () => {
    // height: 50vh. Was 360, 180, 90, 45, ... towards nothing.
    expect(settle((frame) => frame / 2)).toEqual([360]);
  });

  it("fits a min-h-screen layout to the content inside it", () => {
    expect(settle((frame) => Math.max(frame, 600))).toEqual([360, 600]);
    expect(settle((frame) => Math.max(frame, 120))).toEqual([360]);
    // ...under a header too: 40px + 600px of rows.
    expect(settle((frame) => 40 + Math.max(frame, 600))).toEqual([360, 640]);
  });

  it("lets a viewport-relative layout shrink again on its next measurement", () => {
    // min-h-screen around rows that went from 600px to 60px, frame still 600.
    // (The component measures on a new run or when the content's box changes;
    // a min-h-screen box does not change by itself when its children shrink.)
    expect(settle((frame) => Math.max(frame, 60), 600)).toEqual([600, 360]);
  });

  it("returns to the default height when plain content becomes a full-screen layout", () => {
    // h-screen app shell after a 60px artifact: a 60px frame would stick.
    expect(settle((frame) => Math.max(frame, 56), 60)).toEqual([60, 360]);
  });

  it("stays put for viewport-capped scroll areas", () => {
    // 100px of chrome + a list capped at max-height: 80vh.
    expect(settle((frame) => 100 + Math.min(1000, 0.8 * frame))).toEqual([360]);
  });
});
