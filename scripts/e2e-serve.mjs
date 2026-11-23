import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
function run(args) {
  const result = spawnSync("npx", ["wrangler", ...args], {
    cwd: root, stdio: "inherit", env: { ...process.env, CI: "1" },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(["d1", "migrations", "apply", "prism-api-e2e-local", "--local", "--config", "wrangler.e2e.jsonc"]);
run(["d1", "execute", "prism-api-e2e-local", "--local", "--config", "wrangler.e2e.jsonc", "--file", "scripts/e2e-seed.sql"]);

const mock = spawn(process.execPath, ["scripts/mock-openrouter.mjs"], { cwd: root, stdio: "inherit" });
const worker = spawn("npx", ["wrangler", "dev", "--config", "wrangler.e2e.jsonc", "--local", "--ip", "127.0.0.1", "--port", "8787"], {
  cwd: root, stdio: "inherit", env: process.env,
});
for (const child of [mock, worker]) child.on("exit", code => {
  if (child === worker) mock.kill("SIGTERM");
  process.exit(code ?? 0);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
  worker.kill(signal);
  mock.kill(signal);
});
