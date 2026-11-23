import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const persistPath = fileURLToPath(new URL("../.wrangler/e2e-state", import.meta.url));
const port = process.env.E2E_PORT ?? "8787";
const mockPort = process.env.MOCK_PORT ?? "8788";
function run(args) {
  const result = spawnSync("npx", ["wrangler", ...args], {
    cwd: root, stdio: "inherit", env: { ...process.env, CI: "1" },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

rmSync(persistPath, { recursive: true, force: true });
const persistArgs = ["--persist-to", persistPath];
run(["d1", "migrations", "apply", "prism-api-e2e-local", "--local", ...persistArgs, "--config", "wrangler.e2e.jsonc"]);
run(["d1", "execute", "prism-api-e2e-local", "--local", ...persistArgs, "--config", "wrangler.e2e.jsonc", "--file", "scripts/e2e-seed.sql"]);

const mock = spawn(process.execPath, ["scripts/mock-openrouter.mjs"], {
  cwd: root, stdio: "inherit", env: { ...process.env, MOCK_PORT: mockPort },
});
const worker = spawn("npx", [
  "wrangler", "dev", "--config", "wrangler.e2e.jsonc", "--local", ...persistArgs,
  "--ip", "127.0.0.1", "--port", port, "--var", `OPENROUTER_BASE_URL:http://127.0.0.1:${mockPort}`,
], {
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
