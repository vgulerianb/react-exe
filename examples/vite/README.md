# Vite example
`npm create vite@latest my-app -- --template react-ts && cd my-app && npm i react-exe`
Copy `vite.config.ts` + `App.tsx` in, `npm run dev`.
Note: no `process.env` define is required for react-exe itself since
1.0.18 (issue #1); `reactExeVite()` covers deps that still reference it.
