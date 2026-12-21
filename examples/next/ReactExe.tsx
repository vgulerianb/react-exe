"use client";
// Next.js (App Router): react-exe renders in the browser, so keep it
// in a client component and load it with ssr:false to avoid hydration
// mismatch / window access during SSR.
import dynamic from "next/dynamic";

const CodeExecutor = dynamic(
  () => import("react-exe").then((m) => m.CodeExecutor),
  { ssr: false, loading: () => <div>Loading preview…</div> }
);

export default function ReactExe({ code }: { code: string }) {
  return <CodeExecutor code={code} config={{ enableTailwind: true }} />;
}
