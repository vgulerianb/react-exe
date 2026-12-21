import { CodeExecutor } from "react-exe";

const code = `
export default function Hello() {
  return <div style={{ padding: 16 }}>Hello from Vite + react-exe</div>;
}`;

export default function App() {
  return <CodeExecutor code={code} config={{ enableTailwind: true }} />;
}
