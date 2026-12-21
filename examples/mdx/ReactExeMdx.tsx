import { CodeExecutor } from "react-exe";
import type { ComponentProps } from "react";

/**
 * MDX integration: render ```tsx live fences as live artifacts,
 * leave other code blocks as plain <pre>.
 *
 * Usage with @mdx-js/react / next-mdx-remote:
 *   <MDXProvider components={mdxComponents}>…</MDXProvider>
 * or pass `components={mdxComponents}` to MDXRemote / compileMDX.
 *
 * In your MDX:
 *   ```tsx live
 *   export default function Hi() { return <p>hi</p>; }
 *   ```
 */
type PreProps = ComponentProps<"pre"> & { children?: any };

export const mdxComponents = {
  pre: ({ children, ...props }: PreProps) => {
    const codeEl = children?.props;
    const className: string = codeEl?.className ?? "";
    const meta: string = codeEl?.metastring ?? codeEl?.["data-meta"] ?? "";
    const isLive = /\blive\b/.test(meta) || className.includes("live");
    const code: string = typeof codeEl?.children === "string" ? codeEl.children : "";
    if (isLive && code.trim()) {
      return <CodeExecutor code={code} config={{ enableTailwind: true }} />;
    }
    return <pre {...props}>{children}</pre>;
  },
};
