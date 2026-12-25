// `npm run test:e2e:react-dev`: the e2e suites against an unminified React development build (dist-react-dev/).
// React's development warnings -- duplicate sibling keys, invalid DOM nesting, update loops -- are console errors
// there, and the console guard (e2e/fixtures.ts) fails any test that logs one; the production build strips them,
// which once let a duplicate key stack inbox threads unseen. Extra arguments go to `playwright test`.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const node = process.execPath;

function run(args, env) {
  const result = spawnSync(node, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(["node_modules/vite/bin/vite.js", "build", "--mode", "development", "--minify", "false", "--outDir", "dist-react-dev"], {
  NODE_ENV: "development",
});
run(["node_modules/@playwright/test/cli.js", "test", ...process.argv.slice(2)], { E2E_REACT_DEV: "1" });
