// Bundles worker/index.ts (+ lib/) into one file for Railway.
// `react-server` condition makes `server-only` resolve to its no-op entry.
import { build } from "esbuild";

await build({
  entryPoints: ["worker/index.ts"],
  outfile: "dist/worker/index.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  conditions: ["react-server"],
  tsconfig: "tsconfig.json",
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "info",
});
