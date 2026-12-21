import ReactExe from "./ReactExe";

const code = `
export default function Hello() {
  return <div style={{ padding: 16 }}>Hello from Next.js + react-exe</div>;
}`;

export default function Page() {
  return (
    <main>
      <h1>Live artifact</h1>
      <ReactExe code={code} />
    </main>
  );
}
